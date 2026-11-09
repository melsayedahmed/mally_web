/**
 * Empty values on read-only screens: a missing value shows as an em dash
 * (—), the same everywhere, instead of an empty cell or a blank line.
 *
 * Blank = null, undefined, "" or a string of only spaces. Nothing else is
 * blank: 0, false, numbers, dates, formatted amounts and percentages, React
 * elements (a badge, a masked amount in privacy mode) and arrays all render
 * as they are. Only for display — never for inputs, stored values,
 * calculations, sorting, filtering or exports.
 */
import type { ReactNode } from 'react';

export const EM_DASH = '—';

/** null, undefined, or a string with nothing but spaces in it. */
export function isBlank(value: unknown): value is null | undefined | '' {
  return value === null || value === undefined || (typeof value === 'string' && value.trim() === '');
}

/** The value, or an em dash when it is blank (what a table cell or a details line shows). */
export function orDash<T extends ReactNode>(value: T): T | typeof EM_DASH {
  return isBlank(value) ? EM_DASH : value;
}
