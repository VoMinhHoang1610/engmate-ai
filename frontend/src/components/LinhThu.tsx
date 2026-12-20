import { useId, type CSSProperties } from 'react';

export type CamXucMate =
  'welcome' | 'listening' | 'thinking' | 'celebrating' | 'encouraging' | 'support';

/** Mate luôn đi kèm nội dung/trạng thái bằng chữ; hình chỉ bổ sung cảm xúc. */
export function LinhThu({
  camXuc = 'welcome',
  size = 160,
}: {
  camXuc?: CamXucMate;
  size?: number;
}) {
  const uid = useId().replace(/:/g, '');
  const shellGrad = `${uid}-shell`;
  const visorGrad = `${uid}-visor`;
  const glowGrad = `${uid}-glow`;

  return (
    <span
      className={`mate mate--${camXuc}`}
      data-mate-mood={camXuc}
      aria-hidden="true"
      style={{ '--mate-size': `${size}px`, '--mate-scale': size / 220 } as CSSProperties}
    >
      <svg
        className="mate-svg"
        viewBox="0 0 220 220"
        width={size}
        height={size}
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          <radialGradient id={shellGrad} cx="35%" cy="25%" r="72%">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="58%" stopColor="#EAF6FF" />
            <stop offset="100%" stopColor="#BCE3FC" />
          </radialGradient>
          <linearGradient id={visorGrad} x1="50%" y1="0%" x2="50%" y2="100%">
            <stop offset="0%" stopColor="#162A47" />
            <stop offset="100%" stopColor="#0C192C" />
          </linearGradient>
          <radialGradient id={glowGrad} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#55B8F5" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#55B8F5" stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* Ground shadow */}
        <ellipse
          className="mate-ground"
          cx="110"
          cy="198"
          rx="54"
          ry="9"
          fill="#081221"
          opacity="0.35"
        />

        {/* Ambient aura */}
        <circle className="mate-aura" cx="110" cy="114" r="82" fill={`url(#${glowGrad})`} />

        <g className="mate-float">
          {/* Antenna */}
          <path d="M110 46V30" stroke="#8BD2FF" strokeWidth="5" strokeLinecap="round" />
          <circle
            className="mate-beacon"
            cx="110"
            cy="24"
            r="8"
            fill={
              camXuc === 'listening' ? '#4DD6AC' : camXuc === 'celebrating' ? '#FFC66D' : '#55B8F5'
            }
            stroke="#FFFFFF"
            strokeWidth="2.5"
          />

          {/* Studio headphone band when listening */}
          {camXuc === 'listening' && (
            <path
              d="M44 108C44 66 73 38 110 38C147 38 176 66 176 108"
              stroke="#55B8F5"
              strokeWidth="7"
              strokeLinecap="round"
            />
          )}

          {/* Left & Right ears / studio cups */}
          <rect
            x="33"
            y="95"
            width="16"
            height="36"
            rx="8"
            fill={camXuc === 'listening' ? '#55B8F5' : '#D5F0FF'}
            stroke="#FFFFFF"
            strokeWidth="2"
          />
          <rect
            x="171"
            y="95"
            width="16"
            height="36"
            rx="8"
            fill={camXuc === 'listening' ? '#55B8F5' : '#D5F0FF'}
            stroke="#FFFFFF"
            strokeWidth="2"
          />

          {/* Arms */}
          <path
            className="mate-arm-l"
            d={
              camXuc === 'welcome' || camXuc === 'celebrating'
                ? 'M52 132C35 122 30 105 38 94'
                : 'M52 132C39 140 37 154 46 162'
            }
            stroke="#C7DCF9"
            strokeWidth="12"
            strokeLinecap="round"
          />
          <path
            className="mate-arm-r"
            d={
              camXuc === 'celebrating'
                ? 'M168 132C185 122 190 105 182 94'
                : camXuc === 'support'
                  ? 'M168 132C180 128 186 118 184 108'
                  : 'M168 132C181 140 183 154 174 162'
            }
            stroke="#C7DCF9"
            strokeWidth="12"
            strokeLinecap="round"
          />

          {/* Main porcelain rounded body */}
          <rect
            x="48"
            y="48"
            width="124"
            height="130"
            rx="56"
            fill={`url(#${shellGrad})`}
            stroke="#D6E4FA"
            strokeWidth="2"
          />

          {/* Subtle top highlight */}
          <path
            d="M78 60C92 54 128 54 142 60"
            stroke="#FFFFFF"
            strokeWidth="4"
            strokeLinecap="round"
            opacity="0.85"
          />

          {/* Visor screen */}
          <rect
            x="63"
            y="72"
            width="94"
            height="72"
            rx="30"
            fill={`url(#${visorGrad})`}
            stroke="#244278"
            strokeWidth="2"
          />

          {/* Visor glass reflection */}
          <path
            d="M77 82C90 77 125 77 139 81"
            stroke="#93C5FD"
            strokeWidth="2.5"
            strokeLinecap="round"
            opacity="0.28"
          />

          {/* Rosy cheeks */}
          <ellipse cx="77" cy="123" rx="6.5" ry="4" fill="#FB7185" opacity="0.45" />
          <ellipse cx="143" cy="123" rx="6.5" ry="4" fill="#FB7185" opacity="0.45" />

          {/* Eyes by mood */}
          {camXuc === 'celebrating' ? (
            <>
              <path
                d="M81 106C84 99 92 99 95 106"
                stroke="#67E8F9"
                strokeWidth="4.2"
                strokeLinecap="round"
              />
              <path
                d="M125 106C128 99 136 99 139 106"
                stroke="#67E8F9"
                strokeWidth="4.2"
                strokeLinecap="round"
              />
            </>
          ) : camXuc === 'thinking' ? (
            <>
              <circle cx="91" cy="98" r="6" fill="#67E8F9" />
              <circle cx="133" cy="98" r="6" fill="#67E8F9" />
              <circle cx="93" cy="96" r="2" fill="#FFFFFF" />
              <circle cx="135" cy="96" r="2" fill="#FFFFFF" />
            </>
          ) : (
            <>
              <g className="mate-eye-blink">
                <rect x="82" y="94" width="11" height="17" rx="5.5" fill="#67E8F9" />
                <circle cx="86" cy="99" r="2.2" fill="#FFFFFF" />
              </g>
              <g className="mate-eye-blink">
                <rect x="127" y="94" width="11" height="17" rx="5.5" fill="#67E8F9" />
                <circle cx="131" cy="99" r="2.2" fill="#FFFFFF" />
              </g>
            </>
          )}

          {/* Mouth by mood */}
          {camXuc === 'thinking' ? (
            <path d="M103 123H117" stroke="#67E8F9" strokeWidth="3.5" strokeLinecap="round" />
          ) : camXuc === 'encouraging' ? (
            <g className="mate-speak-bars">
              <rect x="99" y="117" width="4" height="10" rx="2" fill="#67E8F9" />
              <rect x="108" y="114" width="4" height="16" rx="2" fill="#67E8F9" />
              <rect x="117" y="117" width="4" height="10" rx="2" fill="#67E8F9" />
            </g>
          ) : camXuc === 'celebrating' ? (
            <path d="M99 118C103 128 117 128 121 118Z" fill="#67E8F9" />
          ) : (
            <path
              d="M101 119C105 125 115 125 119 119"
              stroke="#67E8F9"
              strokeWidth="3.5"
              strokeLinecap="round"
            />
          )}

          {/* Chest badge */}
          <rect x="96" y="155" width="28" height="8" rx="4" fill="#DBEAFE" />
          <circle cx="110" cy="159" r="2.5" fill="#2563EB" />
        </g>

        {/* Mood ornaments */}
        {camXuc === 'thinking' && (
          <g className="mate-thought-dots">
            <circle cx="166" cy="52" r="4" fill="#93C5FD" />
            <circle cx="177" cy="40" r="5.5" fill="#60A5FA" />
            <circle cx="190" cy="26" r="7" fill="#3B82F6" />
          </g>
        )}
        {camXuc === 'celebrating' && (
          <g className="mate-sparkles">
            <path d="M40 48L43 56L51 59L43 62L40 70L37 62L29 59L37 56Z" fill="#F59E0B" />
            <path d="M180 42L182 48L188 50L182 52L180 58L178 52L172 50L178 48Z" fill="#14B8A6" />
            <circle cx="170" cy="70" r="4" fill="#3B82F6" />
          </g>
        )}
      </svg>
    </span>
  );
}
