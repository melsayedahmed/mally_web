/**
 * Thousands separators while typing in numeric inputs: what the input shows, where the caret goes,
 * and the raw value the form receives (never grouped). Typing, deleting, pasting, decimals,
 * negatives, Arabic digits, and the shared fields' wiring.
 */
import { positiveMoney } from '@pfm/shared';
import { type ChangeEvent, type InputHTMLAttributes, type KeyboardEvent, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { MoneyField, TextField, useGroupedInput } from '../src/components/ui/Field';
import { applyNumberEdit, groupNumber, rawNumber, skipSeparator } from '../src/lib/number-input';

/** Type `text` at the caret (marked "|") of a display, as the browser would leave it. */
function type(display: string, text: string) {
  const at = display.indexOf('|');
  const before = display.slice(0, at);
  const after = display.slice(at + 1);
  return applyNumberEdit(before + text + after, at + text.length);
}
/** Backspace at the caret, after skipping a separator as the field does. */
function backspace(display: string) {
  let at = display.indexOf('|');
  const value = display.replace('|', '');
  at = skipSeparator(value, at, at, 'Backspace') ?? at;
  return applyNumberEdit(value.slice(0, at - 1) + value.slice(at), at - 1);
}
const shown = (e: { display: string; caret: number }) => `${e.display.slice(0, e.caret)}|${e.display.slice(e.caret)}`;

describe('grouping', () => {
  it('groups the integer part and keeps everything typed', () => {
    expect(groupNumber('1000')).toBe('1,000');
    expect(groupNumber('15000')).toBe('15,000');
    expect(groupNumber('1250000')).toBe('1,250,000');
    expect(groupNumber('1234.50')).toBe('1,234.50');
    expect(groupNumber('-25000')).toBe('-25,000');
    expect(groupNumber('1234.')).toBe('1,234.');
    expect(groupNumber('-')).toBe('-');
    expect(groupNumber('.5')).toBe('.5');
    expect(groupNumber('')).toBe('');
    expect(groupNumber('999')).toBe('999');
  });

  it('text that is not a number is shown as typed, so validation still reports it', () => {
    expect(groupNumber('12a4')).toBe('12a4');
    expect(groupNumber('1.2.3')).toBe('1.2.3');
    expect(applyNumberEdit('12a4', 3).raw).toBe('12a4');
    expect(positiveMoney.safeParse(applyNumberEdit('12a4', 3).raw).success).toBe(false);
  });
});

describe('typing and the caret', () => {
  it('typing digit by digit groups as it goes and keeps the caret at the end', () => {
    let d = '|';
    for (const c of '1250000') {
      const e = type(d, c);
      d = shown(e);
    }
    expect(d).toBe('1,250,000|');
  });

  it('a digit typed in the middle keeps the caret right after it', () => {
    expect(shown(type('1,2|34', '9'))).toBe('12,9|34');
    expect(shown(type('|234', '1'))).toBe('1|,234');
    expect(shown(type('12,345,|678', '0'))).toBe('123,450|,678');
  });

  it('decimals: trailing zeros and a trailing point stay while editing', () => {
    expect(shown(type('1,234|', '.'))).toBe('1,234.|');
    expect(shown(type('1,234.|', '5'))).toBe('1,234.5|');
    expect(shown(type('1,234.5|', '0'))).toBe('1,234.50|');
    expect(type('1,234.5|', '0').raw).toBe('1234.50');
  });

  it('negatives', () => {
    expect(shown(type('|', '-'))).toBe('-|');
    expect(shown(type('-2500|', '0'))).toBe('-25,000|');
    expect(type('-2500|', '0').raw).toBe('-25000');
  });

  it('backspace and delete next to a separator remove the digit beyond it', () => {
    expect(shown(backspace('1,|234'))).toBe('|234');
    expect(shown(backspace('12,345|'))).toBe('1,234|');
    expect(shown(backspace('1,234,|567'))).toBe('123|,567');
    expect(skipSeparator('1,234', 1, 1, 'Delete')).toBe(2);
    expect(skipSeparator('1,234', 1, 3, 'Backspace')).toBeNull();
    expect(skipSeparator('1,234', 3, 3, 'Backspace')).toBeNull();
  });

  it('a selection replaced by a digit', () => {
    // "1,|234,|567" with ",234," selected, replaced by "9": the browser leaves "19567", caret after the 9.
    expect(shown(applyNumberEdit('19567', 2))).toBe('19|,567');
  });

  it('paste: separators and spaces are dropped, Arabic digits become Latin ones', () => {
    expect(type('|', '1,234,567.89').raw).toBe('1234567.89');
    expect(shown(type('|', '1,234,567.89'))).toBe('1,234,567.89|');
    expect(type('|', '1 250 000').raw).toBe('1250000');
    expect(type('|', '١٬٢٣٤٫٥٠').raw).toBe('1234.50');
    expect(shown(type('|', '١٢٣٤'))).toBe('1,234|');
    expect(rawNumber('−25,000')).toBe('-25000');
  });
});

/** A stand-in for the input element the browser hands to onChange. */
function fakeInput(value: string, caret = value.length) {
  return {
    value,
    selectionStart: caret,
    selectionEnd: caret,
    setSelectionRange(a: number) {
      this.selectionStart = a;
      this.selectionEnd = a;
    },
  };
}

/** The props the hook gives the <input>, captured from a render. */
function hookProps(enabled: boolean, props: InputHTMLAttributes<HTMLInputElement>) {
  let out: InputHTMLAttributes<HTMLInputElement> = {};
  function Probe() {
    out = useGroupedInput(enabled, props);
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  return out;
}

describe('the shared fields', () => {
  it('the form receives the raw value; the input shows it grouped with the caret in place', () => {
    const received: string[] = [];
    const props = hookProps(true, { value: '1234', onChange: (e) => received.push(e.target.value) });
    expect(props.value).toBe('1,234');
    const el = fakeInput('1,2345');
    props.onChange!({ target: el } as unknown as ChangeEvent<HTMLInputElement>);
    expect(received).toEqual(['12345']);
    expect(el.value).toBe('12,345');
    expect(el.selectionStart).toBe(6);
  });

  it('Backspace after a separator moves the caret past it before deleting', () => {
    const props = hookProps(true, { value: '1234', onChange: () => undefined });
    const el = fakeInput('1,234', 2);
    const onKeyDown = vi.fn();
    props.onKeyDown!({ key: 'Backspace', currentTarget: el } as unknown as KeyboardEvent<HTMLInputElement>);
    expect(el.selectionStart).toBe(1);
    const own = hookProps(true, { value: '1', onChange: () => undefined, onKeyDown });
    own.onKeyDown!({ key: 'a', currentTarget: fakeInput('1') } as unknown as KeyboardEvent<HTMLInputElement>);
    expect(onKeyDown).toHaveBeenCalledOnce();
  });

  it('off, a number-type input or an uncontrolled one: nothing changes', () => {
    const onChange = () => undefined;
    expect(hookProps(false, { value: '1234', onChange }).value).toBe('1234');
    expect(hookProps(true, { value: '1234', type: 'number', onChange }).value).toBe('1234');
    expect(hookProps(true, { defaultValue: '1234' }).value).toBeUndefined();
  });

  it('MoneyField groups by default, TextField only for money or grouped; ids and percentages stay as typed', () => {
    const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el).match(/value="([^"]*)"/)?.[1];
    expect(html(createElement(MoneyField, { label: 'المبلغ', value: '1250000.50', onChange: () => undefined }))).toBe('1,250,000.50');
    expect(html(createElement(MoneyField, { label: 'المبلغ', value: '1250000', grouped: false, onChange: () => undefined }))).toBe('1250000');
    expect(html(createElement(TextField, { label: 'السعر', money: true, value: '31234.5', onChange: () => undefined }))).toBe('31,234.5');
    expect(html(createElement(TextField, { label: 'الكمية', grouped: true, value: '15000', onChange: () => undefined }))).toBe('15,000');
    expect(html(createElement(TextField, { label: 'النسبة %', inputMode: 'decimal', value: '1250.5', onChange: () => undefined }))).toBe('1250.5');
    expect(html(createElement(TextField, { label: 'رقم الهاتف', value: '01012345678', onChange: () => undefined }))).toBe('01012345678');
  });

  it('validation runs on the raw value: a grouped display never reaches the schema', () => {
    const received: string[] = [];
    const props = hookProps(true, { value: '', onChange: (e) => received.push(e.target.value) });
    props.onChange!({ target: fakeInput('1,234.50') } as unknown as ChangeEvent<HTMLInputElement>);
    expect(received[0]).toBe('1234.50');
    expect(positiveMoney.safeParse(received[0]).success).toBe(true);
  });
});
