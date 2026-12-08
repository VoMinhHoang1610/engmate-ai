import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '../api/database';
import { useCapture } from './capture';
import { assess, loadCatalog, summary, type Catalog, type Score } from './practice';
import './shadowing.css';

const demo: Catalog = {
  catalog: {
    sets: [
      {
        id: 'daily',
        level: 'A1',
        sentences: [
          {
            id: 'wait',
            sentence: 'Please wait at the door.',
            translation_vi: 'Vui lòng chờ ở cửa.',
            chunks: [
              { id: 'wait-1', text: 'Please wait' },
              { id: 'wait-2', text: 'at the door.' },
            ],
          },
        ],
      },
    ],
    words: [{ id: 'door', text: 'door', translation_vi: 'cánh cửa' }],
  },
  ipa_tips: { tips: [{ phone: 'ə', tip_vi: 'Thả lỏng hàm và đọc nhẹ.' }] },
};
export function Shadowing({ preview = false }: { preview?: boolean }) {
  const [data, setData] = useState<Catalog | null>(preview ? demo : null);
  const [retry, setRetry] = useState(0);
  const [mode, setMode] = useState('chunks'),
    [sentence, setSentence] = useState(0),
    [index, setIndex] = useState(0);
  const [consent, setConsent] = useState(false),
    [auto, setAuto] = useState(false),
    [slow, setSlow] = useState(false);
  const [state, setState] = useState('idle'),
    [note, setNote] = useState(''),
    [result, setResult] = useState<Score | null>(null);
  const [scores, setScores] = useState<Record<string, number>>({}),
    [url, setUrl] = useState('');
  const currentUrl = useRef(''),
    player = useRef<HTMLAudioElement | null>(null),
    replay = useRef<HTMLAudioElement | null>(null),
    job = useRef<AbortController | null>(null);
  const clips = useRef(new Map<string, string>()),
    timer = useRef<number | undefined>(undefined);
  const mic = useCapture();
  const choices =
    mode === 'chunks'
      ? data?.catalog.sets.flatMap((s) => s.sentences)
      : data?.catalog.words.map((w) => ({
          id: w.id,
          sentence: w.text,
          translation_vi: w.translation_vi,
          chunks: [w],
        }));
  const row = choices?.[sentence],
    chunk = row?.chunks[index];
  function clearRecording() {
    replay.current?.pause();
    if (currentUrl.current) URL.revokeObjectURL(currentUrl.current);
    currentUrl.current = '';
    setUrl('');
  }
  function cancel() {
    job.current?.abort();
    job.current = null;
    clearTimeout(timer.current);
    mic.cancel();
    if (player.current) {
      player.current.onended = null;
      player.current.onerror = null;
      player.current.pause();
      player.current = null;
    }
    clearRecording();
    setState('idle');
    setNote('');
  }
  const cleanup = useRef(cancel);
  useEffect(() => {
    cleanup.current = cancel;
  });
  useEffect(() => {
    const cached = clips.current;
    function leave() {
      cleanup.current();
      cached.forEach((u) => URL.revokeObjectURL(u));
      cached.clear();
    }
    function visibility() {
      if (document.hidden) leave();
    }
    document.addEventListener('visibilitychange', visibility);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      leave();
    };
  }, []);
  useEffect(() => {
    if (preview) return;
    const c = new AbortController();
    void loadCatalog(c.signal)
      .then((d) => {
        if (!c.signal.aborted) setData(d);
      })
      .catch((e) => {
        if (!c.signal.aborted) setNote(e.message);
      });
    return () => c.abort();
  }, [preview, retry]);
  function select(i: number) {
    cancel();
    setResult(null);
    setIndex(i);
  }
  function record() {
    if (!consent || !chunk || !row || document.hidden) return;
    cancel();
    setResult(null);
    const c = new AbortController();
    job.current = c;
    async function done(blob: Blob | null) {
      if (c.signal.aborted) return;
      if (!preview && !blob) {
        setState('idle');
        setNote('Chưa nghe đủ tiếng nói. Hãy nghe mẫu rồi thu lại.');
        return;
      }
      if (blob) {
        currentUrl.current = URL.createObjectURL(blob);
        setUrl(currentUrl.current);
      }
      setState('sending');
      try {
        const r: Score = preview
          ? {
              status: 'scored',
              chunk_score: 84,
              recognized_ipa: 'ə',
              words: [
                {
                  text: chunk!.text,
                  score: 84,
                  phones: [{ phone: 'ə', score: 84, deleted: false }],
                },
              ],
            }
          : await assess(row!.id, chunk!.id, blob!, c.signal);
        if (c.signal.aborted) return;
        setResult(r);
        if (r.status === 'scored' && typeof r.chunk_score === 'number')
          setScores((old) => ({ ...old, [chunk!.id]: r.chunk_score! }));
      } catch (e) {
        if (!c.signal.aborted)
          setNote(e instanceof Error ? e.message : 'Chưa nhận được kết quả. Hãy thu lượt mới.');
      } finally {
        if (!c.signal.aborted) setState('idle');
      }
    }
    if (preview) {
      void done(null);
      return;
    }
    setState('permission');
    mic.start(
      6,
      () => setState('recording'),
      (b) => void done(b),
      () => {
        setState('idle');
        setNote(
          'Hãy kiểm tra quyền micro hoặc dùng trình duyệt hỗ trợ AudioWorklet. Bạn vẫn có thể nghe mẫu.',
        );
      },
    );
  }
  async function listen() {
    if (!chunk) return;
    cancel();
    const c = new AbortController();
    job.current = c;
    setState('listening');
    function ended() {
      if (c.signal.aborted) return;
      setState('idle');
      if (auto && consent) record();
    }
    try {
      if (preview) {
        timer.current = window.setTimeout(ended, 350);
        return;
      }
      const preference = Number(document.documentElement.dataset.speechRate ?? 1);
      const body = JSON.stringify({
        text: chunk.text,
        language: 'en',
        speed: (slow ? 0.75 : 1) * preference,
        speaker_id: document.documentElement.dataset.speechVoice || 'UK-Nu-1-TM',
      });
      let clip = clips.current.get(body);
      if (!clip) {
        const response = await apiFetch('/api/speech/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
          signal: c.signal,
        });
        if (!response.ok) throw new Error();
        const blob = await response.blob();
        if (c.signal.aborted) return;
        clip = URL.createObjectURL(blob);
        clips.current.set(body, clip);
      }
      const sound = new Audio(clip);
      player.current = sound;
      sound.onended = ended;
      sound.onerror = () => {
        if (!c.signal.aborted) {
          setState('idle');
          setNote('Không phát được mẫu. Bạn có thể chọn Bắt đầu thu.');
        }
      };
      await sound.play();
    } catch {
      if (!c.signal.aborted) {
        setState('idle');
        setNote('Không phát được mẫu. Bạn có thể chọn Bắt đầu thu.');
      }
    }
  }
  const busy = state !== 'idle',
    total = row && mode === 'chunks' ? summary(row.chunks, scores) : null;
  return (
    <section className="shadowing" aria-label="Shadowing theo cụm">
      <header>
        <h2>Luyện nói theo mẫu</h2>
        {preview && <strong>Mô phỏng · không sử dụng micro</strong>}
      </header>
      {data && row && chunk ? (
        <>
          <div className="shadow-controls">
            <label>
              Chế độ
              <select
                value={mode}
                disabled={busy}
                onChange={(e) => {
                  select(0);
                  setSentence(0);
                  setMode(e.target.value);
                }}
              >
                <option value="chunks">Shadowing theo cụm</option>
                <option value="words">Luyện từ đơn</option>
              </select>
            </label>
            <label>
              {mode === 'chunks' ? 'Câu luyện' : 'Từ luyện'}
              <select
                value={sentence}
                disabled={busy}
                onChange={(e) => {
                  select(0);
                  setSentence(Number(e.target.value));
                }}
              >
                {choices?.map((s, i) => (
                  <option key={s.id} value={i}>
                    {s.sentence}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p>{row.translation_vi}</p>
          <small>AI tạo, chưa thẩm định</small>
          <div className="shadow-stage">
            <small>{mode === 'words' ? 'Từ đơn' : `Cụm ${index + 1} / ${row.chunks.length}`}</small>
            <h3 lang="en">{chunk.text}</h3>
            <label>
              <input
                type="checkbox"
                checked={slow}
                disabled={busy}
                onChange={(e) => setSlow(e.target.checked)}
              />{' '}
              Nghe chậm
            </label>
            <button disabled={busy} onClick={() => void listen()}>
              {preview ? 'Nghe mẫu mô phỏng' : 'Nghe cụm mẫu'}
            </button>
          </div>
          {!consent ? (
            <div>
              <p>
                {preview
                  ? 'Bạn có thể thử luồng chấm điểm bằng dữ liệu mô phỏng.'
                  : 'EngMate gửi bản ghi và cụm mẫu tới Blaze để chấm. EngMate chỉ giữ âm thanh trong RAM khi xử lý.'}
              </p>
              <button onClick={() => setConsent(true)}>Đồng ý luyện tập</button>
            </div>
          ) : (
            <>
              <label>
                <input
                  type="checkbox"
                  checked={auto}
                  disabled={busy}
                  onChange={(e) => setAuto(e.target.checked)}
                />{' '}
                Tự thu khi nghe mẫu xong
              </label>
              <button disabled={busy} onClick={record}>
                {preview ? 'Thử chấm mô phỏng' : 'Bắt đầu thu'}
              </button>
            </>
          )}
          {state === 'recording' && <button onClick={mic.finish}>Dừng thu và gửi</button>}
          {busy && <button onClick={cancel}>Hủy</button>}
          {url && <audio ref={replay} controls src={url} aria-label="Nghe lại bản ghi" />}
          <div aria-live="polite">
            {
              (
                {
                  permission: 'Đang xin quyền micro…',
                  recording: 'Đang thu âm…',
                  sending: 'Đang gửi chấm…',
                  listening: 'Đang nghe mẫu…',
                } as Record<string, string>
              )[state]
            }
            {result?.status === 'retake' && (
              <p>Cần thu lại do tín hiệu âm thanh. Bạn có thể nghe mẫu rồi thử lại.</p>
            )}
            {result?.status === 'processing' && <p>Lượt này đang được xử lý.</p>}
            {result?.status === 'scored' && (
              <article>
                <h3>Gợi ý luyện tập · {result.chunk_score}/100</h3>
                <p>Âm nhận được: {result.recognized_ipa}</p>
                {result.words?.map((w, i) => (
                  <div key={i}>
                    <b>
                      {w.text} · {w.score}/100
                    </b>
                    <ul>
                      {w.phones.map((p, j) => (
                        <li key={j} className={p.deleted ? 'shadow-deleted' : ''}>
                          /{p.phone}/ · {p.deleted ? 'Âm bỏ sót' : 'Âm ghi nhận'} · {p.score}/100{' '}
                          {data.ipa_tips.tips.find((t) => t.phone === p.phone)?.tip_vi}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
                {result.feedback?.slice(0, 3).map((f, i) => (
                  <p key={i} lang="en">
                    {f.slice(0, 240)}
                  </p>
                ))}
                <small>Micro và tiếng ồn có thể ảnh hưởng kết quả.</small>
              </article>
            )}
          </div>
          {row.chunks.length > 1 && (
            <nav aria-label="Chuyển cụm">
              <button disabled={busy || !index} onClick={() => select(index - 1)}>
                Cụm trước
              </button>
              <button
                disabled={busy || index === row.chunks.length - 1}
                onClick={() => select(index + 1)}
              >
                Cụm kế
              </button>
            </nav>
          )}
          {total && (
            <article>
              <h3>Điểm luyện câu · tính từ các cụm</h3>
              <p>Gợi ý luyện tập · {total.mean}/100</p>
              <p>Ưu tiên ôn từ điểm thấp đến cao</p>
              <ol>
                {total.ordered.map((c) => (
                  <li key={c.id}>
                    <button disabled={busy} onClick={() => select(row.chunks.indexOf(c))}>
                      {c.text} · {scores[c.id]}
                    </button>
                  </li>
                ))}
              </ol>
            </article>
          )}
        </>
      ) : (
        !note && <p role="status">Đang tải bài luyện…</p>
      )}
      {note && (
        <p role="alert">
          {note}{' '}
          {!data && (
            <button
              onClick={() => {
                setNote('');
                setRetry((n) => n + 1);
              }}
            >
              Tải lại
            </button>
          )}
        </p>
      )}
    </section>
  );
}
