import { Fragment, useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '../api/database';
import { BieuTuong } from '../components/BieuTuong';
import { docVanBan } from '../speech/audio';
import './toeic-teacher.css';

const modes = {
  FreeTalk: 'Hội thoại tự do',
  Vocabulary: 'Từ vựng',
  Grammar: 'Ngữ pháp',
  Part1_Photos: 'Part 1 · Mô tả hình ảnh',
  Part2_QuestionResponse: 'Part 2 · Hỏi đáp',
  Part3_Conversations: 'Part 3 · Hội thoại',
  Part4_Talks: 'Part 4 · Bài nói',
  Part5_IncompleteSentences: 'Part 5 · Hoàn thành câu',
  Part6_TextCompletion: 'Part 6 · Hoàn thành đoạn văn',
  Part7_Reading: 'Part 7 · Đọc hiểu',
  MiniTest: 'Kiểm tra ngắn',
};

const modeGroups: { title: string; ids: (keyof typeof modes)[] }[] = [
  { title: 'Luyện tổng hợp', ids: ['FreeTalk', 'Vocabulary', 'Grammar'] },
  {
    title: 'Listening',
    ids: ['Part1_Photos', 'Part2_QuestionResponse', 'Part3_Conversations', 'Part4_Talks'],
  },
  {
    title: 'Reading & Kiểm tra',
    ids: ['Part5_IncompleteSentences', 'Part6_TextCompletion', 'Part7_Reading', 'MiniTest'],
  },
];

const levels: { id: TeacherSessionSettings['level']; label: string }[] = [
  { id: 'Beginner', label: 'Sơ cấp' },
  { id: 'Intermediate', label: 'Trung cấp' },
  { id: 'Advanced', label: 'Nâng cao' },
];

const partPrompts = ['My answer is A.', 'Give me a hint.', 'Why is that option wrong?'];

const quickPrompts: Record<keyof typeof modes, string[]> = {
  FreeTalk: ['Can we talk about my job?', 'What does that word mean?', 'Please say it again.'],
  Vocabulary: [
    'Give me another example.',
    'Let me try my own sentence.',
    'What is it in Vietnamese?',
  ],
  Grammar: ['Give me a practice question.', 'Why is my answer wrong?', 'Explain the rule again.'],
  Part1_Photos: partPrompts,
  Part2_QuestionResponse: partPrompts,
  Part3_Conversations: partPrompts,
  Part4_Talks: partPrompts,
  Part5_IncompleteSentences: partPrompts,
  Part6_TextCompletion: partPrompts,
  Part7_Reading: partPrompts,
  MiniTest: ['I choose A.', 'I choose B.', 'I choose C.', 'I choose D.'],
};

interface TeacherSessionSettings {
  student_name: string;
  level: 'Beginner' | 'Intermediate' | 'Advanced';
  target_score: number;
  mode: keyof typeof modes;
  explain_in_vietnamese: boolean;
}

interface Exchange {
  message: string | null;
  reply: string;
}

const historyLimit = 19;
const replyFormat = /^\[SAY\]([\s\S]*?)\[\/SAY\]\s*\[NOTE\]([\s\S]*?)\[\/NOTE\]$/;
const replyTag = /\[\/?(?:SAY|NOTE)\]/;

function parseReply(reply: string) {
  const text = reply.trim();
  const match = replyFormat.exec(text);
  const say = match?.[1].trim();
  const note = match?.[2].trim() ?? '';
  return say && !replyTag.test(say) && !replyTag.test(note)
    ? { say, note }
    : { say: text, note: '' };
}

function speechText(say: string) {
  return say.replace(/[*#`_]/g, '').trim();
}

const TUTOR_NAME = 'Mate';

function NoteText({ note }: { note: string }) {
  return (
    <p className="toeic-teacher-note-text">
      {note.split(/\r?\n/).map((line, index) => {
        const content = line.trimStart();
        const tone = content.startsWith('✗')
          ? 'learning-error'
          : content.startsWith('✓') || content.includes('→')
            ? 'toeic-teacher-note-correction'
            : undefined;
        return (
          <Fragment key={index}>
            {index > 0 && '\n'}
            <span className={tone}>{line}</span>
          </Fragment>
        );
      })}
    </p>
  );
}

export function ToeicTeacherRoom({ onBack }: { onBack: () => void }) {
  const [settings, setSettings] = useState<TeacherSessionSettings>({
    student_name: '',
    level: 'Beginner',
    target_score: 650,
    mode: 'FreeTalk',
    explain_in_vietnamese: true,
  });
  const [started, setStarted] = useState(false);
  const [history, setHistory] = useState<Exchange[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [audioError, setAudioError] = useState('');
  const [speakingIndex, setSpeakingIndex] = useState<number | null>(null);
  const [sessionVersion, setSessionVersion] = useState(0);
  const request = useRef<AbortController | null>(null);
  const playback = useRef<AbortController | null>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const ready = !busy && history.length > 0;
  const turns = history.map(({ message, reply }) => ({ message, ...parseReply(reply) }));
  const notes = turns.flatMap(({ note }, index) => (note ? [{ note, index }] : []));
  const latestNote = notes.at(-1);
  const earlierNotes = notes.slice(0, -1);

  useEffect(
    () => () => {
      request.current?.abort();
      playback.current?.abort();
    },
    [],
  );

  useEffect(() => {
    const pane = transcript.current;
    if (pane) pane.scrollTop = pane.scrollHeight;
  }, [history, busy]);

  function stopPlayback() {
    playback.current?.abort();
    playback.current = null;
    setSpeakingIndex(null);
  }

  async function play(say: string, index: number) {
    const text = speechText(say);
    if (!text) return;
    stopPlayback();
    const audio = new AbortController();
    playback.current = audio;
    setSpeakingIndex(index);
    setAudioError('');
    try {
      await docVanBan(text, 1, audio.signal, (failure) => {
        if (playback.current !== audio || audio.signal.aborted) return;
        playback.current = null;
        setSpeakingIndex(null);
        if (failure) setAudioError('Chưa phát được giọng đọc.');
      });
    } catch {
      if (playback.current !== audio || audio.signal.aborted) return;
      playback.current = null;
      setSpeakingIndex(null);
      setAudioError('Chưa phát được giọng đọc. Hãy chọn Nghe lại.');
    }
  }

  async function send(next: TeacherSessionSettings, message: string | null, prior: Exchange[]) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    setAudioError('');
    stopPlayback();
    try {
      const exchange = await api<Exchange>(
        '/toeic/turn',
        'POST',
        { settings: next, message, history: prior.slice(-historyLimit) },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setHistory([...prior, exchange]);
      setDraft('');
      void play(parseReply(exchange.reply).say, prior.length);
    } catch (failure) {
      if (!controller.signal.aborted)
        setError(failure instanceof Error ? failure.message : 'Chưa nhận được phản hồi.');
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = settings.student_name.trim();
    if (!name || /[\u005b\u005d{}]/.test(name)) {
      setError('Nhập tên của bạn bằng văn bản thường.');
      return;
    }
    const next = { ...settings, student_name: name };
    setSettings(next);
    setStarted(true);
    void send(next, null, []);
    heading.current?.focus();
  }

  function changeMode(mode: TeacherSessionSettings['mode']) {
    if (
      mode === settings.mode ||
      (history.length > 0 && !window.confirm('Đổi chế độ sẽ bắt đầu buổi mới. Tiếp tục?'))
    )
      return;
    const next = { ...settings, mode };
    setSettings(next);
    setSessionVersion((value) => value + 1);
    setHistory([]);
    setDraft('');
    void send(next, null, []);
  }

  function endSession() {
    request.current?.abort();
    request.current = null;
    stopPlayback();
    setStarted(false);
    setBusy(false);
    setHistory([]);
    setDraft('');
    setError('');
    setAudioError('');
    heading.current?.focus();
  }

  function sendDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const message = draft.trim();
    if (ready && message) void send(settings, message, history);
  }

  return (
    <section
      className="tutor-page learning-page toeic-teacher-room"
      data-started={started}
      aria-labelledby="toeic-teacher-title"
    >
      <header className="toeic-teacher-heading">
        <button className="toeic-teacher-back text-button" type="button" onClick={onBack}>
          <BieuTuong ten="arrow" size={16} />
          Quay lại Bài học TOEIC
        </button>
        <h1 id="toeic-teacher-title" ref={heading} tabIndex={-1}>
          Luyện TOEIC 1-1 cùng {TUTOR_NAME}
        </h1>
      </header>
      {!started ? (
        <form className="toeic-teacher-form" onSubmit={start}>
          <div className="toeic-teacher-mode-groups">
            {modeGroups.map(({ title, ids }) => (
              <fieldset className="toeic-teacher-group" key={title}>
                <legend>{title}</legend>
                <div className="toeic-teacher-mode-list">
                  {ids.map((mode) => (
                    <label className="toeic-teacher-option" key={mode}>
                      <input
                        className="toeic-teacher-hidden"
                        type="radio"
                        name="toeic-mode"
                        value={mode}
                        checked={mode === settings.mode}
                        onChange={() => setSettings((current) => ({ ...current, mode }))}
                      />
                      <span>{modes[mode]}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
          </div>
          <div className="toeic-teacher-settings">
            <label className="toeic-teacher-field">
              Tên học viên
              <input
                required
                maxLength={60}
                autoComplete="given-name"
                value={settings.student_name}
                onChange={(event) => setSettings({ ...settings, student_name: event.target.value })}
              />
            </label>
            <fieldset className="toeic-teacher-group">
              <legend>Trình độ</legend>
              <div className="toeic-teacher-levels">
                {levels.map(({ id, label }) => (
                  <label className="toeic-teacher-option" key={id}>
                    <input
                      className="toeic-teacher-hidden"
                      type="radio"
                      name="toeic-level"
                      value={id}
                      checked={settings.level === id}
                      onChange={() => setSettings((current) => ({ ...current, level: id }))}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="toeic-teacher-score">
              <label htmlFor="toeic-target-score">Điểm mục tiêu</label>
              <output htmlFor="toeic-target-score">{settings.target_score}</output>
              <input
                id="toeic-target-score"
                type="range"
                min={10}
                max={990}
                step={5}
                value={settings.target_score}
                onChange={(event) =>
                  setSettings({ ...settings, target_score: Number(event.target.value) })
                }
              />
            </div>
          </div>
          <label className="toeic-teacher-checkbox">
            <input
              type="checkbox"
              checked={settings.explain_in_vietnamese}
              onChange={(event) =>
                setSettings({ ...settings, explain_in_vietnamese: event.target.checked })
              }
            />
            Giải thích bằng tiếng Việt khi cần
          </label>
          {error && (
            <p className="learning-error" role="alert">
              {error}
            </p>
          )}
          <button className="tutor-button primary" type="submit">
            Bắt đầu buổi học
          </button>
        </form>
      ) : (
        <>
          <div className="toeic-teacher-toolbar">
            <label className="toeic-teacher-mode-select">
              <span className="toeic-teacher-hidden">Chế độ học</span>
              <select
                value={settings.mode}
                disabled={busy}
                onChange={(event) =>
                  changeMode(event.target.value as TeacherSessionSettings['mode'])
                }
              >
                {modeGroups.map(({ title, ids }) => (
                  <optgroup label={title} key={title}>
                    {ids.map((mode) => (
                      <option value={mode} key={mode}>
                        {modes[mode]}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
            <span className="toeic-teacher-session-chip">
              {levels.find(({ id }) => id === settings.level)?.label} · Mục tiêu{' '}
              {settings.target_score}
            </span>
            <button className="toeic-teacher-end text-button" type="button" onClick={endSession}>
              Kết thúc
            </button>
          </div>
          <div className="toeic-teacher-workspace">
            <details className="toeic-teacher-notes" open>
              <summary>Bảng ghi chú</summary>
              <div className="toeic-teacher-notes-body">
                {latestNote ? (
                  <div className="toeic-teacher-note" key={`${sessionVersion}-${latestNote.index}`}>
                    <NoteText note={latestNote.note} />
                  </div>
                ) : (
                  <p className="toeic-teacher-empty-note">Từ vựng và phần sửa lỗi sẽ hiện ở đây.</p>
                )}
                {earlierNotes.length > 0 && (
                  <details className="toeic-teacher-earlier-notes">
                    <summary>Ghi chú trước ({earlierNotes.length})</summary>
                    {[...earlierNotes].reverse().map(({ note, index }) => (
                      <NoteText key={index} note={note} />
                    ))}
                  </details>
                )}
              </div>
            </details>
            <section className="toeic-teacher-conversation" aria-labelledby="toeic-chat-heading">
              <h2 id="toeic-chat-heading">Hội thoại</h2>
              <div
                key={sessionVersion}
                className="toeic-teacher-transcript"
                role="log"
                aria-labelledby="toeic-chat-heading"
                ref={transcript}
                tabIndex={0}
              >
                {turns.map(({ message, say }, index) => (
                  <Fragment key={index}>
                    {message !== null && (
                      <article className="toeic-teacher-message toeic-teacher-student">
                        <strong>Bạn</strong>
                        <p className="toeic-teacher-bubble">{message}</p>
                      </article>
                    )}
                    <article className="toeic-teacher-message">
                      <strong>{TUTOR_NAME}</strong>
                      <p className="toeic-teacher-bubble" lang="en">
                        {say}
                      </p>
                      {speechText(say) && (
                        <div className="toeic-teacher-playback">
                          <button
                            className="text-button"
                            type="button"
                            onClick={() => void play(say, index)}
                          >
                            <BieuTuong ten="volume" size={16} /> Nghe lại
                          </button>
                          {speakingIndex === index && (
                            <span className="toeic-teacher-wave" role="img" aria-label="Đang đọc">
                              <i />
                              <i />
                              <i />
                              <i />
                            </span>
                          )}
                        </div>
                      )}
                    </article>
                  </Fragment>
                ))}
                {busy && (
                  <div className="toeic-teacher-typing" role="status">
                    <span className="toeic-teacher-hidden">{TUTOR_NAME} đang trả lời…</span>
                    <span className="toeic-teacher-dots" aria-hidden="true">
                      <i />
                      <i />
                      <i />
                    </span>
                  </div>
                )}
              </div>
            </section>
          </div>
          {error && (
            <p className="learning-error" role="alert">
              {error}
            </p>
          )}
          {audioError && (
            <p className="learning-error" role="alert">
              {audioError}
            </p>
          )}
          {history.length === 0 && error && (
            <button
              className="tutor-button"
              type="button"
              disabled={busy}
              onClick={() => void send(settings, null, [])}
            >
              Thử lại lời chào
            </button>
          )}
          <div className="toeic-teacher-quick" role="group" aria-label="Trả lời nhanh">
            {quickPrompts[settings.mode].map((prompt) => (
              <button
                className="toeic-teacher-prompt text-button"
                disabled={!ready}
                key={prompt}
                lang="en"
                type="button"
                onClick={() => ready && void send(settings, prompt, history)}
              >
                {prompt}
              </button>
            ))}
          </div>
          <form className="toeic-teacher-composer" onSubmit={sendDraft}>
            <textarea
              aria-label="Tin nhắn cho Mate"
              placeholder="Nhập câu trả lời…"
              rows={2}
              maxLength={2000}
              value={draft}
              disabled={!ready}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing)
                  return;
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }}
            />
            <button
              className="tutor-button primary"
              type="submit"
              disabled={!ready || !draft.trim()}
            >
              <BieuTuong ten="send" size={17} />
              Gửi
            </button>
          </form>
        </>
      )}
    </section>
  );
}
