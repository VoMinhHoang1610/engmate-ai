import { useEffect, useRef } from 'react';
import styles from './GalaxyBackdrop.module.css';

/**
 * Cinematic cosmic backdrop with ringed planets, aurora nebulae,
 * multi-layer twinkling stars, 8 shooting stars, and subtle GPU-friendly mouse parallax.
 */
export function GalaxyBackdrop() {
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const node = rootRef.current;
    if (!node) return;
    const reduced =
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ||
      document.documentElement.dataset.reducedMotion === 'true';
    if (reduced) return;

    let rafId = 0;
    let targetX = 0;
    let targetY = 0;
    let currentX = 0;
    let currentY = 0;

    const tick = () => {
      currentX += (targetX - currentX) * 0.06;
      currentY += (targetY - currentY) * 0.06;
      node.style.setProperty('--gx-px', currentX.toFixed(4));
      node.style.setProperty('--gx-py', currentY.toFixed(4));
      if (Math.abs(targetX - currentX) > 0.002 || Math.abs(targetY - currentY) > 0.002) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        rafId = 0;
      }
    };

    const handleMove = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return;
      targetX = (event.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
      targetY = (event.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
      if (!rafId) rafId = window.requestAnimationFrame(tick);
    };

    window.addEventListener('pointermove', handleMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', handleMove);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, []);

  return (
    <div ref={rootRef} className={styles.galaxy} aria-hidden="true">
      {/* Swirling aurora Milky Way band */}
      <div className={styles.milkyWay} />
      <div className={styles.auroraRibbon} />

      {/* Drifting cosmic nebula clouds */}
      <div className={`${styles.nebula} ${styles.nebulaBlue}`} />
      <div className={`${styles.nebula} ${styles.nebulaViolet}`} />
      <div className={`${styles.nebula} ${styles.nebulaTeal}`} />

      {/* Layered starfields with depth parallax */}
      <div className={styles.starsFar} />
      <div className={styles.starsMid} />
      <div className={styles.starsNear} />

      {/* Distant ringed planet (top-right) */}
      <div className={styles.planetSaturnWrap}>
        <svg className={styles.planetSaturn} viewBox="0 0 280 180" fill="none">
          <defs>
            <radialGradient id="gx-saturn-body" cx="32%" cy="28%" r="72%">
              <stop offset="0%" stopColor="#9AD8FF" stopOpacity="0.65" />
              <stop offset="45%" stopColor="#284A7A" stopOpacity="0.72" />
              <stop offset="100%" stopColor="#0D192E" stopOpacity="0.92" />
            </radialGradient>
            <linearGradient id="gx-saturn-ring" x1="0%" y1="50%" x2="100%" y2="50%">
              <stop offset="0%" stopColor="#55B8F5" stopOpacity="0" />
              <stop offset="22%" stopColor="#8BD2FF" stopOpacity="0.45" />
              <stop offset="50%" stopColor="#E0F2FE" stopOpacity="0.6" />
              <stop offset="78%" stopColor="#7C6DF8" stopOpacity="0.38" />
              <stop offset="100%" stopColor="#55B8F5" stopOpacity="0" />
            </linearGradient>
          </defs>
          {/* Back ring arc */}
          <ellipse
            cx="140"
            cy="92"
            rx="116"
            ry="26"
            stroke="url(#gx-saturn-ring)"
            strokeWidth="12"
            transform="rotate(-14 140 92)"
            opacity="0.6"
          />
          {/* Planet sphere */}
          <circle cx="140" cy="90" r="46" fill="url(#gx-saturn-body)" />
          <circle cx="140" cy="90" r="46" stroke="#8BD2FF" strokeOpacity="0.32" strokeWidth="1.2" />
          {/* Subtle atmospheric band */}
          <ellipse
            cx="138"
            cy="82"
            rx="42"
            ry="8"
            fill="#8BD2FF"
            fillOpacity="0.09"
            transform="rotate(-14 138 82)"
          />
          {/* Front ring highlight */}
          <path
            d="M 28 118 A 116 26 -14 0 0 252 66"
            stroke="url(#gx-saturn-ring)"
            strokeWidth="10"
            strokeLinecap="round"
            opacity="0.88"
          />
        </svg>
      </div>

      {/* Small distant crescent moon / blue exoplanet (bottom-left) */}
      <div className={styles.planetMoonWrap}>
        <div className={styles.planetMoon} />
      </div>

      {/* Bright diamond sparkle stars */}
      <div className={styles.sparkles}>
        <span className={styles.sparkle} />
        <span className={styles.sparkle} />
        <span className={styles.sparkle} />
        <span className={styles.sparkle} />
        <span className={styles.sparkle} />
        <span className={styles.sparkle} />
        <span className={styles.sparkle} />
        <span className={styles.sparkle} />
      </div>

      {/* Multi-tier diagonal shooting stars */}
      <div className={styles.meteors}>
        <span className={`${styles.meteor} ${styles.meteorHero}`} />
        <span className={styles.meteor} />
        <span className={styles.meteor} />
        <span className={`${styles.meteor} ${styles.meteorHero}`} />
        <span className={styles.meteor} />
        <span className={styles.meteor} />
        <span className={styles.meteor} />
        <span className={styles.meteor} />
      </div>
    </div>
  );
}
