/**
 * The card's face and its appearance settings: the saved colour drives the
 * face (cards saved before colours existed keep the original violet), ink
 * and accent applied, network / nickname / masked number shown as chosen,
 * a muted face for a card that isn't active; the picker marks the chosen
 * colour, offers a custom colour, and «المظهر الافتراضي» is enabled only
 * when the look differs from the default. Rendered with react-dom/server in Node.
 */
import { CARD_COLOR_PRESETS, cardLook } from '@pfm/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { type AppearanceValues, CardAppearanceFields, firstUnusedColor } from '../src/features/credit-cards/appearance';
import { CardFace, type CardFaceData } from '../src/features/credit-cards/ui';

const base: CardFaceData = { name: 'بطاقة أ', nickname: null, issuer: 'بنك مصر', network: null, lastFour: '4321', color: null, accentColor: null, numberDisplay: 'last_four', status: 'active' };
const face = (extra: Partial<CardFaceData> = {}) => renderToStaticMarkup(createElement(CardFace, { card: { ...base, ...extra } }));

describe('CardFace', () => {
  it('a card saved without a colour shows the original violet face, readable white text and its last four digits', () => {
    const html = face();
    expect(html).toContain('data-card-color="violet"');
    expect(html).toContain('--card-from:#7c3aed');
    expect(html).toContain('--card-to:#1e293b');
    expect(html).toContain('color:#ffffff');
    expect(html).toContain('•••• 4321');
    expect(html).toContain('بنك مصر');
  });

  it('wears its own preset or custom colour, accent, network and nickname', () => {
    const gold = face({ color: 'gold', accentColor: '#fbbf24', network: 'visa', nickname: 'بطاقة السفر' });
    expect(gold).toContain('data-card-color="gold"');
    expect(gold).toContain(`--card-from:${cardLook('gold').stops[0]}`);
    expect(gold).toContain('background:#fbbf24');
    expect(gold).toContain('aria-label="Visa"');
    expect(gold).toContain('VISA');
    expect(gold).toContain('بطاقة السفر');

    const custom = face({ color: '#fdba74' });
    expect(custom).toContain('data-card-color="custom"');
    // A light colour gets dark text.
    expect(custom).toContain('color:#0f172a');
  });

  it('shows the masked number as chosen — never more than four digits', () => {
    expect(face({ numberDisplay: 'grouped' })).toContain('•••• •••• •••• 4321');
    const hidden = face({ numberDisplay: 'hidden' });
    expect(hidden).not.toContain('4321');
    expect(hidden).not.toContain('••••');
    expect(face({ lastFour: null })).toContain('•••• ••••');
  });

  it('a disabled or archived card keeps its colour, muted', () => {
    expect(face({ color: 'red', status: 'archived' })).toMatch(/grayscale-\[70%\]/);
    expect(face({ color: 'red' })).not.toMatch(/grayscale/);
  });
});

describe('appearance settings', () => {
  const values = (extra: Partial<AppearanceValues> = {}): AppearanceValues => ({ nickname: '', network: '', color: '', accentColor: '', numberDisplay: 'last_four', ...extra });
  const fields = (v: AppearanceValues) =>
    renderToStaticMarkup(createElement(CardAppearanceFields, { value: v, face: { name: 'بطاقة أ', issuer: null, lastFour: '4321', status: 'active' }, onChange: () => undefined, errors: {} }));

  it('lists every curated colour as a radio, the default (violet) chosen for a card without a colour, plus a custom colour', () => {
    const html = fields(values());
    const colours = html.slice(html.indexOf('aria-label="لون البطاقة"'), html.indexOf('type="color"'));
    expect(colours.match(/role="radio"/g)).toHaveLength(CARD_COLOR_PRESETS.length);
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1 + 1); // the colour + the number display
    expect(html).toMatch(/aria-checked="true" aria-label="بنفسجي \(الافتراضي\)"/);
    expect(html).toContain('type="color"');
    // Reset is disabled while the look is the default.
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*?المظهر الافتراضي/);
  });

  it('marks the chosen colour, previews it live and allows a reset', () => {
    const html = fields(values({ color: 'emerald', nickname: 'اليومية' }));
    expect(html).toMatch(/aria-checked="true" aria-label="زمردي"/);
    expect(html).toContain('data-card-color="emerald"');
    expect(html).toContain('اليومية');
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>.*?المظهر الافتراضي/);
    const custom = fields(values({ color: '#123456' }));
    expect(custom).toContain('value="#123456"');
    expect(custom).toContain('data-card-color="custom"');
  });

  it('a new card starts on the first colour no other card wears', () => {
    expect(firstUnusedColor([])).toBe('violet');
    expect(firstUnusedColor([{ color: null }])).toBe('blue');
    expect(firstUnusedColor([{ color: null }, { color: 'blue' }, { color: '#123456' }])).toBe('teal');
    expect(firstUnusedColor(CARD_COLOR_PRESETS.map((p) => ({ color: p.key })))).toBe('violet');
  });
});
