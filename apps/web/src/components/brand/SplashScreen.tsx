/**
 * The first-launch splash: shown once per device the first time the app opens. The brand
 * square lands, the «م» draws itself stroke by stroke, rings ripple out and «مالي» / Mally
 * rise in; then the whole screen lifts away into the app (which has been loading beneath).
 * Tap or any key skips it. Reduced motion: a short, still fade. Never shown to automated
 * browsers (screenshots, tests), and decorative only (hidden from screen readers).
 */
import { useEffect, useState } from 'react';
import { useLocation } from 'react-router';
import { readStored, writeStored } from '../../lib/storage';

const SEEN_KEY = 'pfm.splashSeen';
const DURATION_MS = 2600;
const EXIT_MS = 550;

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

/** Public pages read from a link or a search (landing, guide, privacy, e-mail links) open straight away. */
const PUBLIC = /^\/($|guide|privacy|reset-password|verify-email|oauth)/;

/** Whether this device should see the splash now (first launch of the app, a real person). */
function shouldShow(pathname: string): boolean {
  if (typeof window === 'undefined' || navigator.webdriver || PUBLIC.test(pathname)) return false;
  return !readStored<boolean>(SEEN_KEY, false);
}

export function SplashScreen() {
  const { pathname } = useLocation();
  const [phase, setPhase] = useState<'hidden' | 'shown' | 'leaving'>(() => (shouldShow(pathname) ? 'shown' : 'hidden'));

  useEffect(() => {
    if (phase !== 'shown') return;
    writeStored(SEEN_KEY, true); // once, even if the page is reloaded mid-animation
    const still = reducedMotion();
    const leave = window.setTimeout(() => setPhase('leaving'), still ? 700 : DURATION_MS);
    const skip = () => setPhase('leaving');
    window.addEventListener('keydown', skip);
    return () => {
      window.clearTimeout(leave);
      window.removeEventListener('keydown', skip);
    };
  }, [phase]);

  useEffect(() => {
    if (phase !== 'leaving') return;
    const done = window.setTimeout(() => setPhase('hidden'), reducedMotion() ? 200 : EXIT_MS);
    return () => window.clearTimeout(done);
  }, [phase]);

  if (phase === 'hidden') return null;
  return (
    <div aria-hidden className={`mally-splash${phase === 'leaving' ? ' is-leaving' : ''}`} onClick={() => setPhase('leaving')} data-testid="splash">
      <div className="mally-splash__glow" />
      <div className="mally-splash__stage">
        <span className="mally-splash__ring" />
        <span className="mally-splash__ring mally-splash__ring--2" />
        <svg viewBox="0 0 512 512" className="mally-splash__symbol">
          <rect width="512" height="512" rx="116" fill="#0a8168" />
          <circle className="mally-splash__stroke mally-splash__stroke--1" cx="294" cy="210" r="78" fill="none" stroke="#ffffff" strokeWidth="64" pathLength={1} transform="rotate(90 294 210)" />
          <path className="mally-splash__stroke mally-splash__stroke--2" d="M294 288 H180 Q140 288 140 328 V380" fill="none" stroke="#ffffff" strokeWidth="64" strokeLinecap="round" pathLength={1} />
        </svg>
      </div>
      <p className="mally-splash__word">مالي</p>
      <p className="mally-splash__latin">Mally</p>
    </div>
  );
}
