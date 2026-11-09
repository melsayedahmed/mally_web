/**
 * Live thousands separators in numeric inputs (display only).
 *
 * The form keeps the raw value ("1234.50", "-25000"): its state, validation,
 * calculations and API payloads never see a separator. The input shows the
 * same value grouped ("1,234.50", "-25,000"), in the app's number convention
 * for both languages (Latin digits, "," between thousands, "." for decimals).
 *
 * While typing nothing is removed or rounded: trailing zeros, a trailing ".",
 * leading zeros and a lone "-" stay as typed. Arabic-Indic digits and the
 * Arabic separators (٫ ٬) typed on an Arabic keyboard become Latin ones. Text
 * that isn't a number in progress is passed through ungrouped, so the form's
 * own validation still reports it.
 *
 * The caret keeps its place among the digits: after an edit it is put back
 * after the same number of non-separator characters it followed before.
 */

const GROUP = ',';
/** A number being typed: optional "-", digits, at most one "." and its digits. */
const PARTIAL = /^-?\d*(\.\d*)?$/;

/** The typographic minus (U+2212), and the spaces a pasted number may carry (normal, no-break U+00A0, narrow no-break U+202F). */
const MINUS_SIGN = new RegExp(String.fromCharCode(0x2212), 'g');
const SPACE_CHARS = String.raw`\s` + String.fromCharCode(0xa0, 0x202f);
const SEPARATORS = new RegExp(`[,${SPACE_CHARS}]`, 'g');
const SEPARATOR = new RegExp(`[,${SPACE_CHARS}]`);

const ARABIC_DIGITS: Record<string, string> = {
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
};

/** Latin digits and separators: "١٬٢٣٤٫٥" → "1,234.5"; the typographic minus becomes "-". */
function latin(text: string): string {
  return text.replace(/[٠-٩۰-۹]/g, (c) => ARABIC_DIGITS[c]!).replace(/٫/g, '.').replace(/٬/g, GROUP).replace(MINUS_SIGN, '-');
}

/** The raw value of what the input shows: separators (and the spaces a paste may carry) removed. */
export function rawNumber(text: string): string {
  return latin(text).replace(SEPARATORS, '');
}

/** The raw value grouped for display: "1250000" → "1,250,000"; "1234.50" → "1,234.50". Anything else is shown as is. */
export function groupNumber(raw: string): string {
  if (!PARTIAL.test(raw)) return raw;
  const negative = raw.startsWith('-');
  const body = negative ? raw.slice(1) : raw;
  const dot = body.indexOf('.');
  const int = dot === -1 ? body : body.slice(0, dot);
  const frac = dot === -1 ? '' : body.slice(dot);
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, GROUP);
  return `${negative ? '-' : ''}${grouped}${frac}`;
}

/** Characters before `caret` that are part of the value (not separators). */
function significantBefore(text: string, caret: number): number {
  let n = 0;
  for (let i = 0; i < Math.min(caret, text.length); i++) if (!SEPARATOR.test(text[i]!)) n++;
  return n;
}

/** The position in `display` just after its `count`-th non-separator character. */
function positionAfter(display: string, count: number): number {
  if (count <= 0) return 0;
  let seen = 0;
  for (let i = 0; i < display.length; i++) {
    if (display[i] !== GROUP) seen++;
    if (seen === count) return i + 1;
  }
  return display.length;
}

export interface NumberEdit {
  /** What the form receives. */
  raw: string;
  /** What the input shows. */
  display: string;
  /** Where the caret goes. */
  caret: number;
}

/** An edit (typing, deleting, pasting) as the browser left it: the input's text and caret. */
export function applyNumberEdit(text: string, caret: number): NumberEdit {
  const normalized = latin(text);
  const raw = rawNumber(normalized);
  const display = groupNumber(raw);
  return { raw, display, caret: positionAfter(display, significantBefore(normalized, caret)) };
}

/**
 * Backspace just after a separator, or Delete just before one, should remove
 * the digit beyond it rather than the separator (which would come straight
 * back). Returns the caret to move to first, or null when nothing changes.
 */
export function skipSeparator(display: string, start: number, end: number, key: string): number | null {
  if (start !== end) return null;
  if (key === 'Backspace' && start > 0 && display[start - 1] === GROUP) return start - 1;
  if (key === 'Delete' && display[start] === GROUP) return start + 1;
  return null;
}
