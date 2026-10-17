/** Gold calculator table: values shown exactly as stored, with thousands separators and every decimal kept. */
import { describe, expect, it } from 'vitest';
import { formatExact } from '../src/features/gold/calculator';

describe('formatExact', () => {
  it('groups thousands and keeps every stored decimal (no rounding)', () => {
    expect(formatExact('853469.725')).toBe('853,469.725');
    expect(formatExact('854519.575')).toBe('854,519.575');
    expect(formatExact('228180.7')).toBe('228,180.7');
    expect(formatExact('7337')).toBe('7,337');
    expect(formatExact('116.65')).toBe('116.65');
    expect(formatExact('28.5')).toBe('28.5');
    expect(formatExact('-1049.85')).toBe('-1,049.85');
    expect(formatExact('0.0001')).toBe('0.0001');
  });
});
