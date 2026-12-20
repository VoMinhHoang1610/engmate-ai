/** Redesigned cosmic EngMate AI brand mark: glowing sky-blue squircle with voice wave spark. */
export function Logo({
  compact = false,
  hideMark = false,
}: {
  compact?: boolean;
  hideMark?: boolean;
}) {
  return (
    <span className={`logo${compact ? ' logo-compact' : ''}`}>
      {!hideMark && (
        <svg
          className="logo-mark"
          width="36"
          height="36"
          viewBox="0 0 40 40"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          role={compact ? 'img' : undefined}
          aria-label={compact ? 'EngMate AI' : undefined}
          aria-hidden={compact ? undefined : true}
        >
          <defs>
            <linearGradient
              id="em-logo-bg"
              x1="0"
              y1="0"
              x2="40"
              y2="40"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#55B8F5" />
              <stop offset="55%" stopColor="#3B82F6" />
              <stop offset="100%" stopColor="#6D5DF6" />
            </linearGradient>
            <linearGradient
              id="em-logo-wave"
              x1="10"
              y1="20"
              x2="30"
              y2="20"
              gradientUnits="userSpaceOnUse"
            >
              <stop offset="0%" stopColor="#FFFFFF" />
              <stop offset="100%" stopColor="#C8F7E8" />
            </linearGradient>
          </defs>
          <rect width="40" height="40" rx="12" fill="url(#em-logo-bg)" />
          <rect
            x="0.75"
            y="0.75"
            width="38.5"
            height="38.5"
            rx="11.25"
            stroke="#FFFFFF"
            strokeOpacity="0.28"
            strokeWidth="1.5"
          />
          {/* Stylized chat bubble smile */}
          <path
            d="M11 19C11 13.75 15.03 9.5 20 9.5C24.97 9.5 29 13.75 29 19C29 24.25 24.97 28.5 20 28.5C18.3 28.5 16.7 28.0 15.33 27.14L10.5 28.5L11.95 24.1C11.34 22.58 11 20.84 11 19Z"
            fill="#0B1829"
            fillOpacity="0.26"
            stroke="#FFFFFF"
            strokeOpacity="0.92"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          {/* Voice wave bars inside */}
          <rect x="15" y="16.5" width="2.4" height="5" rx="1.2" fill="url(#em-logo-wave)" />
          <rect x="18.8" y="13.5" width="2.4" height="11" rx="1.2" fill="url(#em-logo-wave)" />
          <rect x="22.6" y="15.5" width="2.4" height="7" rx="1.2" fill="url(#em-logo-wave)" />
          {/* Tiny cosmic spark dot */}
          <circle cx="31.5" cy="9.5" r="2.2" fill="#4DD6AC" />
        </svg>
      )}
      {!compact && (
        <span className="logo-copy">
          <span className="logo-wordmark">
            EngMate <span className="logo-ai">AI</span>
          </span>
        </span>
      )}
    </span>
  );
}
