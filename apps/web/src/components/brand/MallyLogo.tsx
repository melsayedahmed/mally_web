/**
 * The Mally «مالي» logo, drawn from the brand kit (brand/mally-logo): the white «م» on the
 * brand rounded square, or the mark alone. Below 48 px the kit's favicon geometry (thicker
 * strokes) is used so it stays crisp. Never recoloured beyond brand green / ink / white.
 */
import { cn } from '../../lib/cn';

/** Kit geometry on a 512 grid: `large` = mally-symbol.svg, `small` = favicon.svg (tuned for 16–48 px). */
const GEOMETRY = {
  large: { rx: 116, circle: { cx: 294, cy: 210, r: 78 }, path: 'M294 288 H180 Q140 288 140 328 V380', stroke: 64 },
  small: { rx: 96, circle: { cx: 296, cy: 196, r: 84 }, path: 'M296 280 H176 Q132 280 132 324 V392', stroke: 88 },
} as const;

type Variant = keyof typeof GEOMETRY;

/** The symbol: white «م» on the brand rounded square. Decorative unless `title` is given. */
export function MallySymbol({ className, variant = 'small', title }: { className?: string; variant?: Variant; title?: string }) {
  const g = GEOMETRY[variant];
  return (
    <svg viewBox="0 0 512 512" className={cn('shrink-0', className)} role={title ? 'img' : undefined} aria-hidden={title ? undefined : true} aria-label={title}>
      <rect width="512" height="512" rx={g.rx} fill="#0a8168" />
      <circle cx={g.circle.cx} cy={g.circle.cy} r={g.circle.r} fill="none" stroke="#ffffff" strokeWidth={g.stroke} />
      <path d={g.path} fill="none" stroke="#ffffff" strokeWidth={g.stroke} strokeLinecap="round" />
    </svg>
  );
}

/** The mark alone (no container), in the current text colour: brand green, ink or white. */
export function MallyMark({ className, variant = 'large' }: { className?: string; variant?: Variant }) {
  const g = GEOMETRY[variant];
  return (
    <svg viewBox="0 0 512 512" className={cn('shrink-0', className)} aria-hidden>
      <circle cx={g.circle.cx} cy={g.circle.cy} r={g.circle.r} fill="none" stroke="currentColor" strokeWidth={g.stroke} />
      <path d={g.path} fill="none" stroke="currentColor" strokeWidth={g.stroke} strokeLinecap="round" />
    </svg>
  );
}
