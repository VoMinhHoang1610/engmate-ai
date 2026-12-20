import { useId, type CSSProperties } from 'react';
import './mate-orb.css';

export type MateOrbState = 'idle' | 'listening' | 'thinking' | 'speaking';

/** Mate's live voice companion form. Decorative; the caller provides a visible status label. */
export function MateOrb({
  state = 'idle',
  size = 'hero',
  frozen = false,
  level,
  className = '',
}: {
  state?: MateOrbState;
  size?: 'hero' | 'session' | 'small';
  frozen?: boolean;
  /** Normalized RMS from the active transport; omit for a state-only preview. */
  level?: number;
  className?: string;
}) {
  const amplitude = Math.min(1, Math.max(0, level ?? 0));
  const uid = useId().replace(/:/g, '');
  const ringGrad = `${uid}-ring`;
  const shellGrad = `${uid}-shell`;
  const visorGrad = `${uid}-visor`;

  return (
    <div
      className={`em-orb em-orb--${size} ${className}`}
      data-state={state}
      data-frozen={frozen}
      data-metered={level !== undefined}
      aria-hidden="true"
      style={{ '--em-energy': amplitude } as CSSProperties}
    >
      <div className="em-orb-pulse em-orb-pulse--outer" />
      <div className="em-orb-pulse em-orb-pulse--inner" />
      <svg
        className="em-orb-svg"
        viewBox="0 0 240 240"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          <linearGradient id={ringGrad} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#55B8F5" />
            <stop offset="50%" stopColor="#8BD2FF" />
            <stop offset="100%" stopColor="#4DD6AC" />
          </linearGradient>
          <radialGradient id={shellGrad} cx="36%" cy="24%" r="72%">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="60%" stopColor="#EAF6FF" />
            <stop offset="100%" stopColor="#BCE3FC" />
          </radialGradient>
          <linearGradient id={visorGrad} x1="50%" y1="0%" x2="50%" y2="100%">
            <stop offset="0%" stopColor="#162A47" />
            <stop offset="100%" stopColor="#0C192C" />
          </linearGradient>
        </defs>

        {/* Outer acoustic ring */}
        <circle
          className="em-orb-ring"
          cx="120"
          cy="122"
          r="92"
          stroke={`url(#${ringGrad})`}
          strokeWidth="2.5"
          strokeDasharray={state === 'thinking' ? '14 10' : 'none'}
          opacity={state === 'idle' ? '0.22' : '0.72'}
        />

        <g className="em-orb-figure">
          {/* Antenna */}
          <path d="M120 50V32" stroke="#8BD2FF" strokeWidth="5" strokeLinecap="round" />
          <circle
            className="em-orb-beacon"
            cx="120"
            cy="26"
            r="8"
            fill={state === 'listening' ? '#4DD6AC' : state === 'speaking' ? '#55B8F5' : '#8BD2FF'}
            stroke="#FFFFFF"
            strokeWidth="2.5"
          />

          {/* Studio headphone band when listening or speaking */}
          {(state === 'listening' || state === 'speaking') && (
            <path
              d="M48 118C48 73 79 44 120 44C161 44 192 73 192 118"
              stroke="#55B8F5"
              strokeWidth="6.5"
              strokeLinecap="round"
            />
          )}

          {/* Side acoustic pods */}
          <rect
            x="38"
            y="104"
            width="16"
            height="38"
            rx="8"
            fill={state === 'listening' ? '#4DD6AC' : state === 'speaking' ? '#55B8F5' : '#D5F0FF'}
            stroke="#FFFFFF"
            strokeWidth="2"
          />
          <rect
            x="186"
            y="104"
            width="16"
            height="38"
            rx="8"
            fill={state === 'listening' ? '#4DD6AC' : state === 'speaking' ? '#55B8F5' : '#D5F0FF'}
            stroke="#FFFFFF"
            strokeWidth="2"
          />

          {/* Main head / body */}
          <rect
            x="54"
            y="52"
            width="132"
            height="136"
            rx="58"
            fill={`url(#${shellGrad})`}
            stroke="#D6E4FA"
            strokeWidth="2"
          />

          {/* Visor */}
          <rect
            x="70"
            y="78"
            width="100"
            height="76"
            rx="32"
            fill={`url(#${visorGrad})`}
            stroke="#244278"
            strokeWidth="2"
          />

          {/* Cheeks */}
          <ellipse cx="84" cy="131" rx="6.5" ry="4" fill="#FB7185" opacity="0.45" />
          <ellipse cx="156" cy="131" rx="6.5" ry="4" fill="#FB7185" opacity="0.45" />

          {/* Eyes */}
          <g className="em-orb-eyes">
            <rect x="90" y="100" width="12" height="19" rx="6" fill="#67E8F9" />
            <rect x="138" y="100" width="12" height="19" rx="6" fill="#67E8F9" />
            <circle cx="94" cy="106" r="2.5" fill="#FFFFFF" />
            <circle cx="142" cy="106" r="2.5" fill="#FFFFFF" />
          </g>

          {/* Mouth */}
          {state === 'speaking' ? (
            <g className="em-orb-bars">
              <rect x="104" y="127" width="4.5" height="10" rx="2.25" fill="#67E8F9" />
              <rect x="113" y="123" width="4.5" height="18" rx="2.25" fill="#67E8F9" />
              <rect x="122" y="123" width="4.5" height="18" rx="2.25" fill="#67E8F9" />
              <rect x="131" y="127" width="4.5" height="10" rx="2.25" fill="#67E8F9" />
            </g>
          ) : state === 'thinking' ? (
            <g className="em-orb-dots">
              <circle cx="109" cy="131" r="3" fill="#67E8F9" />
              <circle cx="120" cy="131" r="3" fill="#67E8F9" />
              <circle cx="131" cy="131" r="3" fill="#67E8F9" />
            </g>
          ) : (
            <path
              d="M110 128C114 134 126 134 130 128"
              stroke="#67E8F9"
              strokeWidth="3.5"
              strokeLinecap="round"
            />
          )}

          {/* Chest indicator */}
          <rect x="106" y="164" width="28" height="8" rx="4" fill="#DBEAFE" />
          <circle cx="120" cy="168" r="2.5" fill={state === 'listening' ? '#14B8A6' : '#2563EB'} />
        </g>
      </svg>
    </div>
  );
}
