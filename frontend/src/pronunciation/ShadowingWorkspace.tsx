import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { apiFetch } from '../api/database';
import { useCapture, type AppliedTrackSettings, type CaptureEmptyReason } from './capture';
import type { AudioEnvironmentWarning } from './noiseVad';
import { readVadConfig, type ShadowingVadKind } from './vad/config';
import type { VadPhase } from './vad/speechStateMachine';

const VAD_CONFIG = readVadConfig();

const VAD_PHASE_LABEL: Record<VadPhase, string> = {
  waiting: 'Đang chờ bạn nói…',
  listening: 'Đang nghe…',
  stopped: 'Đã dừng — đang xử lý',
};

const VAD_KIND_LABEL: Record<ShadowingVadKind, string> = {
  silero: 'AI (Silero)',
  adaptive_spectral: 'phổ giọng nói',
  energy: 'năng lượng',
};
import {
  fetchShadowingLessonDetail,
  fetchShadowingLessons,
  fetchShadowingProgress,
  submitShadowingAttempt,
  type LessonProgressItem,
  type ShadowingAttemptResult,
  type ShadowingLessonDetail,
  type ShadowingLessonSummary,
  type ShadowingPracticeMode,
  type ShadowingProgressData,
  type ShadowingScoringMode,
  type WordAlignmentItem,
} from './shadowingApi';
import './shadowing.css';

const SPEEDS = [0.5, 0.75, 1, 1.25] as const;
const LOOPS: { value: number; label: string }[] = [
  { value: 1, label: '1 lần' },
  { value: 3, label: '3 lần' },
  { value: 5, label: '5 lần' },
  { value: 0, label: '∞ Vô hạn' },
];

const LEVEL_LABELS: Record<string, string> = {
  A1: 'A1 · Cơ bản',
  A2: 'A2 · Sơ trung cấp',
  B1: 'B1 · Trung cấp',
  B2: 'B2 · Trung cao cấp',
  C1: 'C1 · Cao cấp',
};

function formatDurationVi(totalSeconds: number): string {
  if (totalSeconds <= 0) return '0 giây';
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  if (mins === 0) return `${secs} giây`;
  return secs > 0 ? `${mins} phút ${secs}s` : `${mins} phút`;
}

function describeMicError(reason?: string): string {
  if (reason === 'denied') {
    return 'Bạn đã từ chối quyền micro. Hãy cấp quyền micro trên thanh địa chỉ trình duyệt rồi bấm Thử lại.';
  }
  if (reason === 'no_device') {
    return 'Không tìm thấy thiết bị micro nào trên máy. Hãy cắm micro/tai nghe rồi bấm Thử lại.';
  }
  if (reason === 'unsupported') {
    return 'Trình duyệt hiện tại chưa hỗ trợ thu âm chuẩn AudioWorklet. Hãy dùng Chrome hoặc Edge mới nhất.';
  }
  return 'Không khởi động được micro. Vui lòng kiểm tra thiết bị âm thanh rồi bấm Thử lại.';
}

function wordSymbol(status: WordAlignmentItem['status']): string {
  if (status === 'correct') return '✓';
  if (status === 'substituted') return '✗';
  if (status === 'missing') return '⊘';
  return '+';
}

function wordStatusText(status: WordAlignmentItem['status']): string {
  if (status === 'correct') return 'Khớp';
  if (status === 'substituted') return 'Sai từ';
  if (status === 'missing') return 'Thiếu';
  return 'Từ thừa';
}

function describeAudioWarning(warning: AudioEnvironmentWarning): string {
  if (warning === 'too_noisy') {
    return 'Môi trường xung quanh đang khá ồn. Bạn hãy nói sát micro hoặc đeo tai nghe có mic để máy nhận dạng chuẩn hơn.';
  }
  if (warning === 'clipping') {
    return 'Âm thanh thu vào hơi lớn dẫn đến vỡ tiếng (clipping). Hãy đặt micro xa miệng hơn một chút.';
  }
  if (warning === 'too_quiet') {
    return 'Giọng thu hơi nhỏ nên máy khó nghe rõ. Bạn hãy nói to hơn hoặc đưa micro lại gần nhé.';
  }
  return '';
}

function describeEmptyCapture(reason?: CaptureEmptyReason): string {
  if (reason === 'too_noisy') {
    return 'Chưa nghe rõ giọng bạn trên nền tạp âm xung quanh (lượt này không tính điểm). Hãy đeo tai nghe có mic hoặc nói gần micro hơn rồi bấm Đọc lại nhé.';
  }
  if (reason === 'too_quiet') {
    return 'Âm lượng giọng nói quá nhỏ nên máy chưa nhận diện được (lượt này không tính điểm). Hãy nói to, rõ vào micro rồi thử lại.';
  }
  return 'Chưa phát hiện giọng nói trong bản ghi (chỉ có khoảng lặng hoặc tiếng ồn nền — không tính điểm). Bạn hãy bấm Đọc lại nhé.';
}

export function ShadowingWorkspace() {
  const [levels, setLevels] = useState<string[]>(['A1', 'A2', 'B1', 'B2', 'C1']);
  const [topics, setTopics] = useState<string[]>([]);
  const [lessons, setLessons] = useState<ShadowingLessonSummary[]>([]);
  const [passThreshold, setPassThreshold] = useState<number>(80);
  const [scoringMode, setScoringMode] = useState<ShadowingScoringMode>('standard');

  // Toggleable audio capture & VAD flags (each independently configurable)
  const [echoCancellation, setEchoCancellation] = useState<boolean>(true);
  const [noiseSuppression, setNoiseSuppression] = useState<boolean>(true);
  const [autoGainControl, setAutoGainControl] = useState<boolean>(true);
  const [vadMode, setVadMode] = useState<ShadowingVadKind>(VAD_CONFIG.kind);
  const [vadPhase, setVadPhase] = useState<VadPhase | null>(null);
  const [vadNotice, setVadNotice] = useState<string>('');
  const [pushToTalk, setPushToTalk] = useState<boolean>(false);
  const [showAudioSettings, setShowAudioSettings] = useState<boolean>(false);
  const [appliedTrack, setAppliedTrack] = useState<AppliedTrackSettings | null>(null);
  const [audioWarning, setAudioWarning] = useState<AudioEnvironmentWarning>('none');
  const [waveformBars, setWaveformBars] = useState<number[]>(() =>
    Array.from({ length: 16 }, () => 6),
  );

  const [levelFilter, setLevelFilter] = useState<string>('all');
  const [topicFilter, setTopicFilter] = useState<string>('all');
  const [selectedLessonId, setSelectedLessonId] = useState<string>('');
  const [lessonDetail, setLessonDetail] = useState<ShadowingLessonDetail | null>(null);
  const [sentenceIndex, setSentenceIndex] = useState<number>(0);

  const [practiceMode, setPracticeMode] = useState<ShadowingPracticeMode>('repeat');
  const [speed, setSpeed] = useState<number>(1);
  const [loopTarget, setLoopTarget] = useState<number>(1);
  const [loopDone, setLoopDone] = useState<number>(0);
  const [showEnglish, setShowEnglish] = useState<boolean>(true);
  const [showTranslation, setShowTranslation] = useState<boolean>(true);
  const [autoRecordAfterListen, setAutoRecordAfterListen] = useState<boolean>(false);
  const [showLessonBrowser, setShowLessonBrowser] = useState<boolean>(false);
  const [showSummaryModal, setShowSummaryModal] = useState<boolean>(false);
  const [showHistory, setShowHistory] = useState<boolean>(false);
  const [showYoutube, setShowYoutube] = useState<boolean>(false);

  const [playerState, setPlayerState] = useState<'idle' | 'loading' | 'playing' | 'paused'>('idle');
  const [recordState, setRecordState] = useState<'idle' | 'permission' | 'recording' | 'scoring'>(
    'idle',
  );
  const [micLevel, setMicLevel] = useState<number>(0);
  const [recordingUrl, setRecordingUrl] = useState<string>('');
  const [result, setResult] = useState<ShadowingAttemptResult | null>(null);
  const [progress, setProgress] = useState<ShadowingProgressData | null>(null);

  const [loadingCatalog, setLoadingCatalog] = useState<boolean>(true);
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [retryTick, setRetryTick] = useState<number>(0);

  const mic = useCapture();
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);
  const replayAudioRef = useRef<HTMLAudioElement | null>(null);
  const currentBlobUrlRef = useRef<string>('');
  const ttsCacheRef = useRef<Map<string, string>>(new Map());
  const activeJobRef = useRef<AbortController | null>(null);
  const recordStartTimeRef = useRef<number>(0);
  const resumedLessonsRef = useRef<Set<string>>(new Set());
  const loopCounterRef = useRef<number>(0);

  const filteredLessons = useMemo(() => {
    return lessons.filter(
      (item) =>
        (levelFilter === 'all' || item.level === levelFilter) &&
        (topicFilter === 'all' || item.topic_vi === topicFilter),
    );
  }, [lessons, levelFilter, topicFilter]);

  const progressByLesson = useMemo(() => {
    const map = new Map<string, LessonProgressItem>();
    for (const row of progress?.lessons ?? []) {
      map.set(row.lesson_id, row);
    }
    return map;
  }, [progress]);

  const effectiveLessonId = useMemo(() => {
    if (filteredLessons.some((l) => l.id === selectedLessonId)) {
      return selectedLessonId;
    }
    return filteredLessons[0]?.id ?? '';
  }, [filteredLessons, selectedLessonId]);

  const currentLessonProgress = effectiveLessonId
    ? progressByLesson.get(effectiveLessonId)
    : undefined;
  const sentences = useMemo(() => lessonDetail?.sentences ?? [], [lessonDetail]);
  const safeSentenceIndex =
    sentences.length > 0 ? Math.min(sentenceIndex, sentences.length - 1) : 0;
  const currentSentence = sentences[safeSentenceIndex];

  const clearRecordedAudio = useCallback(() => {
    replayAudioRef.current?.pause();
    if (currentBlobUrlRef.current) {
      URL.revokeObjectURL(currentBlobUrlRef.current);
      currentBlobUrlRef.current = '';
    }
    setRecordingUrl('');
  }, []);

  const stopPlayback = useCallback(() => {
    if (audioPlayerRef.current) {
      audioPlayerRef.current.onended = null;
      audioPlayerRef.current.onerror = null;
      audioPlayerRef.current.pause();
      audioPlayerRef.current = null;
    }
    loopCounterRef.current = 0;
    setLoopDone(0);
    setPlayerState('idle');
  }, []);

  const stopAllActiveWork = useCallback(
    (keepRecordingBlob = false) => {
      activeJobRef.current?.abort();
      activeJobRef.current = null;
      mic.cancel();
      stopPlayback();
      if (!keepRecordingBlob) clearRecordedAudio();
      setRecordState('idle');
      setMicLevel(0);
      setVadPhase(null);
    },
    [clearRecordedAudio, mic, stopPlayback],
  );

  const cleanupRef = useRef(stopAllActiveWork);
  useEffect(() => {
    cleanupRef.current = stopAllActiveWork;
  }, [stopAllActiveWork]);

  const progressByLessonRef = useRef(progressByLesson);
  useEffect(() => {
    progressByLessonRef.current = progressByLesson;
  }, [progressByLesson]);

  const selectLesson = useCallback(
    (nextId: string) => {
      stopAllActiveWork(false);
      setResult(null);
      setErrorMessage('');
      setSelectedLessonId(nextId);
    },
    [stopAllActiveWork],
  );

  useEffect(() => {
    const cache = ttsCacheRef.current;
    const onVisibility = () => {
      if (document.hidden) cleanupRef.current(false);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      cleanupRef.current(false);
      cache.forEach((u) => URL.revokeObjectURL(u));
      cache.clear();
    };
  }, []);

  // Load initial catalog & saved P1 progress.
  useEffect(() => {
    const abort = new AbortController();
    Promise.all([
      fetchShadowingLessons(abort.signal),
      fetchShadowingProgress(abort.signal).catch(() => null),
    ])
      .then(([catalogRes, progressRes]) => {
        if (abort.signal.aborted) return;
        setLevels(catalogRes.levels);
        setTopics(catalogRes.topics);
        setLessons(catalogRes.lessons);
        setPassThreshold(catalogRes.pass_threshold);
        if (progressRes) setProgress(progressRes);

        if (catalogRes.lessons.length > 0) {
          const mostRecentLessonId = progressRes?.lessons[0]?.lesson_id;
          const exists = catalogRes.lessons.some((l) => l.id === mostRecentLessonId);
          setSelectedLessonId((prev) =>
            prev && catalogRes.lessons.some((l) => l.id === prev)
              ? prev
              : exists && mostRecentLessonId
                ? mostRecentLessonId
                : catalogRes.lessons[0].id,
          );
        }
      })
      .catch((err) => {
        if (!abort.signal.aborted) {
          setErrorMessage(
            err instanceof Error ? err.message : 'Không tải được danh sách bài học Shadowing.',
          );
        }
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoadingCatalog(false);
      });
    return () => abort.abort();
  }, [retryTick]);

  // Load full timed sentences when effectiveLessonId changes & resume unfinished sentence.
  useEffect(() => {
    if (!effectiveLessonId) return;
    const abort = new AbortController();
    fetchShadowingLessonDetail(effectiveLessonId, abort.signal)
      .then((detail) => {
        if (abort.signal.aborted) return;
        setLessonDetail(detail);
        const saved = progressByLessonRef.current.get(detail.id);
        if (saved && !resumedLessonsRef.current.has(detail.id)) {
          resumedLessonsRef.current.add(detail.id);
          const resumeIdx = Math.min(
            Math.max(0, saved.last_sentence_index),
            Math.max(0, detail.sentences.length - 1),
          );
          setSentenceIndex(resumeIdx);
        } else if (!resumedLessonsRef.current.has(detail.id)) {
          resumedLessonsRef.current.add(detail.id);
          setSentenceIndex(0);
        }
      })
      .catch((err) => {
        if (!abort.signal.aborted) {
          setErrorMessage(
            err instanceof Error ? err.message : 'Không tải được nội dung chi tiết bài đọc.',
          );
        }
      });
    return () => {
      abort.abort();
      cleanupRef.current(false);
    };
  }, [effectiveLessonId]);

  const refreshProgress = useCallback(() => {
    const abort = new AbortController();
    void fetchShadowingProgress(abort.signal)
      .then((p) => {
        if (!abort.signal.aborted) setProgress(p);
      })
      .catch(() => undefined);
  }, []);

  const getOrSynthesizeClip = useCallback(
    async (text: string, playbackRate: number, signal: AbortSignal): Promise<string> => {
      const prefRate = Number(document.documentElement.dataset.speechRate ?? 1);
      const effectiveSpeed = Math.max(0.5, Math.min(2, playbackRate * prefRate));
      const payload = JSON.stringify({
        text: text.trim(),
        language: 'en',
        speed: effectiveSpeed,
        speaker_id: document.documentElement.dataset.speechVoice || 'Female-MaiTeacher',
      });
      const cached = ttsCacheRef.current.get(payload);
      if (cached) return cached;
      const response = await apiFetch('/api/speech/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        signal,
      });
      if (!response.ok) {
        throw new Error('Không phát được âm thanh mẫu lúc này. Bạn hãy bấm Thử lại nhé.');
      }
      const blob = await response.blob();
      const clipUrl = URL.createObjectURL(blob);
      ttsCacheRef.current.set(payload, clipUrl);
      return clipUrl;
    },
    [],
  );

  const startRecording = useCallback(
    (keepReferenceAudio = false) => {
      if (!currentSentence || !lessonDetail || document.hidden) return;
      if (!keepReferenceAudio) {
        stopPlayback();
      }
      activeJobRef.current?.abort();
      clearRecordedAudio();
      setResult(null);
      setErrorMessage('');

      const job = new AbortController();
      activeJobRef.current = job;
      setRecordState('permission');
      setMicLevel(0);
      setAudioWarning('none');
      setVadPhase(null);
      setVadNotice('');
      setWaveformBars(Array.from({ length: 16 }, () => 6));

      const targetLessonId = lessonDetail.id;
      const targetSentence = currentSentence;
      const targetMode = practiceMode;
      const targetScoringMode = scoringMode;
      const targetThreshold = passThreshold;

      mic.start(
        12,
        () => {
          recordStartTimeRef.current = performance.now();
          setRecordState('recording');
        },
        (blob, emptyReason, meta) => {
          if (job.signal.aborted) return;
          setVadPhase(null);
          if (!blob) {
            setRecordState('idle');
            setMicLevel(0);
            setErrorMessage(describeEmptyCapture(emptyReason));
            return;
          }
          const durationMs = Math.max(
            200,
            Math.round(performance.now() - recordStartTimeRef.current),
          );
          const objUrl = URL.createObjectURL(blob);
          currentBlobUrlRef.current = objUrl;
          setRecordingUrl(objUrl);
          setRecordState('scoring');
          setMicLevel(0);

          void submitShadowingAttempt(
            {
              lessonId: targetLessonId,
              sentenceId: targetSentence.id,
              mode: targetMode,
              audio: blob,
              durationMs,
              scoringMode: targetScoringMode,
              passThreshold: targetThreshold,
              clientVoicedMs: meta?.voicedMs,
            },
            job.signal,
          )
            .then((res) => {
              if (job.signal.aborted) return;
              setResult(res);
              refreshProgress();
            })
            .catch((err) => {
              if (!job.signal.aborted) {
                setErrorMessage(
                  err instanceof Error
                    ? err.message
                    : 'Lỗi hệ thống khi chấm điểm. Lượt này không tính 0 điểm, hãy bấm Thử lại.',
                );
              }
            })
            .finally(() => {
              if (!job.signal.aborted) setRecordState('idle');
            });
        },
        (reason) => {
          if (!job.signal.aborted) {
            setRecordState('idle');
            setMicLevel(0);
            setVadPhase(null);
            setErrorMessage(describeMicError(reason));
          }
        },
        (pct) => {
          setMicLevel(pct);
        },
        {
          echoCancellation,
          noiseSuppression,
          autoGainControl,
          vadMode,
          vadParams: VAD_CONFIG.params,
          pushToTalk,
          precheckNoise: true,
          onVadPhase: (phase) => setVadPhase(phase),
          onVadFallback: (from, to) =>
            setVadNotice(
              `Chưa tải được bộ nhận giọng ${VAD_KIND_LABEL[from]}, đang dùng chế độ ${VAD_KIND_LABEL[to]}. Bạn vẫn luyện bình thường.`,
            ),
          onTrackSettings: (applied) => setAppliedTrack(applied),
          onWarning: (w) => setAudioWarning(w),
          onWaveform: (bars) => setWaveformBars(bars),
        },
      );
    },
    [
      autoGainControl,
      clearRecordedAudio,
      currentSentence,
      echoCancellation,
      lessonDetail,
      mic,
      noiseSuppression,
      passThreshold,
      practiceMode,
      pushToTalk,
      refreshProgress,
      scoringMode,
      stopPlayback,
      vadMode,
    ],
  );

  const playCurrentSentence = useCallback(
    async (options?: {
      forceReplay?: boolean;
      simultaneousRecord?: boolean;
      chainUserAudio?: boolean;
      customText?: string;
      customRate?: number;
    }) => {
      if (!currentSentence) return;
      const textToPlay = options?.customText ?? currentSentence.text;
      const rateToUse = options?.customRate ?? speed;

      // Handle Pause / Resume when clicking play/pause without forceReplay.
      if (
        !options?.forceReplay &&
        !options?.simultaneousRecord &&
        !options?.chainUserAudio &&
        !options?.customText
      ) {
        if (playerState === 'playing' && audioPlayerRef.current) {
          audioPlayerRef.current.pause();
          setPlayerState('paused');
          return;
        }
        if (playerState === 'paused' && audioPlayerRef.current) {
          setPlayerState('playing');
          await audioPlayerRef.current.play().catch(() => setPlayerState('idle'));
          return;
        }
      }

      if (!options?.simultaneousRecord) {
        mic.cancel();
        setRecordState('idle');
        setMicLevel(0);
      }
      stopPlayback();
      setErrorMessage('');

      const playAbort = new AbortController();
      if (!options?.simultaneousRecord) {
        activeJobRef.current?.abort();
        activeJobRef.current = playAbort;
      }

      setPlayerState('loading');
      try {
        const clipUrl = await getOrSynthesizeClip(textToPlay, rateToUse, playAbort.signal);
        if (playAbort.signal.aborted) return;

        const audio = new Audio(clipUrl);
        audioPlayerRef.current = audio;
        loopCounterRef.current = 1;
        setLoopDone(1);
        setPlayerState('playing');

        if (options?.simultaneousRecord) {
          startRecording(true);
        }

        audio.onended = () => {
          if (playAbort.signal.aborted) return;
          if (options?.chainUserAudio && replayAudioRef.current) {
            setPlayerState('idle');
            replayAudioRef.current.currentTime = 0;
            void replayAudioRef.current.play().catch(() => undefined);
            return;
          }
          const shouldLoopAgain =
            !options?.simultaneousRecord &&
            !options?.customText &&
            (loopTarget === 0 || loopCounterRef.current < loopTarget);
          if (shouldLoopAgain) {
            loopCounterRef.current += 1;
            setLoopDone(loopCounterRef.current);
            audio.currentTime = 0;
            void audio.play().catch(() => setPlayerState('idle'));
            return;
          }
          setPlayerState('idle');
          if (
            !options?.simultaneousRecord &&
            !options?.customText &&
            practiceMode === 'repeat' &&
            autoRecordAfterListen
          ) {
            startRecording(false);
          }
        };
        audio.onerror = () => {
          if (!playAbort.signal.aborted) {
            setPlayerState('idle');
            setErrorMessage('Không phát được âm thanh câu mẫu. Bạn hãy bấm Thử lại nhé.');
          }
        };
        await audio.play();
      } catch (err) {
        if (!playAbort.signal.aborted) {
          setPlayerState('idle');
          setErrorMessage(
            err instanceof Error
              ? err.message
              : 'Không phát được âm thanh mẫu. Hãy kiểm tra mạng và thử lại.',
          );
        }
      }
    },
    [
      autoRecordAfterListen,
      currentSentence,
      getOrSynthesizeClip,
      loopTarget,
      mic,
      playerState,
      practiceMode,
      speed,
      startRecording,
      stopPlayback,
    ],
  );

  const jumpToSentence = useCallback(
    (idx: number) => {
      if (!sentences.length) return;
      const clamped = Math.max(0, Math.min(idx, sentences.length - 1));
      stopAllActiveWork(false);
      setResult(null);
      setErrorMessage('');
      setSentenceIndex(clamped);
    },
    [sentences.length, stopAllActiveWork],
  );

  // Keyboard shortcuts: Space (play/pause), R (replay), M (record/stop), ArrowLeft/ArrowRight (prev/next).
  const keydownHandlerRef = useRef<(event: KeyboardEvent) => void>(() => undefined);
  useLayoutEffect(() => {
    keydownHandlerRef.current = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName ?? '';
      if (
        tag === 'INPUT' ||
        tag === 'SELECT' ||
        tag === 'TEXTAREA' ||
        tag === 'AUDIO' ||
        target?.isContentEditable
      ) {
        return;
      }
      if (event.code === 'Space' && tag !== 'BUTTON') {
        event.preventDefault();
        void playCurrentSentence();
      } else if (event.key === 'r' || event.key === 'R') {
        event.preventDefault();
        void playCurrentSentence({ forceReplay: true });
      } else if (event.key === 'm' || event.key === 'M') {
        event.preventDefault();
        if (recordState === 'recording') {
          mic.finish();
        } else if (recordState === 'idle') {
          if (practiceMode === 'simultaneous') {
            void playCurrentSentence({ forceReplay: true, simultaneousRecord: true });
          } else {
            startRecording(false);
          }
        }
      } else if (event.key === 'ArrowLeft') {
        if (safeSentenceIndex > 0 && recordState === 'idle') {
          event.preventDefault();
          jumpToSentence(safeSentenceIndex - 1);
        }
      } else if (event.key === 'ArrowRight') {
        if (safeSentenceIndex < sentences.length - 1 && recordState === 'idle') {
          event.preventDefault();
          jumpToSentence(safeSentenceIndex + 1);
        }
      }
    };
  });

  useLayoutEffect(() => {
    const listener = (event: KeyboardEvent) => keydownHandlerRef.current(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const unpassedSentenceIndices = useMemo(() => {
    const bestMap = currentLessonProgress?.best_scores ?? {};
    return sentences
      .map((s, idx) => ({ idx, best: bestMap[s.id] }))
      .filter((item) => item.best === undefined || item.best < passThreshold)
      .map((item) => item.idx);
  }, [currentLessonProgress?.best_scores, passThreshold, sentences]);

  const busyScoring = recordState === 'scoring' || recordState === 'permission';

  return (
    <section className="shadowing" aria-label="Phòng luyện Shadowing">
      <header className="shadow-header">
        <div className="shadow-title-group">
          <span className="shadow-eyebrow">SHADOWING · LUYỆN NGHE &amp; NHẠI GIỌNG</span>
          <h2>Luyện Shadowing theo bài đọc (A1–C1)</h2>
        </div>
        <div className="shadow-badges">
          {progress && (
            <>
              <span className="shadow-badge is-progress" title="Chuỗi ngày luyện liên tiếp">
                Chuỗi luyện: {progress.streak_days} ngày
              </span>
              <span className="shadow-badge" title="Tổng thời lượng bạn đã nói">
                Thời gian nói: {formatDurationVi(progress.total_speaking_seconds)}
              </span>
              <span className="shadow-badge">Đã luyện: {progress.total_attempts} lượt</span>
            </>
          )}
        </div>
      </header>

      {/* Filters: CEFR Level (A1-C1), Topic & Lesson */}
      <div className="shadow-controls has-three">
        <label className="shadow-field">
          <span>Trình độ CEFR</span>
          <select
            value={levelFilter}
            disabled={recordState !== 'idle'}
            onChange={(e) => {
              stopAllActiveWork(false);
              setResult(null);
              setLevelFilter(e.target.value);
            }}
          >
            <option value="all">Tất cả trình độ (A1–C1)</option>
            {levels.map((lvl) => (
              <option key={lvl} value={lvl}>
                {LEVEL_LABELS[lvl] ?? lvl}
              </option>
            ))}
          </select>
        </label>

        <label className="shadow-field">
          <span>Chủ đề</span>
          <select
            value={topicFilter}
            disabled={recordState !== 'idle'}
            onChange={(e) => {
              stopAllActiveWork(false);
              setResult(null);
              setTopicFilter(e.target.value);
            }}
          >
            <option value="all">Tất cả chủ đề ({topics.length})</option>
            {topics.map((topic) => (
              <option key={topic} value={topic}>
                {topic}
              </option>
            ))}
          </select>
        </label>

        <label className="shadow-field">
          <span>Bài học ({filteredLessons.length} bài)</span>
          <select
            value={effectiveLessonId}
            disabled={recordState !== 'idle' || !filteredLessons.length}
            onChange={(e) => selectLesson(e.target.value)}
          >
            {filteredLessons.map((item) => {
              const p = progressByLesson.get(item.id);
              const pct = p ? ` · ${p.completion_percent}%` : '';
              return (
                <option key={item.id} value={item.id}>
                  [{item.level} · Bài {String(item.order).padStart(2, '0')}] {item.title_vi}
                  {pct}
                </option>
              );
            })}
          </select>
        </label>
      </div>

      <div className="shadow-curriculum-bar">
        <div className="shadow-action-row">
          <button
            type="button"
            className="shadow-btn is-secondary shadow-btn-compact"
            aria-expanded={showLessonBrowser}
            onClick={() => setShowLessonBrowser((v) => !v)}
          >
            {showLessonBrowser ? 'Ẩn danh sách bài' : `Duyệt ${filteredLessons.length} bài học`}
          </button>
          <button
            type="button"
            className="shadow-btn is-secondary shadow-btn-compact"
            aria-expanded={showSummaryModal}
            onClick={() => setShowSummaryModal((v) => !v)}
          >
            {showSummaryModal ? 'Ẩn tổng kết bài' : 'Tổng kết bài học'}
          </button>
          {progress && progress.recent_attempts.length > 0 && (
            <button
              type="button"
              className="shadow-btn is-ghost shadow-btn-compact"
              aria-expanded={showHistory}
              onClick={() => setShowHistory((v) => !v)}
            >
              {showHistory ? 'Ẩn lịch sử' : `Lịch sử (${progress.recent_attempts.length})`}
            </button>
          )}
        </div>

        <div className="shadow-study-toggles">
          <label className="shadow-toggle">
            <input
              type="checkbox"
              checked={showEnglish}
              onChange={(e) => setShowEnglish(e.target.checked)}
            />{' '}
            Phụ đề tiếng Anh
          </label>
          <label className="shadow-toggle">
            <input
              type="checkbox"
              checked={showTranslation}
              onChange={(e) => setShowTranslation(e.target.checked)}
            />{' '}
            Bản dịch tiếng Việt
          </label>
        </div>
      </div>

      {showLessonBrowser && (
        <div className="shadow-lesson-grid" role="list" aria-label="Danh sách bài học Shadowing">
          {filteredLessons.map((item) => {
            const p = progressByLesson.get(item.id);
            const active = item.id === effectiveLessonId;
            return (
              <button
                type="button"
                role="listitem"
                key={item.id}
                className={`shadow-lesson-card ${active ? 'is-active' : ''} ${p && p.completion_percent >= 100 ? 'is-completed' : ''}`}
                onClick={() => {
                  selectLesson(item.id);
                  setShowLessonBrowser(false);
                }}
              >
                <div className="shadow-lesson-card-top">
                  <span className="shadow-lesson-tag">
                    {item.level} · Bài {String(item.order).padStart(2, '0')}
                  </span>
                  <span className="shadow-lesson-status">
                    {p ? `${p.completion_percent}%` : 'Mới'}
                  </span>
                </div>
                <strong>{item.title_vi}</strong>
                <span className="shadow-lesson-en" lang="en">
                  {item.title}
                </span>
                <small>
                  {item.topic_vi} · {item.sentence_count} câu
                  {p ? ` · TB ${p.average_accuracy}% · Câu ${p.last_sentence_index + 1}` : ''}
                </small>
              </button>
            );
          })}
        </div>
      )}

      {loadingCatalog && !lessonDetail && (
        <p role="status" className="shadow-loading">
          Đang tải bài học Shadowing…
        </p>
      )}

      {errorMessage && (
        <div role="alert" className="shadow-error-banner">
          <span>{errorMessage}</span>
          <button
            type="button"
            className="shadow-btn is-secondary shadow-btn-compact"
            onClick={() => {
              setErrorMessage('');
              if (!lessons.length || !lessonDetail) {
                setLoadingCatalog(true);
                setRetryTick((n) => n + 1);
              } else {
                startRecording(false);
              }
            }}
          >
            Thử lại
          </button>
        </div>
      )}

      {lessonDetail && currentSentence && (
        <>
          {/* Lesson Passage Card & Timeline Sentences */}
          <article className="shadow-passage-card">
            <div className="shadow-passage-head">
              <div className="shadow-passage-meta">
                <div className="shadow-action-row">
                  <span className="shadow-lesson-tag">
                    {lessonDetail.level} · Bài {String(lessonDetail.order).padStart(2, '0')} ·{' '}
                    {lessonDetail.topic_vi}
                  </span>
                  {currentLessonProgress && (
                    <span className="shadow-badge is-progress">
                      Hoàn thành {currentLessonProgress.completion_percent}% (
                      {currentLessonProgress.completed_sentences}/{sentences.length} câu đạt &ge;
                      {passThreshold}%)
                    </span>
                  )}
                </div>
                <h3>
                  {lessonDetail.title_vi}{' '}
                  <span className="shadow-passage-title-en" lang="en">
                    ({lessonDetail.title})
                  </span>
                </h3>
                <p className="shadow-focus-note">
                  <strong>Gợi ý luyện:</strong> {lessonDetail.focus_vi}
                </p>
              </div>

              {lessonDetail.youtube_id && (
                <button
                  type="button"
                  aria-expanded={showYoutube}
                  className={`shadow-btn shadow-btn-compact ${showYoutube ? 'is-primary' : 'is-secondary'}`}
                  onClick={() => setShowYoutube((v) => !v)}
                >
                  {showYoutube ? 'Ẩn Video tham khảo' : 'Video YouTube tham khảo'}
                </button>
              )}
            </div>

            {showYoutube && lessonDetail.youtube_id && (
              <div className="shadow-youtube-panel">
                <div className="shadow-youtube-frame-wrap">
                  <iframe
                    title={lessonDetail.youtube_title || lessonDetail.title}
                    src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(lessonDetail.youtube_id)}?start=${lessonDetail.youtube_start ?? 0}&rel=0`}
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                    referrerPolicy="strict-origin-when-cross-origin"
                    allowFullScreen
                  />
                </div>
                <div className="shadow-youtube-caption">
                  <span>
                    Nguồn: <strong>{lessonDetail.youtube_channel}</strong> —{' '}
                    {lessonDetail.youtube_title}
                  </span>
                  <a
                    href={`https://www.youtube.com/watch?v=${encodeURIComponent(lessonDetail.youtube_id)}&t=${lessonDetail.youtube_start ?? 0}s`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Mở trên YouTube ↗
                  </a>
                </div>
              </div>
            )}

            <div className="shadow-script-lines" role="group" aria-label="Các câu trong bài học">
              {sentences.map((sent, idx) => {
                const isCurrent = idx === safeSentenceIndex;
                const isPlayingThis = isCurrent && playerState === 'playing';
                const best = currentLessonProgress?.best_scores[sent.id];
                return (
                  <div
                    key={sent.id}
                    className={`shadow-script-line ${isCurrent ? 'is-active' : ''} ${isPlayingThis ? 'is-playing' : ''}`}
                  >
                    <button
                      type="button"
                      disabled={recordState !== 'idle'}
                      aria-current={isCurrent ? 'true' : undefined}
                      className="shadow-script-select"
                      onClick={() => jumpToSentence(idx)}
                    >
                      <span className="shadow-script-num">
                        {isPlayingThis ? '▶ ' : ''}Câu {idx + 1}
                      </span>
                      <span
                        className={`shadow-script-en ${!showEnglish ? 'is-masked' : ''}`}
                        lang="en"
                      >
                        {showEnglish ? sent.text : '••• Đang ẩn phụ đề tiếng Anh •••'}
                      </span>
                      {typeof best === 'number' && (
                        <strong
                          className={`shadow-script-score ${best >= passThreshold ? 'is-correct' : 'is-mispronounced'}`}
                        >
                          Cao nhất: {best}%
                        </strong>
                      )}
                    </button>
                    {showTranslation && sent.translation_vi && (
                      <p className="shadow-script-vi">{sent.translation_vi}</p>
                    )}
                  </div>
                );
              })}
            </div>
          </article>

          {/* Main Player, Practice Mode & Recorder Stage */}
          <div className={`shadow-stage ${recordState === 'recording' ? 'is-recording' : ''}`}>
            <div className="shadow-stage-top">
              <div className="shadow-action-row">
                <small className="shadow-step-pill">
                  Câu {safeSentenceIndex + 1} / {sentences.length} (
                  {((currentSentence.end_ms - currentSentence.start_ms) / 1000).toFixed(1)}s)
                </small>
                <div className="shadow-mode-segmented" role="group" aria-label="Chế độ luyện">
                  <button
                    type="button"
                    disabled={recordState !== 'idle'}
                    aria-pressed={practiceMode === 'repeat'}
                    className={`shadow-pill-switch ${practiceMode === 'repeat' ? 'is-active' : ''}`}
                    onClick={() => setPracticeMode('repeat')}
                  >
                    1. Nghe rồi nhắc lại
                  </button>
                  <button
                    type="button"
                    disabled={recordState !== 'idle'}
                    aria-pressed={practiceMode === 'simultaneous'}
                    className={`shadow-pill-switch ${practiceMode === 'simultaneous' ? 'is-active' : ''}`}
                    onClick={() => setPracticeMode('simultaneous')}
                  >
                    2. Shadowing đồng thời
                  </button>
                </div>
              </div>

              {(playerState !== 'idle' || recordState !== 'idle') && (
                <span
                  className={`shadow-live-pill ${recordState === 'recording' ? 'is-recording' : ''}`}
                >
                  {recordState === 'permission'
                    ? 'Đang chuẩn bị micro & nhận giọng…'
                    : recordState === 'recording'
                      ? `● ${vadPhase ? VAD_PHASE_LABEL[vadPhase] : 'Đang chờ bạn nói…'}`
                      : recordState === 'scoring'
                        ? 'Đang nhận dạng & chấm độ khớp…'
                        : playerState === 'loading'
                          ? 'Đang tải giọng mẫu…'
                          : playerState === 'playing'
                            ? `Đang phát mẫu${loopTarget !== 1 ? ` (lượt ${loopDone}/${loopTarget === 0 ? '∞' : loopTarget})` : ''}…`
                            : 'Đã tạm dừng phát'}
                </span>
              )}
            </div>

            {practiceMode === 'simultaneous' && (
              <div className="shadow-headphone-banner" role="note">
                🎧 <strong>Nhắc nhở:</strong> Hãy đeo tai nghe khi dùng chế độ{' '}
                <em>Shadowing đồng thời</em> để micro không thu lẫn âm thanh gốc đang phát.
              </div>
            )}

            <h3 className={`shadow-target-phrase ${!showEnglish ? 'is-masked' : ''}`} lang="en">
              {showEnglish ? currentSentence.text : 'Nghe kỹ và nói nhại theo câu mẫu…'}
            </h3>
            {showTranslation && currentSentence.translation_vi && (
              <p className="shadow-translation">{currentSentence.translation_vi}</p>
            )}

            {/* Player Controls: Play/Pause, Replay, Prev/Next, Speed (0.5..1.25), Loop (1/3/5/inf) */}
            <div className="shadow-action-grid">
              <div className="shadow-action-box">
                <span className="shadow-step-heading">Trình phát câu mẫu</span>
                <div className="shadow-action-row">
                  <button
                    type="button"
                    className="shadow-btn is-secondary"
                    disabled={busyScoring}
                    onClick={() => void playCurrentSentence()}
                  >
                    {playerState === 'playing'
                      ? 'Tạm dừng'
                      : playerState === 'paused'
                        ? 'Tiếp tục phát'
                        : 'Phát mẫu'}
                  </button>
                  <button
                    type="button"
                    className="shadow-btn is-ghost"
                    disabled={busyScoring}
                    onClick={() => void playCurrentSentence({ forceReplay: true })}
                  >
                    Phát lại câu
                  </button>
                  <button
                    type="button"
                    className="shadow-btn is-ghost"
                    disabled={recordState !== 'idle' || safeSentenceIndex === 0}
                    onClick={() => jumpToSentence(safeSentenceIndex - 1)}
                  >
                    Câu trước
                  </button>
                  <button
                    type="button"
                    className="shadow-btn is-ghost"
                    disabled={recordState !== 'idle' || safeSentenceIndex >= sentences.length - 1}
                    onClick={() => jumpToSentence(safeSentenceIndex + 1)}
                  >
                    Câu sau
                  </button>
                </div>

                <div className="shadow-player-options">
                  <label className="shadow-inline-select">
                    <span>Tốc độ</span>
                    <select
                      aria-label="Tốc độ phát"
                      value={speed}
                      disabled={busyScoring}
                      onChange={(e) => setSpeed(Number(e.target.value))}
                    >
                      {SPEEDS.map((s) => (
                        <option key={s} value={s}>
                          {s}x
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="shadow-inline-select">
                    <span>Lặp câu</span>
                    <select
                      aria-label="Số lần lặp câu"
                      value={loopTarget}
                      disabled={busyScoring}
                      onChange={(e) => setLoopTarget(Number(e.target.value))}
                    >
                      {LOOPS.map((l) => (
                        <option key={l.value} value={l.value}>
                          {l.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>

              <div className="shadow-action-box">
                <span className="shadow-step-heading">
                  {practiceMode === 'simultaneous'
                    ? 'Ghi âm đồng thời cùng mẫu'
                    : 'Ghi âm & chấm độ khớp nội dung'}
                </span>
                <div className="shadow-action-row">
                  {pushToTalk && practiceMode === 'repeat' ? (
                    <>
                      <button
                        type="button"
                        className={`shadow-btn ${recordState === 'recording' ? 'is-danger' : 'is-primary'}`}
                        disabled={busyScoring}
                        onPointerDown={(e) => {
                          if (recordState !== 'idle') return;
                          e.currentTarget.setPointerCapture?.(e.pointerId);
                          startRecording(false);
                        }}
                        onPointerUp={() => {
                          if (recordState === 'recording') mic.finish();
                        }}
                        onPointerCancel={() => {
                          if (recordState === 'recording') mic.finish();
                        }}
                        onKeyDown={(e) => {
                          if (
                            (e.key === ' ' || e.key === 'Enter') &&
                            !e.repeat &&
                            recordState === 'idle'
                          ) {
                            e.preventDefault();
                            startRecording(false);
                          }
                        }}
                        onKeyUp={(e) => {
                          if ((e.key === ' ' || e.key === 'Enter') && recordState === 'recording') {
                            e.preventDefault();
                            mic.finish();
                          }
                        }}
                      >
                        {recordState === 'recording' ? 'Đang thu — thả ra để dừng' : 'Giữ để nói'}
                      </button>
                      {recordState === 'recording' && (
                        <button
                          type="button"
                          className="shadow-btn is-secondary"
                          onClick={mic.finish}
                        >
                          Dừng ghi và chấm điểm
                        </button>
                      )}
                    </>
                  ) : recordState !== 'recording' ? (
                    <button
                      type="button"
                      className="shadow-btn is-primary"
                      disabled={busyScoring}
                      onClick={() => {
                        if (practiceMode === 'simultaneous') {
                          void playCurrentSentence({
                            forceReplay: true,
                            simultaneousRecord: true,
                          });
                        } else {
                          startRecording(false);
                        }
                      }}
                    >
                      {practiceMode === 'simultaneous'
                        ? 'Phát & ghi âm đồng thời'
                        : 'Bắt đầu ghi âm'}
                    </button>
                  ) : (
                    <button type="button" className="shadow-btn is-danger" onClick={mic.finish}>
                      Dừng ghi và chấm điểm
                    </button>
                  )}
                  {(recordState !== 'idle' || playerState !== 'idle') && (
                    <button
                      type="button"
                      className="shadow-btn is-ghost"
                      onClick={() => stopAllActiveWork(true)}
                    >
                      Hủy
                    </button>
                  )}
                </div>

                {recordState === 'recording' && (
                  <div className="shadow-recording-telemetry">
                    <div
                      className={`shadow-vad-phase is-${vadPhase ?? 'waiting'}`}
                      data-vad-phase={vadPhase ?? 'waiting'}
                    >
                      <span className="shadow-vad-dot" aria-hidden="true" />
                      <span>{vadPhase ? VAD_PHASE_LABEL[vadPhase] : VAD_PHASE_LABEL.waiting}</span>
                    </div>
                    <div className="shadow-waveform" role="img" aria-label="Sóng âm khi ghi">
                      {waveformBars.map((bar, idx) => (
                        <span
                          key={idx}
                          className="shadow-waveform-bar"
                          style={{ height: `${Math.max(10, bar)}%` }}
                        />
                      ))}
                    </div>
                    <div className="shadow-vu-wrap">
                      <span>Mức âm lượng micro:</span>
                      <div
                        className="shadow-vu-bar"
                        role="progressbar"
                        aria-label="Mức âm lượng micro"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={micLevel}
                      >
                        <div className="shadow-vu-fill" style={{ width: `${micLevel}%` }} />
                      </div>
                      <strong>{micLevel}%</strong>
                    </div>
                  </div>
                )}

                {audioWarning !== 'none' && (
                  <div className="shadow-env-warning" role="status">
                    ⚠️ {describeAudioWarning(audioWarning)}
                  </div>
                )}

                {vadNotice && (
                  <div className="shadow-vad-notice" role="note">
                    ℹ️ {vadNotice}
                  </div>
                )}

                <div className="shadow-scoring-controls">
                  <label className="shadow-inline-select">
                    <span>Mức chấm</span>
                    <select
                      aria-label="Mức chấm điểm"
                      value={scoringMode}
                      disabled={recordState !== 'idle'}
                      onChange={(e) => {
                        const nextMode = e.target.value as ShadowingScoringMode;
                        setScoringMode(nextMode);
                        if (nextMode === 'easy') setPassThreshold(75);
                        else if (nextMode === 'strict') setPassThreshold(90);
                        else setPassThreshold(80);
                      }}
                    >
                      <option value="standard">Tiêu chuẩn (80%)</option>
                      <option value="easy">Dễ (75% · bỏ từ đệm)</option>
                      <option value="strict">Nghiêm ngặt (90% · không từ thừa)</option>
                    </select>
                  </label>

                  <label className="shadow-inline-select">
                    <span>Ngưỡng đạt (%)</span>
                    <input
                      type="number"
                      aria-label="Ngưỡng đạt phần trăm"
                      className="shadow-threshold-input"
                      min={50}
                      max={100}
                      step={5}
                      value={passThreshold}
                      disabled={recordState !== 'idle'}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (!Number.isNaN(val)) {
                          setPassThreshold(Math.max(50, Math.min(100, val)));
                        }
                      }}
                    />
                  </label>

                  <button
                    type="button"
                    className="shadow-btn is-ghost shadow-btn-compact"
                    aria-expanded={showAudioSettings}
                    onClick={() => setShowAudioSettings((v) => !v)}
                  >
                    {showAudioSettings ? 'Ẩn lọc ồn micro' : 'Cài đặt lọc ồn micro'}
                  </button>
                </div>

                {showAudioSettings && (
                  <div className="shadow-mic-settings" aria-label="Tùy chọn thu âm và VAD">
                    <label className="shadow-toggle">
                      <input
                        type="checkbox"
                        checked={noiseSuppression}
                        disabled={recordState !== 'idle'}
                        onChange={(e) => setNoiseSuppression(e.target.checked)}
                      />{' '}
                      Lọc tạp âm trình duyệt (noiseSuppression)
                    </label>
                    <label className="shadow-toggle">
                      <input
                        type="checkbox"
                        checked={echoCancellation}
                        disabled={recordState !== 'idle'}
                        onChange={(e) => setEchoCancellation(e.target.checked)}
                      />{' '}
                      Khử tiếng vọng (echoCancellation)
                    </label>
                    <label className="shadow-toggle">
                      <input
                        type="checkbox"
                        checked={autoGainControl}
                        disabled={recordState !== 'idle'}
                        onChange={(e) => setAutoGainControl(e.target.checked)}
                      />{' '}
                      Tự cân bằng âm lượng (autoGainControl)
                    </label>
                    <label className="shadow-inline-select">
                      <span>Bộ nhận diện giọng nói (VAD)</span>
                      <select
                        aria-label="Bộ nhận diện giọng nói (VAD)"
                        value={vadMode}
                        disabled={recordState !== 'idle'}
                        onChange={(e) => {
                          setVadNotice('');
                          setVadMode(e.target.value as ShadowingVadKind);
                        }}
                      >
                        <option value="silero">Silero VAD (AI · mặc định)</option>
                        <option value="adaptive_spectral">
                          Phổ giọng nói thích nghi (adaptive_spectral)
                        </option>
                        <option value="energy">Năng lượng cơ bản (energy)</option>
                      </select>
                    </label>
                    <small className="shadow-track-applied">
                      Silero VAD tách giọng người khỏi tiếng quạt/xe cộ, nhưng không tách được tiếng
                      TV hoặc người nói chuyện khác — hãy đeo tai nghe có mic hoặc bật chế độ
                      giữ-để-nói khi nền có giọng người.
                    </small>
                    {appliedTrack && (
                      <small className="shadow-track-applied">
                        Thiết bị thực tế đang áp dụng:{' '}
                        <code>
                          NS={String(appliedTrack.noiseSuppression ?? 'n/a')} · EC=
                          {String(appliedTrack.echoCancellation ?? 'n/a')} · AGC=
                          {String(appliedTrack.autoGainControl ?? 'n/a')}
                          {appliedTrack.sampleRate ? ` · ${appliedTrack.sampleRate}Hz` : ''}
                        </code>
                      </small>
                    )}
                  </div>
                )}

                {practiceMode === 'repeat' && (
                  <>
                    <label className="shadow-toggle">
                      <input
                        type="checkbox"
                        checked={pushToTalk}
                        disabled={recordState !== 'idle'}
                        onChange={(e) => setPushToTalk(e.target.checked)}
                      />{' '}
                      Giữ để nói (dự phòng khi xung quanh quá ồn hoặc có tiếng TV)
                    </label>
                    <label className="shadow-toggle">
                      <input
                        type="checkbox"
                        checked={autoRecordAfterListen}
                        disabled={recordState !== 'idle'}
                        onChange={(e) => setAutoRecordAfterListen(e.target.checked)}
                      />{' '}
                      Tự ghi âm ngay khi phát hết câu
                    </label>
                  </>
                )}

                <small className="shadow-mic-headset-tip">
                  🎧 Gợi ý: Đeo tai nghe có mic đặt gần miệng giúp lọc tạp âm quạt, xe cộ và tiếng
                  TV tốt nhất.
                </small>
              </div>
            </div>

            {recordingUrl && (
              <div className="shadow-replay">
                <span>Bản ghi của bạn:</span>
                <audio
                  ref={replayAudioRef}
                  controls
                  src={recordingUrl}
                  aria-label="Nghe lại bản ghi"
                />
                <button
                  type="button"
                  className="shadow-btn is-secondary shadow-btn-compact"
                  disabled={recordState !== 'idle'}
                  onClick={() =>
                    void playCurrentSentence({
                      forceReplay: true,
                      chainUserAudio: true,
                    })
                  }
                >
                  So sánh Mẫu → Giọng bạn
                </button>
              </div>
            )}

            <small className="shadow-shortcut-hint">
              Phím tắt: <kbd>Space</kbd> Phát/Tạm dừng · <kbd>R</kbd> Nghe lại · <kbd>M</kbd>{' '}
              Ghi/Dừng · <kbd>←</kbd>/<kbd>→</kbd> Chuyển câu
            </small>
          </div>

          {/* Content-Match Scoring Result */}
          <div aria-live="polite" className="shadow-feedback-region">
            {result && (
              <article className="shadow-result-card">
                <div className="shadow-score-banner">
                  <div
                    className={`shadow-score-ring ${result.passed ? 'is-good' : 'is-mispronounced'}`}
                  >
                    <strong>{result.accuracy}%</strong>
                    <span>{result.passed ? 'ĐẠT' : `<${result.pass_threshold}%`}</span>
                  </div>
                  <div className="shadow-score-heading">
                    <h3>
                      {result.metric_label}: {result.accuracy}%{' '}
                      <span className="shadow-threshold-pill">
                        {result.passed
                          ? `Đạt (ngưỡng ${result.pass_threshold}%)`
                          : `Chưa đạt (ngưỡng ${result.pass_threshold}%)`}
                      </span>
                    </h3>
                    <p className="shadow-metrics-strip">
                      <span>Khớp đúng: {result.correct_count} từ</span> ·{' '}
                      <span>Thay/sai: {result.substituted_count} từ</span> ·{' '}
                      <span>Thiếu: {result.missing_count} từ</span> ·{' '}
                      <span>Từ thừa: {result.extra_count} từ</span> ·{' '}
                      <span>Tốc độ nói: {result.speed_ratio}x so với mẫu</span>
                    </p>
                    <p className="shadow-friend-feedback">{result.feedback_vi}</p>
                  </div>
                </div>

                <div className="shadow-spoken-panel">
                  <div className="shadow-heard-box">
                    <div className="shadow-heard-text">
                      <strong>Máy nghe được:</strong>{' '}
                      <span lang="en">
                        {result.transcript ? `“${result.transcript}”` : '(Chưa nghe rõ từ nào)'}
                      </span>
                    </div>
                    <div className="shadow-action-row">
                      {recordingUrl && (
                        <button
                          type="button"
                          className="shadow-btn is-ghost shadow-btn-compact"
                          disabled={recordState !== 'idle'}
                          onClick={() => {
                            if (replayAudioRef.current) {
                              replayAudioRef.current.currentTime = 0;
                              void replayAudioRef.current.play().catch(() => undefined);
                            }
                          }}
                        >
                          Nghe lại bản thu
                        </button>
                      )}
                      <button
                        type="button"
                        className="shadow-btn is-secondary shadow-btn-compact"
                        disabled={recordState !== 'idle'}
                        onClick={() => {
                          if (practiceMode === 'simultaneous') {
                            void playCurrentSentence({
                              forceReplay: true,
                              simultaneousRecord: true,
                            });
                          } else {
                            startRecording(false);
                          }
                        }}
                      >
                        Đọc lại
                      </button>
                    </div>
                  </div>

                  {result.audio_warning_vi && (
                    <div className="shadow-env-warning" role="status">
                      ⚠️ {result.audio_warning_vi}
                    </div>
                  )}

                  <div className="shadow-spoken-header">
                    <strong>Đối chiếu từng từ (màu sắc kèm ký hiệu)</strong>
                    <div className="shadow-legend" aria-label="Chú giải ký hiệu từ">
                      <span className="shadow-legend-item is-correct">✓ Khớp đúng</span>
                      <span className="shadow-legend-item is-mispronounced">
                        ✗ Sai từ / ⊘ Thiếu từ (màu đỏ)
                      </span>
                      <span className="shadow-legend-item is-extra">+ Từ thừa</span>
                    </div>
                  </div>

                  <div className="shadow-spoken-words" role="list" aria-label="Từ đã đối chiếu">
                    {result.words.map((item, idx) => {
                      const tone =
                        item.status === 'correct'
                          ? 'is-correct'
                          : item.status === 'extra'
                            ? 'is-extra'
                            : 'is-mispronounced';
                      const wordToHear = item.expected || item.spoken || '';
                      return (
                        <div
                          role="listitem"
                          key={idx}
                          data-word-status={item.status}
                          className={`shadow-word-token ${tone}`}
                        >
                          <span className="shadow-word-surface" lang="en">
                            <span aria-hidden="true">{wordSymbol(item.status)} </span>
                            {item.status === 'missing'
                              ? `[${item.expected}]`
                              : item.status === 'substituted'
                                ? `${item.spoken} → ${item.expected}`
                                : item.spoken}
                          </span>
                          <span className="shadow-word-badge">{wordStatusText(item.status)}</span>
                          {wordToHear && item.status !== 'extra' && (
                            <button
                              type="button"
                              className="shadow-word-listen"
                              disabled={recordState !== 'idle'}
                              aria-label={`Nghe mẫu từ ${wordToHear}`}
                              onClick={() =>
                                void playCurrentSentence({
                                  customText: wordToHear,
                                  customRate: 0.75,
                                })
                              }
                            >
                              Nghe từ
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="shadow-result-actions">
                  <button
                    type="button"
                    className={`shadow-btn ${result.passed ? 'is-secondary' : 'is-danger'}`}
                    disabled={recordState !== 'idle'}
                    onClick={() => {
                      if (practiceMode === 'simultaneous') {
                        void playCurrentSentence({
                          forceReplay: true,
                          simultaneousRecord: true,
                        });
                      } else {
                        startRecording(false);
                      }
                    }}
                  >
                    {result.passed ? 'Ghi âm lại câu này' : 'Luyện lại câu này'}
                  </button>

                  {safeSentenceIndex < sentences.length - 1 ? (
                    <button
                      type="button"
                      className="shadow-btn is-primary"
                      disabled={recordState !== 'idle'}
                      onClick={() => jumpToSentence(safeSentenceIndex + 1)}
                    >
                      Sang câu tiếp theo
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="shadow-btn is-primary"
                      disabled={recordState !== 'idle'}
                      onClick={() => setShowSummaryModal(true)}
                    >
                      Xem tổng kết bài học
                    </button>
                  )}
                </div>
              </article>
            )}
          </div>

          {/* P1 Lesson Summary Card (shown when toggled or when all sentences attempted) */}
          {(showSummaryModal ||
            (currentLessonProgress &&
              Object.keys(currentLessonProgress.best_scores).length >= sentences.length)) && (
            <article className="shadow-summary-card" aria-label="Tổng kết bài học">
              <div className="shadow-summary-head">
                <div>
                  <span className="shadow-eyebrow">TỔNG KẾT BÀI HỌC</span>
                  <h3>
                    {lessonDetail.title_vi} · Độ khớp TB:{' '}
                    {currentLessonProgress?.average_accuracy ?? 0}%
                  </h3>
                  <p>
                    Hoàn thành đạt chuẩn (&ge;{passThreshold}%):{' '}
                    {currentLessonProgress?.completed_sentences ?? 0} / {sentences.length} câu (
                    {currentLessonProgress?.completion_percent ?? 0}%)
                  </p>
                </div>
                <div
                  className={`shadow-score-ring ${(currentLessonProgress?.average_accuracy ?? 0) >= passThreshold ? 'is-good' : 'is-mispronounced'}`}
                >
                  <strong>{currentLessonProgress?.average_accuracy ?? 0}%</strong>
                  <span>TB</span>
                </div>
              </div>

              {currentLessonProgress && currentLessonProgress.missed_words.length > 0 && (
                <div className="shadow-missed-words-box">
                  <strong>Các từ bạn hay đọc thiếu hoặc lệch trong bài này:</strong>
                  <div className="shadow-action-row">
                    {currentLessonProgress.missed_words.map((word) => (
                      <button
                        type="button"
                        key={word}
                        className="shadow-word-chip-missed"
                        onClick={() =>
                          void playCurrentSentence({ customText: word, customRate: 0.75 })
                        }
                      >
                        ✗ <span lang="en">{word}</span> · 🔊
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="shadow-action-row">
                {unpassedSentenceIndices.length > 0 && (
                  <button
                    type="button"
                    className="shadow-btn is-danger"
                    disabled={recordState !== 'idle'}
                    onClick={() => jumpToSentence(unpassedSentenceIndices[0])}
                  >
                    Luyện lại câu chưa đạt ({unpassedSentenceIndices.length} câu)
                  </button>
                )}
                {filteredLessons.length > 1 && (
                  <button
                    type="button"
                    className="shadow-btn is-primary"
                    disabled={recordState !== 'idle'}
                    onClick={() => {
                      const curIdx = filteredLessons.findIndex((l) => l.id === effectiveLessonId);
                      const next = filteredLessons[(curIdx + 1) % filteredLessons.length];
                      if (next) selectLesson(next.id);
                    }}
                  >
                    Bài học tiếp theo
                  </button>
                )}
              </div>
            </article>
          )}

          {/* P1 Recent Attempt History */}
          {showHistory && progress && progress.recent_attempts.length > 0 && (
            <article className="shadow-summary-card" aria-label="Lịch sử luyện gần đây">
              <h3>Lịch sử lượt luyện gần đây</h3>
              <ul className="shadow-history-list">
                {progress.recent_attempts.slice(0, 8).map((item) => (
                  <li key={item.attempt_id} className="shadow-history-item">
                    <div>
                      <strong>
                        {item.accuracy}% ({item.passed ? 'Đạt' : 'Chưa đạt'})
                      </strong>{' '}
                      · <span>{item.mode === 'simultaneous' ? 'Đồng thời' : 'Nhắc lại'}</span> ·{' '}
                      <span>Tốc độ {item.speed_ratio}x</span>
                    </div>
                    <small>{item.feedback_vi}</small>
                  </li>
                ))}
              </ul>
            </article>
          )}
        </>
      )}
    </section>
  );
}
