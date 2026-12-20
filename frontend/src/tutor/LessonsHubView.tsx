import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  Clock,
  GraduationCap,
  MessageCircle,
  PlayCircle,
  Search,
  Sparkles,
} from 'lucide-react';
import type { Conversation } from '../types';
import { getLearningCatalog, getLearningProgress, startLearningLesson } from '../learning/api';
import type {
  LearningCatalog,
  LearningLesson,
  LearningProgress,
  LessonProgress,
} from '../learning/types';
import { lessons, type Lesson } from './curriculum';
import styles from './LessonsHubView.module.css';

interface LessonsHubViewProps {
  completedEverydayIds: string[];
  reviewOnly?: boolean;
  onToggleEverydayComplete: (lessonId: string) => void;
  onPracticeEveryday: (lesson: Lesson) => void;
  onStudyToeic: (
    lesson: LearningLesson,
    conversation: Conversation,
    progress: LessonProgress,
  ) => void;
}

type HubTab = 'everyday' | 'toeic';

const STAGE_SHORT_LABELS: Record<string, string> = {
  A1: 'Nền tảng',
  A2: '450',
  B1: '650',
  B2: '800',
  C1: '900+',
};

export function LessonsHubView({
  completedEverydayIds,
  reviewOnly = false,
  onToggleEverydayComplete,
  onPracticeEveryday,
  onStudyToeic,
}: LessonsHubViewProps) {
  const [tab, setTab] = useState<HubTab>(reviewOnly ? 'toeic' : 'everyday');
  const [catalog, setCatalog] = useState<LearningCatalog | null>(null);
  const [progress, setProgress] = useState<LearningProgress | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [activeStageId, setActiveStageId] = useState<string>('');
  const [openModuleIds, setOpenModuleIds] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const [startingId, setStartingId] = useState<string | null>(null);
  const [startError, setStartError] = useState('');

  const requestIds = useRef(new Map<string, string>());
  const startingRef = useRef(false);
  const abortStart = useRef<AbortController | null>(null);

  useEffect(() => () => abortStart.current?.abort(), []);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([getLearningCatalog(controller.signal), getLearningProgress(controller.signal)])
      .then(([cat, prog]) => {
        if (controller.signal.aborted) return;
        setCatalog(cat);
        setProgress(prog);
        if (cat.stages.length) {
          const map = new Map<string, LessonProgress>();
          for (const row of prog.lessons) map.set(row.lesson_id, row);
          const recommendedId = prog.recommended_lesson_id;
          let targetStage = cat.stages[0];
          let targetModule = targetStage.modules[0];
          outer: for (const stage of cat.stages) {
            for (const mod of stage.modules) {
              const hit = mod.lessons.find((l) =>
                recommendedId ? l.id === recommendedId : !map.get(l.id)?.completed,
              );
              if (hit) {
                targetStage = stage;
                targetModule = mod;
                break outer;
              }
            }
          }
          setActiveStageId((prev) => prev || targetStage.id);
          if (targetModule) {
            setOpenModuleIds((prev) => (prev.size ? prev : new Set([targetModule.id])));
          }
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setLoadError(
          error instanceof Error ? error.message : 'Chưa tải được dữ liệu lộ trình TOEIC.',
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [reloadKey]);

  const progressMap = useMemo(() => {
    const map = new Map<string, LessonProgress>();
    for (const row of progress?.lessons ?? []) {
      map.set(row.lesson_id, row);
    }
    return map;
  }, [progress]);

  const reviewSet = useMemo(
    () => new Set(progress?.review_lesson_ids ?? []),
    [progress?.review_lesson_ids],
  );

  // Everyday conversation progress
  const everydaySet = useMemo(() => new Set(completedEverydayIds), [completedEverydayIds]);
  const everydayCompleted = lessons.filter((l) => everydaySet.has(l.id)).length;
  const everydayPct = Math.round((everydayCompleted / lessons.length) * 100);
  const nextEveryday = lessons.find((l) => !everydaySet.has(l.id)) ?? lessons[0];

  // TOEIC overall progress
  const toeicStats = useMemo(() => {
    const stages = catalog?.stages ?? [];
    let total = 0;
    let completed = 0;
    let inProgress = 0;
    for (const stage of stages) {
      for (const mod of stage.modules) {
        for (const lesson of mod.lessons) {
          total++;
          const p = progressMap.get(lesson.id);
          if (p?.completed) completed++;
          else if (p && (p.phase > 0 || p.practice_turns > 0 || p.conversation_id !== null)) {
            inProgress++;
          }
        }
      }
    }
    return { total, completed, inProgress };
  }, [catalog, progressMap]);

  const toeicPct =
    toeicStats.total > 0 ? Math.round((toeicStats.completed / toeicStats.total) * 100) : 0;

  const activeStage =
    catalog?.stages.find((stage) => stage.id === activeStageId) ?? catalog?.stages[0] ?? null;

  const activeStageStats = useMemo(() => {
    if (!activeStage) return { completed: 0, total: 0, next: null as LearningLesson | null };
    let completed = 0;
    let total = 0;
    let next: LearningLesson | null = null;
    for (const mod of activeStage.modules) {
      for (const lesson of mod.lessons) {
        total++;
        if (progressMap.get(lesson.id)?.completed) completed++;
        else if (!next) next = lesson;
      }
    }
    return { completed, total, next };
  }, [activeStage, progressMap]);

  async function launchToeicLesson(lesson: LearningLesson) {
    if (startingRef.current) return;
    startingRef.current = true;
    setStartingId(lesson.id);
    setStartError('');
    const controller = new AbortController();
    abortStart.current = controller;
    const reqId = requestIds.current.get(lesson.id) ?? crypto.randomUUID();
    requestIds.current.set(lesson.id, reqId);
    try {
      const result = await startLearningLesson(lesson.id, reqId, controller.signal);
      if (!controller.signal.aborted) {
        onStudyToeic(lesson, result.conversation, result.progress);
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setStartError(error instanceof Error ? error.message : 'Chưa mở được bài học.');
      }
    } finally {
      startingRef.current = false;
      if (!controller.signal.aborted) setStartingId(null);
    }
  }

  function toggleModule(moduleId: string) {
    setOpenModuleIds((prev) => {
      const next = new Set(prev);
      if (next.has(moduleId)) next.delete(moduleId);
      else next.add(moduleId);
      return next;
    });
  }

  const normalizedQuery = query.trim().toLowerCase();

  return (
    <section className={styles.hub} aria-label="Hệ thống bài học">
      {/* Header */}
      <header className={styles.header}>
        <p className={styles.eyebrow}>HỆ THỐNG BÀI HỌC</p>
        <h1 className={styles.title}>Học theo lộ trình rõ ràng, biết ngay mình đang ở đâu</h1>
        <p className={styles.subtitle}>
          Chọn nhánh <strong>Giao tiếp hằng ngày</strong> để nhập vai cùng Mate hoặc{' '}
          <strong>Luyện TOEIC</strong> để đi từng chặng từ A1 đến 900+.
        </p>
      </header>

      {/* Dual Progress Summary Strip */}
      <div className={styles.overviewGrid}>
        <button
          type="button"
          className={`${styles.overviewCard} ${tab === 'everyday' ? styles.overviewActive : ''}`}
          onClick={() => setTab('everyday')}
        >
          <div className={styles.overviewTop}>
            <span className={`${styles.overviewIcon} ${styles.iconSky}`}>
              <MessageCircle size={18} aria-hidden="true" />
            </span>
            <span className={styles.overviewPct}>{everydayPct}%</span>
          </div>
          <div className={styles.overviewCopy}>
            <strong>Giao tiếp hằng ngày</strong>
            <span>
              {everydayCompleted} / {lessons.length} bài hoàn thành
            </span>
          </div>
          <div className={styles.progressTrack} aria-hidden="true">
            <span className={styles.progressFillSky} style={{ width: `${everydayPct}%` }} />
          </div>
          <p className={styles.overviewNext}>
            {everydayCompleted === lessons.length
              ? 'Bạn đã hoàn thành toàn bộ bài giao tiếp!'
              : `Học tiếp: ${nextEveryday.title}`}
          </p>
        </button>

        <button
          type="button"
          className={`${styles.overviewCard} ${tab === 'toeic' ? styles.overviewActive : ''}`}
          onClick={() => setTab('toeic')}
        >
          <div className={styles.overviewTop}>
            <span className={`${styles.overviewIcon} ${styles.iconMint}`}>
              <GraduationCap size={18} aria-hidden="true" />
            </span>
            <span className={styles.overviewPct}>{loading ? '…' : `${toeicPct}%`}</span>
          </div>
          <div className={styles.overviewCopy}>
            <strong>Luyện TOEIC (A1 → C1)</strong>
            <span>
              {loading
                ? 'Đang tải tiến độ…'
                : `${toeicStats.completed} / ${toeicStats.total} bài xong${
                    toeicStats.inProgress > 0 ? ` · ${toeicStats.inProgress} đang học` : ''
                  }`}
            </span>
          </div>
          <div className={styles.progressTrack} aria-hidden="true">
            <span className={styles.progressFillMint} style={{ width: `${toeicPct}%` }} />
          </div>
          <p className={styles.overviewNext}>
            {activeStage
              ? `Đang ở: ${activeStage.level} · ${activeStage.title}`
              : '5 chặng điểm từ nền tảng đến 900+'}
          </p>
        </button>
      </div>

      {/* Sliding 2-Tab Switcher */}
      <div className={styles.tabBar} role="tablist" aria-label="Chọn nhánh học">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'everyday'}
          className={`${styles.tabBtn} ${tab === 'everyday' ? styles.tabBtnActive : ''}`}
          onClick={() => setTab('everyday')}
        >
          <MessageCircle size={16} aria-hidden="true" />
          <span>Giao tiếp hằng ngày</span>
          <span className={styles.tabCount}>
            {everydayCompleted}/{lessons.length}
          </span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'toeic'}
          className={`${styles.tabBtn} ${tab === 'toeic' ? styles.tabBtnActive : ''}`}
          onClick={() => setTab('toeic')}
        >
          <GraduationCap size={16} aria-hidden="true" />
          <span>Luyện TOEIC</span>
          <span className={styles.tabCount}>
            {toeicStats.completed}/{toeicStats.total || 100}
          </span>
        </button>
      </div>

      {/* Everyday Conversation Tab */}
      {tab === 'everyday' && (
        <div className={styles.everydayGrid} role="tabpanel" aria-label="Bài học giao tiếp">
          {lessons.map((lesson, idx) => {
            const done = everydaySet.has(lesson.id);
            return (
              <article
                key={lesson.id}
                className={`${styles.everydayCard} ${done ? styles.cardDone : ''}`}
              >
                <div className={styles.cardTop}>
                  <span className={styles.lessonIndex}>0{idx + 1}</span>
                  <span
                    className={`${styles.statusBadge} ${done ? styles.statusDone : styles.statusTodo}`}
                  >
                    {done ? (
                      <>
                        <CheckCircle2 size={13} aria-hidden="true" /> Hoàn thành
                      </>
                    ) : (
                      'Chưa học'
                    )}
                  </span>
                </div>
                <h2 className={styles.cardTitle}>{lesson.title}</h2>
                <p className={styles.cardTopic}>{lesson.topic}</p>
                <p className={styles.cardPattern}>
                  <Sparkles size={13} aria-hidden="true" /> {lesson.rule}
                </p>
                <p className={styles.cardExample}>{lesson.example}</p>
                <div className={styles.cardActions}>
                  <button
                    type="button"
                    className={styles.btnPrimary}
                    onClick={() => onPracticeEveryday(lesson)}
                  >
                    <MessageCircle size={15} aria-hidden="true" />
                    <span>Luyện nói với Mate</span>
                  </button>
                  <button
                    type="button"
                    className={styles.btnGhost}
                    onClick={() => onToggleEverydayComplete(lesson.id)}
                  >
                    {done ? 'Đánh dấu chưa học' : 'Đánh dấu xong'}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* TOEIC 100-Lesson Tab */}
      {tab === 'toeic' && (
        <div className={styles.toeicPanel} role="tabpanel" aria-label="Bài học TOEIC">
          {loading ? (
            <div className={styles.stateBox}>Đang tải giáo trình TOEIC và tiến độ của bạn…</div>
          ) : loadError ? (
            <div className={styles.stateBox} role="alert">
              <p>{loadError}</p>
              <button
                type="button"
                className={styles.btnPrimary}
                onClick={() => {
                  setLoading(true);
                  setLoadError('');
                  setReloadKey((k) => k + 1);
                }}
              >
                Thử tải lại
              </button>
            </div>
          ) : activeStage ? (
            <>
              {/* 5 Stage Pills with completion badges */}
              <div className={styles.stageBar} role="tablist" aria-label="Chọn chặng TOEIC">
                {catalog?.stages.map((stage) => {
                  let done = 0;
                  let total = 0;
                  for (const m of stage.modules) {
                    for (const l of m.lessons) {
                      total++;
                      if (progressMap.get(l.id)?.completed) done++;
                    }
                  }
                  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
                  const active = stage.id === activeStage.id;
                  return (
                    <button
                      key={stage.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      className={`${styles.stagePill} ${active ? styles.stagePillActive : ''}`}
                      onClick={() => {
                        setActiveStageId(stage.id);
                        const firstPendingMod =
                          stage.modules.find((m) =>
                            m.lessons.some((l) => !progressMap.get(l.id)?.completed),
                          ) ?? stage.modules[0];
                        if (firstPendingMod) setOpenModuleIds(new Set([firstPendingMod.id]));
                      }}
                    >
                      <div className={styles.stagePillHead}>
                        <strong>{stage.level}</strong>
                        <span>
                          {done}/{total}
                        </span>
                      </div>
                      <span className={styles.stagePillLabel}>
                        {STAGE_SHORT_LABELS[stage.level] ?? stage.title}
                      </span>
                      <div className={styles.stageMiniTrack} aria-hidden="true">
                        <span style={{ width: `${pct}%` }} />
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Active Stage Progress Banner */}
              <div className={styles.stageBanner}>
                <div className={styles.stageBannerInfo}>
                  <div className={styles.stageBannerHead}>
                    <span className={styles.stageBadge}>{activeStage.level}</span>
                    <h2>{activeStage.title}</h2>
                  </div>
                  <p className={styles.stageDesc}>{activeStage.description}</p>
                  <div className={styles.stageProgressRow}>
                    <div className={styles.progressTrack}>
                      <span
                        className={styles.progressFillMint}
                        style={{
                          width: `${
                            activeStageStats.total > 0
                              ? Math.round(
                                  (activeStageStats.completed / activeStageStats.total) * 100,
                                )
                              : 0
                          }%`,
                        }}
                      />
                    </div>
                    <span className={styles.stageProgressText}>
                      {activeStageStats.completed} / {activeStageStats.total} bài (
                      {activeStageStats.total > 0
                        ? Math.round((activeStageStats.completed / activeStageStats.total) * 100)
                        : 0}
                      %)
                    </span>
                  </div>
                </div>
                {activeStageStats.next && (
                  <button
                    type="button"
                    className={styles.btnPrimary}
                    disabled={startingId !== null}
                    onClick={() => void launchToeicLesson(activeStageStats.next!)}
                  >
                    <PlayCircle size={16} aria-hidden="true" />
                    <span>
                      {startingId === activeStageStats.next.id ? 'Đang mở…' : 'Học tiếp bài kế'}
                    </span>
                  </button>
                )}
              </div>

              {/* Search */}
              <div className={styles.searchWrap}>
                <Search size={16} className={styles.searchIcon} aria-hidden="true" />
                <input
                  type="search"
                  className={styles.searchInput}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={`Tìm bài học trong chặng ${activeStage.level}…`}
                  aria-label="Tìm bài học TOEIC"
                />
              </div>

              {startError && (
                <p className={styles.errorBanner} role="alert">
                  {startError}
                </p>
              )}

              {/* Modules Accordion */}
              <div className={styles.moduleList}>
                {activeStage.modules.map((mod) => {
                  const filteredLessons = mod.lessons.filter((lesson) => {
                    if (reviewOnly && !reviewSet.has(lesson.id)) return false;
                    if (!normalizedQuery) return true;
                    return (
                      lesson.title.toLowerCase().includes(normalizedQuery) ||
                      lesson.objective.toLowerCase().includes(normalizedQuery) ||
                      mod.title.toLowerCase().includes(normalizedQuery)
                    );
                  });
                  if (normalizedQuery && filteredLessons.length === 0) return null;
                  if (reviewOnly && filteredLessons.length === 0) return null;

                  const modDone = mod.lessons.filter(
                    (l) => progressMap.get(l.id)?.completed,
                  ).length;
                  const modPct =
                    mod.lessons.length > 0 ? Math.round((modDone / mod.lessons.length) * 100) : 0;
                  const isOpen = Boolean(normalizedQuery) || openModuleIds.has(mod.id);

                  return (
                    <section key={mod.id} className={styles.moduleCard}>
                      <button
                        type="button"
                        className={styles.moduleHead}
                        aria-expanded={isOpen}
                        onClick={() => toggleModule(mod.id)}
                      >
                        <div className={styles.moduleTitleWrap}>
                          <BookOpen size={17} className={styles.moduleIcon} aria-hidden="true" />
                          <div>
                            <h3>{mod.title}</h3>
                            <span className={styles.moduleMeta}>
                              Part {mod.parts.join(', ')} · {modDone}/{mod.lessons.length} bài xong
                            </span>
                          </div>
                        </div>
                        <div className={styles.moduleRight}>
                          <div className={styles.moduleMiniTrack} aria-hidden="true">
                            <span style={{ width: `${modPct}%` }} />
                          </div>
                          <span className={styles.modulePct}>{modPct}%</span>
                          <ChevronDown
                            size={18}
                            className={`${styles.chevron} ${isOpen ? styles.chevronOpen : ''}`}
                            aria-hidden="true"
                          />
                        </div>
                      </button>

                      {isOpen && (
                        <div className={styles.lessonGrid}>
                          {filteredLessons.map((lesson, idx) => {
                            const row = progressMap.get(lesson.id);
                            const done = Boolean(row?.completed);
                            const inProg =
                              !done &&
                              Boolean(
                                row &&
                                (row.phase > 0 ||
                                  row.practice_turns > 0 ||
                                  row.conversation_id !== null),
                              );
                            const isDue = reviewSet.has(lesson.id);
                            return (
                              <article
                                key={lesson.id}
                                className={`${styles.toeicCard} ${
                                  done ? styles.cardDone : inProg ? styles.cardInProgress : ''
                                }`}
                              >
                                <div className={styles.cardTop}>
                                  <span className={styles.lessonIndex}>
                                    {String(idx + 1).padStart(2, '0')}
                                  </span>
                                  <span
                                    className={`${styles.statusBadge} ${
                                      done
                                        ? styles.statusDone
                                        : inProg
                                          ? styles.statusProgress
                                          : styles.statusTodo
                                    }`}
                                  >
                                    {done
                                      ? 'Đã xong'
                                      : inProg
                                        ? `Đang học · B${Math.min(3, (row?.phase ?? 0) + 1)}/3`
                                        : 'Chưa học'}
                                  </span>
                                </div>
                                <h4 className={styles.toeicTitle}>{lesson.title}</h4>
                                <p className={styles.toeicObj}>{lesson.objective}</p>
                                <div className={styles.toeicFooter}>
                                  <span className={styles.metaInfo}>
                                    <Clock size={12} aria-hidden="true" /> {lesson.minutes} phút
                                    {row && row.check_total > 0
                                      ? ` · ${row.check_correct}/${row.check_total} đúng`
                                      : ''}
                                    {isDue ? ' · Cần ôn' : ''}
                                  </span>
                                  <button
                                    type="button"
                                    className={styles.toeicOpenBtn}
                                    disabled={startingId !== null}
                                    onClick={() => void launchToeicLesson(lesson)}
                                  >
                                    <span>
                                      {startingId === lesson.id
                                        ? 'Đang mở…'
                                        : done
                                          ? 'Ôn lại'
                                          : inProg
                                            ? 'Tiếp tục'
                                            : 'Bắt đầu'}
                                    </span>
                                    <ArrowRight size={14} aria-hidden="true" />
                                  </button>
                                </div>
                              </article>
                            );
                          })}
                        </div>
                      )}
                    </section>
                  );
                })}
              </div>
            </>
          ) : null}
        </div>
      )}
    </section>
  );
}
