import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { api, hasSession } from '../api/database';
import { MateOrb, type MateOrbState } from './MateOrb';
import type { VoiceState } from '../voice/session';
import styles from './VoiceRoomStage.module.css';

const VIETNAMESE_DIACRITIC_RE = /[\u00C0-\u024F\u1E00-\u1EFF]/;

function extractPureEnglishMateText(caption?: string): string | null {
  if (!caption || !caption.startsWith('Mate: ')) return null;
  const text = caption.slice('Mate: '.length).trim();
  if (text.length < 3 || VIETNAMESE_DIACRITIC_RE.test(text)) return null;
  return text;
}

export interface VoiceRoomStageProps {
  voiceState: VoiceState;
  muted: boolean;
  level?: number;
  caption?: string;
  transcriptOpen: boolean;
  primaryAction?: ReactNode;
  onToggleTranscript: () => void;
}

type VisualMood = 'listening' | 'speaking' | 'thinking' | 'muted';

function resolveMood(voiceState: VoiceState, muted: boolean): VisualMood {
  if (muted) return 'muted';
  if (voiceState === 'processing' || voiceState === 'connecting' || voiceState === 'reconnecting') {
    return 'thinking';
  }
  if (voiceState === 'assistant_speaking') return 'speaking';
  return 'listening';
}

function resolveOrbState(mood: VisualMood): MateOrbState {
  if (mood === 'muted') return 'idle';
  return mood;
}

function resolveHeadline(voiceState: VoiceState, muted: boolean): string {
  if (muted) return 'Micro đang tắt';
  if (voiceState === 'connecting') return 'Đang kết nối với Mate…';
  if (voiceState === 'reconnecting') return 'Đang nối lại cuộc trò chuyện…';
  if (voiceState === 'processing') return 'Để mình nghĩ chút';
  if (voiceState === 'assistant_speaking') return 'Mate đang nói';
  if (voiceState === 'user_speaking') return 'Mình đang nghe…';
  return 'Đến lượt bạn nói…';
}

/**
 * Immersive minimal voice stage inspired by single-focus speaking rooms.
 * Decorative ambient glow & 4-bar waveform adapt smoothly to the active voice state.
 */
export function VoiceRoomStage({
  voiceState,
  muted,
  level,
  caption,
  primaryAction,
}: VoiceRoomStageProps) {
  const mood = resolveMood(voiceState, muted);
  const orbState = resolveOrbState(mood);
  const headline = resolveHeadline(voiceState, muted);
  const energy = Math.min(1, Math.max(0, level ?? 0));
  const englishText = extractPureEnglishMateText(caption);
  const [translationState, setTranslationState] = useState<{
    source: string;
    value: string;
    loading: boolean;
  } | null>(null);
  const cacheRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    if (!englishText || !hasSession()) return;
    const cached = cacheRef.current.get(englishText);
    if (cached) {
      setTranslationState({ source: englishText, value: cached, loading: false });
      return;
    }
    const abort = new AbortController();
    const timer = window.setTimeout(() => {
      setTranslationState({ source: englishText, value: '', loading: true });
      void api<{ translation: string }>('/translate', 'POST', { text: englishText }, abort.signal)
        .then((res) => {
          if (abort.signal.aborted) return;
          const clean = res.translation.trim();
          if (clean) {
            if (cacheRef.current.size > 40) cacheRef.current.clear();
            cacheRef.current.set(englishText, clean);
          }
          setTranslationState({ source: englishText, value: clean, loading: false });
        })
        .catch(() => {
          if (!abort.signal.aborted) {
            setTranslationState({ source: englishText, value: '', loading: false });
          }
        });
    }, 280);
    return () => {
      window.clearTimeout(timer);
      abort.abort();
    };
  }, [englishText]);

  const vietnameseText =
    englishText && translationState?.source === englishText ? translationState.value : '';
  const translating =
    Boolean(englishText) && translationState?.source === englishText && translationState.loading;

  return (
    <aside
      className={`tutor-live-teacher ${styles.stage}`}
      data-mood={mood}
      data-voice-state={voiceState}
      style={{ '--vr-energy': energy } as CSSProperties}
      aria-label="Phòng gọi thoại với Mate"
    >
      {/* Ambient starfield dots (decorative, motion-safe) */}
      <div className={styles.ambientParticles} aria-hidden="true">
        <span className={styles.particle} />
        <span className={styles.particle} />
        <span className={styles.particle} />
        <span className={styles.particle} />
        <span className={styles.particle} />
        <span className={styles.particle} />
        <span className={styles.particle} />
        <span className={styles.particle} />
      </div>

      <div className={styles.ambientHalo} aria-hidden="true" />

      <div className={styles.center}>
        <span className={styles.eyebrow}>NÓI CÙNG MATE</span>

        <div className={styles.orbWrap}>
          <MateOrb size="session" state={orbState} frozen={muted} level={level} />
          <span className={styles.mateName} aria-hidden="true">
            Mate
          </span>
        </div>

        {/* Minimal 4-bar audio waveform */}
        <div className={styles.waveform} data-mood={mood} aria-hidden="true">
          <span className={styles.waveBar} />
          <span className={styles.waveBar} />
          <span className={styles.waveBar} />
          <span className={styles.waveBar} />
        </div>
      </div>

      {/* Single focused turn-indicator panel */}
      <div className={`${styles.turnCard} ${englishText ? styles.turnCardWide : ''}`}>
        <div className={styles.turnCopy}>
          <h3 className={styles.turnTitle} aria-live="polite">
            {headline}
          </h3>
          {englishText ? (
            <div className={styles.bilingualGrid} aria-live="polite">
              <div className={styles.bilingualCol}>
                <span className={styles.bilingualLabel}>Tiếng Anh</span>
                <p className={`mate-current-caption ${styles.bilingualText}`}>{englishText}</p>
              </div>
              <div className={styles.bilingualDivider} aria-hidden="true" />
              <div className={styles.bilingualCol}>
                <span className={styles.bilingualLabel}>Tiếng Việt</span>
                <p className={`${styles.bilingualText} ${styles.bilingualVi}`}>
                  {vietnameseText || (translating ? 'Đang dịch…' : '—')}
                </p>
              </div>
            </div>
          ) : caption ? (
            <p className={`mate-current-caption ${styles.caption}`} aria-live="polite">
              {caption}
            </p>
          ) : (
            <p className={styles.hint}>
              {muted ? 'Bật micro khi bạn sẵn sàng.' : 'Cứ nói theo cách của bạn.'}
            </p>
          )}
        </div>

        {primaryAction && <div className={styles.primaryActionWrap}>{primaryAction}</div>}
      </div>
    </aside>
  );
}
