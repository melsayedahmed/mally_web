/**
 * How a credit card looks: its colour (a curated preset or the user's own
 * colour), an optional accent, its network and how its masked number shows.
 * Pure functions shared by the API (validation) and the web app (rendering).
 *
 * Readability is computed, never assumed: every face picks the ink (white or
 * near-black) with the higher WCAG contrast against its colour stops, and a
 * custom colour is shaded away from that ink so both stops stay readable.
 * Only the last four digits are ever stored — never a full card number, CVV
 * or PIN.
 */
import { t } from '../i18n';

export const CARD_COLOR_PRESETS = [
  // Gradients
  { key: 'violet', label: t('بنفسجي'), kind: 'gradient', stops: ['#7c3aed', '#4f46e5', '#1e293b'] },
  { key: 'blue', label: t('أزرق'), kind: 'gradient', stops: ['#245fe2', '#1d4ed8', '#172554'] },
  { key: 'teal', label: t('فيروزي'), kind: 'gradient', stops: ['#0f766e', '#115e59', '#042f2e'] },
  { key: 'emerald', label: t('زمردي'), kind: 'gradient', stops: ['#047857', '#065f46', '#022c22'] },
  { key: 'red', label: t('أحمر'), kind: 'gradient', stops: ['#ca2323', '#b91c1c', '#450a0a'] },
  { key: 'gold', label: t('ذهبي'), kind: 'gradient', stops: ['#9b5e07', '#854d0e', '#422006'] },
  { key: 'graphite', label: t('جرافيت'), kind: 'gradient', stops: ['#52525b', '#27272a', '#09090b'] },
  // Solid colours
  { key: 'solid_violet', label: t('بنفسجي سادة'), kind: 'solid', stops: ['#6d28d9'] },
  { key: 'solid_navy', label: t('كحلي سادة'), kind: 'solid', stops: ['#1e3a8a'] },
  { key: 'solid_emerald', label: t('أخضر سادة'), kind: 'solid', stops: ['#047857'] },
  { key: 'solid_graphite', label: t('جرافيت سادة'), kind: 'solid', stops: ['#27272a'] },
] as const;

export type CardColorPreset = (typeof CARD_COLOR_PRESETS)[number]['key'];
export const CARD_COLOR_PRESET_KEYS = CARD_COLOR_PRESETS.map((p) => p.key) as unknown as readonly [CardColorPreset, ...CardColorPreset[]];
/** Cards saved without a colour (every card created before colours existed) look exactly as they always did. */
export const DEFAULT_CARD_COLOR: CardColorPreset = 'violet';

export const CARD_NETWORKS = ['visa', 'mastercard', 'meeza', 'amex', 'other'] as const;
export type CardNetwork = (typeof CARD_NETWORKS)[number];
export const CARD_NETWORK_LABELS: Record<CardNetwork, string> = {
  visa: 'Visa',
  mastercard: 'Mastercard',
  meeza: t('ميزة'),
  amex: 'American Express',
  other: t('أخرى'),
};

/** last_four: «•••• 1234»; grouped: «•••• •••• •••• 1234»; hidden: no number on the card. */
export const CARD_NUMBER_DISPLAYS = ['last_four', 'grouped', 'hidden'] as const;
export type CardNumberDisplay = (typeof CARD_NUMBER_DISPLAYS)[number];
export const CARD_NUMBER_DISPLAY_LABELS: Record<CardNumberDisplay, string> = {
  last_four: t('آخر 4 أرقام'),
  grouped: t('الرقم مُقنّعاً كاملاً'),
  hidden: t('بدون رقم'),
};

/** The stored colour: a preset key or a #rrggbb colour of the user's own. */
export type CardColor = CardColorPreset | `#${string}`;
export const isCardColorPreset = (v: string): v is CardColorPreset => (CARD_COLOR_PRESET_KEYS as readonly string[]).includes(v);
export const HEX_COLOR = /^#[0-9a-f]{6}$/;

// ---------------------------------------------------------------- contrast (WCAG 2)

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
// Colour channels (0–255), not money: round half up.
const toHex = (rgb: number[]) => `#${rgb.map((c) => Math.floor(Math.min(255, Math.max(0, c)) + 0.5).toString(16).padStart(2, '0')).join('')}`;

export function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** `a` mixed toward `b` by `amount` (0..1). */
export const mixColors = (a: string, b: string, amount: number) => {
  const [x, y] = [channels(a), channels(b)];
  return toHex(x.map((c, i) => c + (y[i]! - c) * amount));
};

export const LIGHT_INK = '#ffffff';
export const DARK_INK = '#0f172a';

/** The ink whose weakest contrast across the stops is the higher. */
export function inkFor(stops: readonly string[]): typeof LIGHT_INK | typeof DARK_INK {
  const worst = (ink: string) => Math.min(...stops.map((s) => contrastRatio(ink, s)));
  return worst(LIGHT_INK) >= worst(DARK_INK) ? LIGHT_INK : DARK_INK;
}

/** Minimum contrast for every text on the face, the secondary text included (WCAG AA for body text). */
export const CARD_MIN_CONTRAST = 4.5;
/** Secondary text (issuer, nickname, number) is the ink at this opacity. */
export const MUTED_INK_ALPHA = 0.9;

/** The secondary text's contrast over `stop`. */
export const mutedContrast = (stop: string, ink: string) => contrastRatio(mixColors(stop, ink, MUTED_INK_ALPHA), stop);

/** `stop`, shaded away from the ink just enough for the secondary text to stay readable on it. */
export function readableStop(stop: string, ink: string): string {
  const away = ink === LIGHT_INK ? '#000000' : '#ffffff';
  let out = stop;
  for (let i = 1; i <= 20 && mutedContrast(out, ink) < CARD_MIN_CONTRAST; i++) out = mixColors(stop, away, i * 0.04);
  return out;
}

// ---------------------------------------------------------------- the face

export interface CardLook {
  /** The preset key, or 'custom'. */
  preset: CardColorPreset | 'custom';
  /** Colour stops, light end first (one stop for a solid colour), each readable under the ink. */
  stops: string[];
  /** Text / icon colour. */
  ink: string;
  /** Secondary text (issuer, nickname, number). */
  inkMuted: string;
  /** Chip and decorative accent. */
  accent: string;
  /** One representative colour (the wallet's colour, small swatches). */
  base: string;
}

export function cardLook(color: string | null | undefined, accent?: string | null): CardLook {
  const value = (color ?? DEFAULT_CARD_COLOR).toLowerCase();
  let preset: CardLook['preset'];
  let stops: string[];
  if (isCardColorPreset(value)) {
    preset = value;
    stops = [...CARD_COLOR_PRESETS.find((p) => p.key === value)!.stops];
  } else if (HEX_COLOR.test(value)) {
    preset = 'custom';
    // Shade away from the ink: a light colour gets lighter, a dark one darker — both stops stay readable.
    const ink = inkFor([value]);
    stops = [value, ink === LIGHT_INK ? mixColors(value, '#000000', 0.45) : mixColors(value, '#ffffff', 0.35)];
  } else {
    return cardLook(DEFAULT_CARD_COLOR, accent);
  }
  const ink = inkFor(stops);
  stops = stops.map((st) => readableStop(st, ink));
  const inkMuted = ink === LIGHT_INK ? `rgba(255, 255, 255, ${MUTED_INK_ALPHA})` : `rgba(15, 23, 42, ${MUTED_INK_ALPHA})`;
  const validAccent = accent && HEX_COLOR.test(accent.toLowerCase()) ? accent.toLowerCase() : null;
  return { preset, stops, ink, inkMuted, accent: validAccent ?? (ink === LIGHT_INK ? 'rgba(255, 255, 255, 0.22)' : 'rgba(15, 23, 42, 0.18)'), base: stops[0]! };
}

/** The masked number as shown on the card (null: nothing shown). Never more than the last four digits. */
export function cardNumberText(lastFour: string | null, display: CardNumberDisplay): string | null {
  if (display === 'hidden') return null;
  const tail = lastFour ?? '••••';
  return display === 'grouped' ? `•••• •••• •••• ${tail}` : `•••• ${tail}`;
}
