import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Chat } from '../Chat';
import { BieuTuong } from '../components/BieuTuong';
import {
  chamDiemPhatAm,
  docVanBan,
  dungDoc,
  type PronunciationLanguage,
  type PronunciationScore,
} from '../speech/audio';
import { activateSpeechPreferences } from '../speech/preferences';
import { useThuAm } from '../hooks/useThuAm';
import type { Account, Capabilities, Conversation } from '../types';
import { lessons, localDay, readLearning, tutorTabs, type TutorView } from './curriculum';
import { WorkspaceSidebar } from './WorkspaceSidebar';
import { GalaxyBackdrop } from '../components/GalaxyBackdrop';
import { DashboardView } from './DashboardView';
import { LessonsHubView } from './LessonsHubView';
import { VocabularyView } from './VocabularyView';
import { WorkspaceTopbar } from '../navigation/WorkspaceTopbar';
import { MobileBottomNav } from '../navigation/MobileBottomNav';
import { computeStreakDays } from '../navigation/navConfig';
import { ProfilePage } from '../profile/ProfilePage';
import { SettingsPage } from '../settings/SettingsPage';
import { levels, useAccountProfile } from '../profile/api';
import { RoadmapPage } from '../learning/RoadmapPage';
import { ProgressPage } from '../learning/LearningPages';
import { LearningAccountSummary } from '../learning/LearningAccountSummary';
import { LessonGuide } from '../learning/LessonGuide';
import { getLearningProgress } from '../learning/api';
import type { LearningLesson, LessonProgress } from '../learning/types';
import './course.css';

interface Props {
  account: Account;
  capabilities: Capabilities | null;
  conversations: Conversation[];
  selected: Conversation | null;
  draftIdentity: number | null;
  workspace: number;
  busy: boolean;
  more: boolean;
  error: string;
  onNew: () => void;
  onSelect: (row: Conversation) => void;
  onCreated: (row: Conversation) => void;
  onClose: (row: Conversation) => void;
  onLoadMore: () => void;
  onRetry: () => void;
  onLogout: () => Promise<void>;
}

export function TutorWorkspace(props: Props) {
  const { account, capabilities, conversations, selected, busy, error } = props;
  useLayoutEffect(() => {
    activateSpeechPreferences(account.username);
    return () => {
      dungDoc();
      activateSpeechPreferences(null);
    };
  }, [account.username]);
  const [view, setView] = useState<TutorView>('dashboard');
  const [viewHistory, setViewHistory] = useState<TutorView[]>([]);
  const mainPane = useRef<HTMLElement | null>(null);
  useEffect(() => {
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    if (mainPane.current) {
      mainPane.current.scrollTop = 0;
      const body = mainPane.current.closest('.workspace-body');
      if (body) body.scrollTop = 0;
    }
  }, [view]);
  const [courseLesson, setCourseLesson] = useState<{
    lesson: LearningLesson;
    conversation: Conversation;
    progress: LessonProgress;
  } | null>(null);
  const [courseVoiceRequest, setCourseVoiceRequest] = useState(0);
  const [courseVoiceActive, setCourseVoiceActive] = useState(false);
  const [courseError, setCourseError] = useState('');
  const [reviewOnly, setReviewOnly] = useState(false);
  const courseSync = useRef<AbortController | null>(null);
  useEffect(() => () => courseSync.current?.abort(), []);
  const [learning, setLearning] = useState(() => readLearning(account.username));
  const [toeicSummary, setToeicSummary] = useState<{ completed: number; total: number }>({
    completed: 0,
    total: 100,
  });
  useEffect(() => {
    const controller = new AbortController();
    void getLearningProgress(controller.signal)
      .then((prog) => {
        if (controller.signal.aborted) return;
        setToeicSummary({
          completed: prog.lessons.filter((l) => l.completed).length,
          total: 100,
        });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [account.username, view]);
  const personal = useAccountProfile(account.username);
  const profileLevel = personal.profile?.cefr_level;
  const profileMinutes = personal.profile?.daily_goal_minutes;
  const profileGoal = personal.profile?.learning_goal;
  const goalTitle =
    learning.goal === 'daily'
      ? 'Giao tiếp hằng ngày'
      : learning.goal === 'work'
        ? 'Học tập & công việc'
        : learning.goal;
  useEffect(() => {
    if (profileLevel && profileMinutes && profileGoal)
      queueMicrotask(() =>
        setLearning((old) => ({
          ...old,
          level: profileLevel,
          minutes: profileMinutes,
          goal:
            profileGoal === 'Tiếng Anh công việc'
              ? 'work'
              : profileGoal === 'Giao tiếp tự tin'
                ? 'daily'
                : profileGoal,
        })),
      );
  }, [profileLevel, profileMinutes, profileGoal]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyQuery, setHistoryQuery] = useState('');
  const [historyFilter, setHistoryFilter] = useState<'all' | 'in_progress' | 'closed'>('all');
  const [draft, setDraft] = useState('');
  const [audioBusy, setAudioBusy] = useState(false);
  const [audioError, setAudioError] = useState('');
  const [pronunciationAccent, setPronunciationAccent] = useState<PronunciationLanguage>('en-US');
  const [pronunciationResult, setPronunciationResult] = useState<PronunciationScore | null>(null);
  const [selectedWordIndex, setSelectedWordIndex] = useState<number | null>(null);
  const [storageError, setStorageError] = useState(false);
  const audioAbort = useRef<AbortController | null>(null);
  const historyDrawer = useRef<HTMLElement | null>(null);
  const historyTrigger = useRef<HTMLButtonElement | null>(null);
  const lesson = lessons.find((l) => l.id === learning.lessonId) ?? lessons[1];
  const recording = useThuAm(() => undefined, setAudioError, 'en', {
    processingStatus: 'Đang chấm điểm phát âm...',
    processor: async (blob, signal) => {
      const result = await chamDiemPhatAm(blob, lesson.phrase, signal, {
        language: pronunciationAccent,
      });
      setPronunciationResult(result);
      setSelectedWordIndex(null);
    },
  });
  useEffect(() => {
    try {
      localStorage.setItem(`engmate-learning:${account.username}`, JSON.stringify(learning));
    } catch {
      queueMicrotask(() => setStorageError(true));
    }
  }, [learning, account.username]);
  useEffect(() => {
    document.title = `${view === 'course' ? 'Lớp học TOEIC' : view === 'mate' ? 'Cùng Mate' : view === 'profile' ? 'Hồ sơ học tập' : view === 'settings' ? 'Cài đặt' : view === 'setup' ? 'Mục tiêu học tập' : view === 'summary' ? 'Kết quả buổi học' : tutorTabs.find((t) => t.id === view)?.label} · EngMate AI`;
    return () => {
      audioAbort.current?.abort();
      dungDoc();
    };
  }, [view]);
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setHistoryOpen(false);
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, []);

  useEffect(() => {
    if (!historyOpen) return;
    const trigger = historyTrigger.current;
    historyDrawer.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    const trapFocus = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const buttons =
        historyDrawer.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
      if (!buttons?.length) return;
      const first = buttons[0];
      const last = buttons[buttons.length - 1];
      if (
        !historyDrawer.current?.contains(document.activeElement) ||
        (!event.shiftKey && document.activeElement === last)
      ) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      }
    };
    document.addEventListener('keydown', trapFocus);
    return () => {
      document.removeEventListener('keydown', trapFocus);
      trigger?.focus();
    };
  }, [historyOpen]);

  function navigate(next: TutorView, recordHistory = true) {
    if (recording.active) return;
    audioAbort.current?.abort();
    setAudioBusy(false);
    if (view === 'mate' && next !== 'mate' && !selected && props.draftIdentity) {
      const active = conversations.find((row) => row.conversation_id === props.draftIdentity);
      if (active) props.onSelect(active);
    }
    setAudioError('');
    setPronunciationResult(null);
    setSelectedWordIndex(null);
    setCourseVoiceRequest(0);
    setCourseVoiceActive(false);
    if (recordHistory && next !== view) {
      setViewHistory((old) => [...old.slice(-11), view]);
    }
    setView(next);
    if (next === 'lesson') setReviewOnly(false);
    setHistoryOpen(false);
  }
  function goBack() {
    if (recording.active || !viewHistory.length) return;
    const previous = viewHistory[viewHistory.length - 1];
    setViewHistory((old) => old.slice(0, -1));
    navigate(previous, false);
  }
  function studyLesson(item: LearningLesson, conversation: Conversation, progress: LessonProgress) {
    courseSync.current?.abort();
    setCourseError('');
    props.onCreated(conversation);
    setCourseLesson({ lesson: item, conversation, progress });
    setCourseVoiceActive(false);
    setCourseVoiceRequest(1);
    setViewHistory((old) => [...old.slice(-11), view]);
    setView('course');
  }
  function syncCourse() {
    if (!courseLesson) return;
    const identity = courseLesson.conversation.conversation_id;
    courseSync.current?.abort();
    const abort = new AbortController();
    courseSync.current = abort;
    void getLearningProgress(abort.signal)
      .then((data) => {
        if (abort.signal.aborted) return;
        const progress = data.lessons.find((row) => row.lesson_id === courseLesson.lesson.id);
        if (progress)
          setCourseLesson((old) =>
            old?.conversation.conversation_id === identity ? { ...old, progress } : old,
          );
        setCourseError('');
      })
      .catch(() => {
        if (!abort.signal.aborted)
          setCourseError('Chưa cập nhật được lượt luyện. Bạn có thể thử đồng bộ lại.');
      });
  }
  function startPractice(kind: 'practice' | 'explain' | 'assessment' | 'review') {
    const prompts = {
      practice: `Mate ơi, hãy hướng dẫn tôi luyện hội thoại về “${lesson.topic}” ở mức ${learning.level}. Giải thích ngắn bằng tiếng Việt, rồi đóng vai người đối thoại và hỏi từng câu bằng tiếng Anh. Hãy đợi tôi trả lời rồi sửa lỗi nhẹ nhàng. Bắt đầu với mẫu: ${lesson.example}`,
      explain: `Mate hãy giải thích thêm cấu trúc “${lesson.rule}” ở mức ${learning.level}, cho một ví dụ dễ hiểu rồi hỏi tôi một câu thực hành.`,
      assessment: `Mate hãy đánh giá sơ bộ tiếng Anh của tôi để học ${learning.goal === 'work' ? 'học tập và công việc' : goalTitle}, ${learning.minutes} phút mỗi ngày. Tôi tự chọn mức ${learning.level}. Hãy hỏi 3 câu lần lượt, đợi tôi trả lời từng câu rồi mới đưa nhận xét; không khẳng định trình độ khi chưa đủ bằng chứng.`,
      review: `Mate hãy giúp tôi ôn các cụm: ${lesson.words.map((w) => w[0]).join(', ')}. Cho tình huống về ${lesson.topic}, hỏi từng câu và chờ tôi trả lời trước khi nhận xét.`,
    };
    props.onNew();
    setDraft(prompts[kind]);
    setView('mate');
  }
  function complete() {
    setLearning((old) => ({
      ...old,
      completed: [...new Set([...old.completed, lesson.id])],
      days: [...new Set([...old.days, localDay()])],
    }));
    navigate('summary');
  }
  async function listen() {
    if (audioBusy) {
      audioAbort.current?.abort();
      dungDoc();
      setAudioBusy(false);
      return;
    }
    setAudioError('');
    setAudioBusy(true);
    const controller = new AbortController();
    audioAbort.current = controller;
    try {
      await docVanBan(lesson.phrase, 1, controller.signal);
    } catch (e) {
      if (!controller.signal.aborted && audioAbort.current === controller)
        setAudioError(e instanceof Error ? e.message : 'Chưa phát được âm thanh.');
    } finally {
      if (audioAbort.current === controller) setAudioBusy(false);
    }
  }
  function toggleWord(key: string) {
    setLearning((old) => ({
      ...old,
      remembered: old.remembered.includes(key)
        ? old.remembered.filter((x) => x !== key)
        : [...old.remembered, key],
    }));
  }
  const pageHeading = {
    course: [
      'GÓC LUYỆN NÓI CÙNG MATE',
      'Cùng Mate luyện tập',
      'Nghe Mate chia sẻ, trả lời và luyện lại từng bước.',
    ],
    profile: [
      'TÀI KHOẢN CỦA BẠN',
      'Hồ sơ học tập',
      'Thông tin cá nhân và mục tiêu học tiếng Anh của bạn.',
    ],
    settings: [
      'THIẾT LẬP HỌC TẬP',
      'Cài đặt',
      'Tùy chỉnh giao diện, âm thanh và không gian học tập theo ý bạn.',
    ],
    roadmap: [
      'LỘ TRÌNH CỦA BẠN',
      'Từng bước đến giao tiếp tự tin',
      `${learning.minutes} phút mỗi ngày · ${goalTitle}`,
    ],
    lesson: [
      'LỚP HỌC CÙNG MATE',
      lesson.topic,
      'Nghe Mate giảng, thử nói và tự tin dùng điều vừa học.',
    ],
    pronunciation: [
      'LUYỆN PHÁT ÂM',
      'Nói rõ hơn, tự nhiên hơn',
      'Nghe mẫu, đọc lại rồi luyện từng âm cùng Mate.',
    ],
    vocabulary: [
      'ÔN TẬP GIAO TIẾP',
      'Nhớ từ qua tình huống',
      'Đọc ví dụ, tự kiểm tra và đánh dấu những cụm bạn đã nhớ.',
    ],
    progress: [
      'HÀNH TRÌNH CỦA BẠN',
      'Tiến bộ từ những cuộc trò chuyện nhỏ',
      'Mỗi lần thực hành là một bước tiến. Cùng nhìn lại hành trình của bạn.',
    ],
    setup: [
      'BƯỚC KHỞI ĐẦU',
      'Để Mate hiểu bạn hơn',
      'Chọn mục tiêu và nhịp học. Mate sẽ hướng dẫn theo lựa chọn của bạn.',
    ],
    summary: [
      'BUỔI HỌC ĐÃ ĐƯỢC GHI NHẬN',
      'Thêm một bước tiến. Giỏi lắm!',
      'Bạn đã tự xác nhận hoàn thành bài học. Hãy dùng lại điều vừa học trong cuộc sống.',
    ],
    dashboard: ['', 'Trang chủ', ''],
    mate: ['', 'Nói cùng Mate', ''],
  }[view];
  const week = Array.from({ length: 7 }, (_, i) => {
    const date = new Date();
    date.setDate(date.getDate() - 6 + i);
    return { day: localDay(date), label: date.toLocaleDateString('vi-VN', { weekday: 'short' }) };
  });

  const streakDays = computeStreakDays(learning.days);
  const nextLevel = levels[Math.min(levels.indexOf(learning.level) + 1, levels.length - 1)];

  return (
    <div className={`tutor-shell workspace-shell tutor-view-${view}`}>
      <GalaxyBackdrop />
      <a className="skip-link" href="#noi-dung">
        Đến nội dung học
      </a>
      <WorkspaceSidebar
        account={account}
        displayName={personal.profile?.display_name}
        avatar={personal.avatar}
        view={view}
        streakDays={streakDays}
        disabled={recording.active}
        busy={busy}
        onNavigate={navigate}
        onNew={() => {
          props.onNew();
          setDraft('');
          navigate('mate');
        }}
        onHistory={() => {
          historyTrigger.current = document.querySelector<HTMLButtonElement>(
            '[data-workspace-history]',
          );
          setHistoryOpen(true);
        }}
        onLogout={props.onLogout}
      />
      <div className="workspace-body">
        <WorkspaceTopbar
          view={view}
          canGoBack={viewHistory.length > 0}
          disabled={recording.active}
          level={learning.level}
          nextLevel={nextLevel}
          streakDays={streakDays}
          courseTitle={courseLesson?.lesson.title}
          lessonTopic={lesson.topic}
          onBack={goBack}
          onHistory={() => {
            historyTrigger.current = document.querySelector<HTMLButtonElement>(
              '[data-workspace-history]',
            );
            setHistoryOpen(true);
          }}
          onNavigate={navigate}
        />
        <main id="noi-dung" className="tutor-main" tabIndex={-1} ref={mainPane}>
          {(!capabilities?.chat || error) && (
            <div className="notice" role="alert">
              {error || capabilities?.reason || 'Đang kết nối với Mate…'}{' '}
              <button className="text-button" onClick={props.onRetry}>
                Kiểm tra lại
              </button>
            </div>
          )}
          {storageError && (
            <p role="status" className="tutor-storage-note">
              Trình duyệt không cho lưu tiến độ; lựa chọn chỉ được giữ trong phiên này.
            </p>
          )}
          <div key={view} className="tutor-view-stage">
            {view === 'mate' ? (
              <>
                <Chat
                  key={selected?.conversation_id ?? `draft-${props.workspace}`}
                  conversation={selected}
                  capabilities={capabilities}
                  onCreated={props.onCreated}
                  onClose={props.onClose}
                  initialDraft={draft}
                  onDraftChange={setDraft}
                />
              </>
            ) : (
              <section className="tutor-page">
                {!['dashboard', 'roadmap', 'lesson', 'setup', 'progress'].includes(view) && (
                  <header className="tutor-page-heading">
                    <span className="eyebrow">{pageHeading[0]}</span>
                    <h1>{pageHeading[1]}</h1>
                    <p>{pageHeading[2]}</p>
                  </header>
                )}
                {view === 'dashboard' && (
                  <DashboardView
                    displayName={personal.profile?.display_name || account.username}
                    level={learning.level}
                    goalTitle={goalTitle}
                    dailyMinutes={learning.minutes}
                    completedCount={learning.completed.length}
                    totalLessons={lessons.length}
                    toeicCompleted={toeicSummary.completed}
                    toeicTotal={toeicSummary.total}
                    rememberedCount={learning.remembered.length}
                    streakDays={streakDays}
                    conversationsCount={conversations.length}
                    currentCourseTitle={courseLesson?.lesson.title}
                    onNavigate={(next) => navigate(next)}
                    onStartChat={() => navigate('mate')}
                  />
                )}
                {view === 'profile' &&
                  (personal.loading ? (
                    <p role="status">Đang tải hồ sơ…</p>
                  ) : personal.error || !personal.profile ? (
                    <div className="tutor-card">
                      <p role="alert">{personal.error || 'Chưa tải được hồ sơ.'}</p>
                      <button className="tutor-button" onClick={personal.refresh}>
                        Thử tải lại hồ sơ
                      </button>
                    </div>
                  ) : (
                    <>
                      <LearningAccountSummary onPlan={() => navigate('roadmap')} />
                      <ProfilePage
                        key={`${account.username}:${personal.revision}`}
                        account={account}
                        profile={personal.profile}
                        avatar={personal.avatar}
                        avatarError={personal.avatarError}
                        remembered={learning.remembered.length}
                        completed={learning.completed.length}
                        onSaved={personal.onSaved}
                        onAvatarChanged={personal.avatarChanged}
                        onReload={personal.refresh}
                      />
                    </>
                  ))}
                {view === 'settings' && (
                  <SettingsPage
                    account={account}
                    learning={learning}
                    onNavigateProfile={() => navigate('profile')}
                    onNavigateSetup={() => navigate('setup')}
                    onLogout={props.onLogout}
                  />
                )}
                {(view === 'roadmap' || view === 'setup') && <RoadmapPage onStudy={studyLesson} />}
                {view === 'lesson' && (
                  <>
                    {courseLesson && (
                      <div className="learning-resume learning-card">
                        <p>
                          Bài đang mở: <strong>{courseLesson.lesson.title}</strong>
                        </p>
                        <button className="tutor-button" onClick={() => navigate('course')}>
                          Quay lại bài đang học
                        </button>
                      </div>
                    )}
                    <LessonsHubView
                      key={String(reviewOnly)}
                      completedEverydayIds={learning.completed}
                      reviewOnly={reviewOnly}
                      onToggleEverydayComplete={(lessonId) =>
                        setLearning((old) => ({
                          ...old,
                          completed: old.completed.includes(lessonId)
                            ? old.completed.filter((id) => id !== lessonId)
                            : [...old.completed, lessonId],
                        }))
                      }
                      onPracticeEveryday={(item) => {
                        setDraft(
                          `Let's practice "${item.topic}" together! Start a casual English role-play using "${item.rule}".`,
                        );
                        setLearning((old) => ({ ...old, lessonId: item.id }));
                        navigate('mate');
                      }}
                      onStudyToeic={studyLesson}
                    />
                  </>
                )}
                {view === 'progress' && (
                  <ProgressPage
                    everydayCompletedIds={learning.completed}
                    onStudy={studyLesson}
                    onLessons={(review = false) => {
                      navigate('lesson');
                      setReviewOnly(review);
                    }}
                  />
                )}
                {view === 'course' && courseLesson && (
                  <>
                    <div className="course-help">
                      <span>
                        Nói “Mate next step” hoặc “Mate previous step”. Chọn tiếng Việt trong menu
                        âm thanh nếu muốn hỏi bằng tiếng Việt.
                      </span>
                      <span>Tiến độ lưu vào tài khoản của bạn.</span>
                    </div>
                    {!capabilities?.realtime && (
                      <p role="status">
                        Giọng nói chưa sẵn sàng. Bạn vẫn có thể gõ để học với Mate.{' '}
                        {capabilities?.reason}
                      </p>
                    )}
                    {courseError && (
                      <p role="alert" className="error-text">
                        {courseError}{' '}
                        <button className="text-button" onClick={syncCourse}>
                          Đồng bộ lại
                        </button>
                      </p>
                    )}
                    <div className="course-studio">
                      <LessonGuide
                        key={courseLesson.lesson.id}
                        lesson={courseLesson.lesson}
                        progress={courseLesson.progress}
                        voiceActive={courseVoiceActive}
                        onProgress={(progress) =>
                          setCourseLesson((old) => (old ? { ...old, progress } : old))
                        }
                        onExit={() => navigate('lesson')}
                        onStartVoice={
                          capabilities?.realtime
                            ? () => setCourseVoiceRequest((old) => old + 1)
                            : undefined
                        }
                      />
                      <Chat
                        key={`course-${courseLesson.conversation.conversation_id}`}
                        conversation={courseLesson.conversation}
                        capabilities={capabilities}
                        onCreated={props.onCreated}
                        onClose={(conversation) => {
                          props.onClose(conversation);
                          setCourseLesson(null);
                          navigate('roadmap');
                        }}
                        lessonOpening={
                          courseLesson.progress.practice_turns === 0
                            ? courseLesson.lesson.opening
                            : undefined
                        }
                        startVoiceRequest={courseVoiceRequest}
                        recognitionLanguage="en"
                        onLearningSync={syncCourse}
                        onVoiceActive={setCourseVoiceActive}
                      />
                    </div>
                  </>
                )}
                {(view === 'pronunciation' || view === 'vocabulary') && (
                  <label className="practice-topic">
                    Chủ đề giao tiếp
                    <select
                      value={lesson.id}
                      disabled={recording.active || audioBusy}
                      onChange={(event) => {
                        setLearning((old) => ({ ...old, lessonId: event.target.value }));
                        setPronunciationResult(null);
                        setSelectedWordIndex(null);
                        recording.clear();
                      }}
                    >
                      {lessons.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.topic}
                        </option>
                      ))}
                    </select>
                    <span>Câu mẫu và cụm từ giao tiếp; nội dung TOEIC nằm trong từng bài học.</span>
                  </label>
                )}
                {view === 'pronunciation' && (
                  <>
                    <article className="tutor-card phrase-card">
                      <div className="phrase-card-head">
                        <span className="eyebrow">CÂU LUYỆN TẬP</span>
                        <div className="accent-switch" role="group" aria-label="Chuẩn phát âm">
                          {(['en-US', 'en-GB'] as const).map((accent) => (
                            <button
                              key={accent}
                              type="button"
                              className={`tutor-chip ${pronunciationAccent === accent ? 'remembered' : ''}`}
                              disabled={recording.active}
                              aria-pressed={pronunciationAccent === accent}
                              onClick={() => setPronunciationAccent(accent)}
                            >
                              {accent === 'en-US' ? 'Anh - Mỹ (US)' : 'Anh - Anh (UK)'}
                            </button>
                          ))}
                        </div>
                      </div>
                      {pronunciationResult && pronunciationResult.words.length > 0 ? (
                        <div className="pronunciation-words" lang="en">
                          {pronunciationResult.words.map((word, index) => {
                            const tier =
                              word.score >= 80 ? 'good' : word.score >= 60 ? 'fair' : 'weak';
                            return (
                              <button
                                key={`${word.text}-${index}`}
                                type="button"
                                className={`pronunciation-word is-${tier} ${selectedWordIndex === index ? 'is-selected' : ''}`}
                                onClick={() =>
                                  setSelectedWordIndex((cur) => (cur === index ? null : index))
                                }
                              >
                                <span>{word.text}</span>
                                <small>{Math.round(word.score)}</small>
                              </button>
                            );
                          })}
                        </div>
                      ) : (
                        <h2>{lesson.phrase}</h2>
                      )}
                      <p>{lesson.ipa}</p>
                      {selectedWordIndex !== null &&
                        pronunciationResult?.words[selectedWordIndex] && (
                          <div className="pronunciation-phones-detail" aria-live="polite">
                            <strong>
                              Chi tiết âm vị “{pronunciationResult.words[selectedWordIndex].text}”:
                            </strong>
                            <div className="phone-pill-row" lang="en">
                              {pronunciationResult.words[selectedWordIndex].phones.map(
                                (phone, phoneIndex) => (
                                  <span
                                    key={`${phone.phone}-${phoneIndex}`}
                                    className={`phone-pill ${phone.deleted ? 'is-deleted' : phone.score >= 80 ? 'is-good' : phone.score >= 60 ? 'is-fair' : 'is-weak'}`}
                                  >
                                    /{phone.phone}/ ·{' '}
                                    {phone.deleted ? 'thiếu âm' : Math.round(phone.score)}
                                  </span>
                                ),
                              )}
                            </div>
                          </div>
                        )}
                    </article>
                    <div className="pronunciation-columns">
                      <article className="tutor-card">
                        <span className="eyebrow">ĐÁNH GIÁ PHÁT ÂM</span>
                        <BieuTuong ten="mic" size={32} />
                        {recording.active ? (
                          <>
                            <h3>{recording.status}</h3>
                            <p>Đọc rõ từng từ theo câu mẫu phía trên.</p>
                          </>
                        ) : pronunciationResult ? (
                          pronunciationResult.retake || !pronunciationResult.ok ? (
                            <>
                              <h3>Cần đọc lại</h3>
                              <p>
                                {pronunciationResult.message ||
                                  'Âm thanh chưa đủ rõ để chấm điểm. Hãy thử đọc lại gần micro hơn nhé.'}
                              </p>
                            </>
                          ) : (
                            <>
                              <div className="pronunciation-score-badge">
                                <strong>{Math.round(pronunciationResult.score ?? 0)}</strong>
                                <span>/ 100 điểm</span>
                              </div>
                              <h3>
                                {(pronunciationResult.score ?? 0) >= 85
                                  ? 'Phát âm rất tốt!'
                                  : (pronunciationResult.score ?? 0) >= 65
                                    ? 'Khá rõ, có thể cải thiện thêm'
                                    : 'Cần luyện thêm một chút'}
                              </h3>
                              {pronunciationResult.recognized_phones && (
                                <p className="recognized-phones" lang="en">
                                  Âm nhận diện: /{pronunciationResult.recognized_phones}/
                                </p>
                              )}
                              {recording.audio && (
                                <audio
                                  className="pronunciation-playback"
                                  controls
                                  src={recording.audio}
                                  aria-label="Nghe lại bản ghi âm của bạn"
                                />
                              )}
                            </>
                          )
                        ) : (
                          <>
                            <h3>Thử một lần, tự tin hơn</h3>
                            <p>
                              Nhấn “Đọc lại câu này” để Blaze AI chấm điểm phát âm từng từ và từng
                              âm vị.
                            </p>
                          </>
                        )}
                        <small>Chạm vào từng từ ở khung trên để xem điểm chi tiết các âm vị.</small>
                      </article>
                      <article className="tutor-card">
                        <span className="eyebrow violet">MATE GỢI Ý</span>
                        <h2>Âm {lesson.sound}</h2>
                        <p>{lesson.soundTip}</p>
                        {pronunciationResult && pronunciationResult.feedback.length > 0 && (
                          <ul className="pronunciation-feedback-list">
                            {pronunciationResult.feedback.map((item, idx) => (
                              <li key={idx}>{item}</li>
                            ))}
                          </ul>
                        )}
                        <span className="cyan">
                          “Không cần hoàn hảo. Mình luyện từng chút một nhé.”
                        </span>
                      </article>
                    </div>
                    {audioError && (
                      <p role="alert" className="error-text">
                        {audioError}
                      </p>
                    )}
                    <div className="page-actions">
                      <button
                        className="tutor-button"
                        disabled={!capabilities?.speech || recording.active}
                        onClick={() => void listen()}
                      >
                        <BieuTuong ten={audioBusy ? 'stop' : 'play'} size={16} />
                        {audioBusy ? 'Dừng nghe mẫu' : 'Nghe phát âm mẫu'}
                      </button>
                      <button
                        className={`tutor-button ${recording.active ? 'selected' : ''}`}
                        disabled={!capabilities?.speech || audioBusy}
                        onClick={() => void recording.toggle()}
                      >
                        <BieuTuong ten={recording.recording ? 'stop' : 'mic'} size={16} />
                        {recording.active ? recording.status : 'Đọc lại câu này'}
                      </button>
                      <button
                        className="tutor-button primary"
                        disabled={recording.active}
                        onClick={() => navigate('vocabulary')}
                      >
                        Tiếp tục · Ôn từ vựng <BieuTuong ten="arrow" size={16} />
                      </button>
                    </div>
                  </>
                )}
                {view === 'vocabulary' && (
                  <VocabularyView
                    lesson={lesson}
                    rememberedKeys={learning.remembered}
                    canSpeak={Boolean(capabilities?.speech)}
                    onToggleWord={toggleWord}
                    onSpeak={(text) => {
                      if (!capabilities?.speech) return;
                      audioAbort.current?.abort();
                      const controller = new AbortController();
                      audioAbort.current = controller;
                      setAudioError('');
                      void docVanBan(text, 1, controller.signal).catch((e) => {
                        if (!controller.signal.aborted) {
                          setAudioError(
                            e instanceof Error ? e.message : 'Không phát được âm thanh.',
                          );
                        }
                      });
                    }}
                    onStartReview={() => startPractice('review')}
                    onBackToLesson={() => navigate('lesson')}
                    onComplete={complete}
                  />
                )}
                {view === 'summary' && (
                  <>
                    <div className="stats-grid">
                      <article className="tutor-card">
                        <span className="eyebrow">BÀI ĐÃ HỌC</span>
                        <strong>
                          {learning.completed.length} / {lessons.length}
                        </strong>
                        <p>
                          Buổi ôn giao tiếp tự xác nhận trên trình duyệt này, riêng với bài TOEIC.
                        </p>
                      </article>
                      <article className="tutor-card">
                        <span className="eyebrow">HỘI THOẠI ĐÃ TẢI</span>
                        <strong>
                          {conversations.length}
                          {props.more ? '+' : ''} cuộc
                        </strong>
                        <p>Lịch sử từ tài khoản của bạn</p>
                      </article>
                      <article className="tutor-card">
                        <span className="eyebrow">TỪ VỰNG ĐÃ NHỚ</span>
                        <strong>{learning.remembered.length} cụm từ</strong>
                        <p>Theo các cụm bạn đã đánh dấu</p>
                      </article>
                    </div>
                    <div className="progress-columns">
                      <article className="tutor-card">
                        <span className="eyebrow">NHỊP HỌC 7 NGÀY</span>
                        <div className="week-chart">
                          {week.map(({ day, label }) => (
                            <div key={day}>
                              <span
                                className={learning.days.includes(day) ? 'studied' : ''}
                                aria-label={`${day}: ${learning.days.includes(day) ? 'Có hoàn thành bài' : 'Chưa ghi nhận'}`}
                              />
                              <small>{label}</small>
                            </div>
                          ))}
                        </div>
                      </article>
                      <article className="tutor-card">
                        <span className="eyebrow violet">
                          {view === 'summary' ? 'GỢI Ý CHO BUỔI TIẾP THEO' : 'MỤC TIÊU HỌC TẬP'}
                        </span>
                        <h2>{view === 'summary' ? lesson.topic : 'Đều đặn hơn mỗi ngày'}</h2>
                        <p>
                          {learning.minutes} phút mỗi ngày · Mức tự chọn {learning.level}
                        </p>
                        <p>
                          {view === 'summary'
                            ? 'Ôn lại mẫu câu, luyện phát âm và thử kể một tình huống của chính bạn.'
                            : 'Giữ nhịp học phù hợp với bạn. Đừng ngại hỏi lại khi cần Mate giải thích.'}
                        </p>
                        <button className="text-button" onClick={() => startPractice('review')}>
                          Ôn lại cùng Mate <BieuTuong ten="arrow" size={16} />
                        </button>
                      </article>
                    </div>
                    <p className="tutor-storage-note">
                      Mục tiêu, bài hoàn thành và từ đã nhớ lưu riêng cho tài khoản trên trình duyệt
                      này. Lịch sử hội thoại lưu trong tài khoản.
                    </p>
                    <div className="page-actions">
                      <button className="tutor-button" onClick={() => navigate('pronunciation')}>
                        Ôn lại phần phát âm
                      </button>
                      <button
                        className="tutor-button primary"
                        onClick={() => navigate(view === 'summary' ? 'progress' : 'roadmap')}
                      >
                        {view === 'summary' ? 'Xem tiến độ học tập' : 'Tiếp tục lộ trình'}{' '}
                        <BieuTuong ten="arrow" size={16} />
                      </button>
                    </div>
                  </>
                )}
              </section>
            )}
          </div>
        </main>
        <footer className="tutor-footer">
          <span>EngMate AI · Mỗi buổi học là một bước tiến</span>
          <span>Bạn đồng hành AI của bạn</span>
        </footer>
      </div>
      {historyOpen && (
        <>
          <button
            className="tutor-history-backdrop"
            aria-label="Đóng danh sách hội thoại"
            onClick={() => setHistoryOpen(false)}
          />
          <aside
            className="tutor-history"
            ref={historyDrawer}
            role="dialog"
            aria-modal="true"
            aria-label="Lịch sử hội thoại"
          >
            <header>
              <h2>Lịch sử hội thoại</h2>
              <button
                className="icon-button"
                autoFocus
                aria-label="Đóng lịch sử"
                onClick={() => setHistoryOpen(false)}
              >
                <BieuTuong ten="close" />
              </button>
            </header>
            <button
              className="tutor-button primary full-width"
              disabled={busy}
              onClick={() => {
                props.onNew();
                setDraft('');
                navigate('mate');
              }}
            >
              Hội thoại mới <BieuTuong ten="plus" size={16} />
            </button>
            <div className="history-controls">
              <input
                type="search"
                className="history-search"
                value={historyQuery}
                onChange={(e) => setHistoryQuery(e.target.value)}
                placeholder="Tìm kiếm hội thoại..."
                aria-label="Tìm kiếm lịch sử hội thoại"
              />
              <div className="history-filters" role="group" aria-label="Lọc trạng thái hội thoại">
                <button
                  type="button"
                  className={`history-filter-chip ${historyFilter === 'all' ? 'active' : ''}`}
                  onClick={() => setHistoryFilter('all')}
                >
                  Tất cả
                </button>
                <button
                  type="button"
                  className={`history-filter-chip ${historyFilter === 'in_progress' ? 'active' : ''}`}
                  onClick={() => setHistoryFilter('in_progress')}
                >
                  Đang mở
                </button>
                <button
                  type="button"
                  className={`history-filter-chip ${historyFilter === 'closed' ? 'active' : ''}`}
                  onClick={() => setHistoryFilter('closed')}
                >
                  Đã kết thúc
                </button>
              </div>
            </div>
            <nav aria-label="Danh sách hội thoại">
              {conversations
                .filter((row) => {
                  if (historyFilter === 'in_progress' && row.status !== 'in_progress') return false;
                  if (historyFilter === 'closed' && row.status === 'in_progress') return false;
                  const q = historyQuery.trim().toLowerCase();
                  if (!q) return true;
                  return row.title.toLowerCase().includes(q);
                })
                .map((row) => (
                  <button
                    className={`history-item ${(selected?.conversation_id ?? props.draftIdentity) === row.conversation_id ? 'active' : ''}`}
                    key={row.conversation_id}
                    aria-current={
                      (selected?.conversation_id ?? props.draftIdentity) === row.conversation_id
                        ? 'page'
                        : undefined
                    }
                    aria-label={`${row.title}, ${new Date(row.created_at).toLocaleDateString('vi-VN')}${row.status !== 'in_progress' ? ', Đã kết thúc' : ''}`}
                    onClick={() => {
                      setDraft('');
                      props.onSelect(row);
                      navigate('mate');
                    }}
                  >
                    <BieuTuong ten="chat" size={18} />
                    <span>
                      {row.title}
                      <small>
                        {new Date(row.created_at).toLocaleDateString('vi-VN')}
                        {row.status !== 'in_progress' ? ' · Đã kết thúc' : ''}
                      </small>
                    </span>
                  </button>
                ))}
              {!conversations.length && <p className="muted">Chưa có hội thoại.</p>}
              {props.more && (
                <button className="text-button" disabled={busy} onClick={props.onLoadMore}>
                  Tải thêm hội thoại
                </button>
              )}
            </nav>
          </aside>
        </>
      )}
      <MobileBottomNav
        view={view}
        disabled={recording.active}
        busy={busy}
        onNavigate={navigate}
        onNew={() => {
          props.onNew();
          setDraft('');
          navigate('mate');
        }}
        onHistory={() => {
          historyTrigger.current = document.querySelector<HTMLButtonElement>('[data-mobile-more]');
          setHistoryOpen(true);
        }}
        onLogout={props.onLogout}
      />
    </div>
  );
}
