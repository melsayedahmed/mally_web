/**
 * Salary planner UI: the choice chips are an accessible radio group, the
 * page keeps planned and actual apart and is laid out for phones and
 * desktops (in a real browser it is also checked at 390px / 1366px, RTL,
 * light and dark against the running app).
 */
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Segmented } from '../src/features/payday/forms';

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');

describe('salary planner UI', () => {
  it('frequency choices are a labelled radio group with one checked option', () => {
    const html = renderToStaticMarkup(
      createElement(Segmented<'monthly' | 'weekly'>, {
        label: 'عدد مرات القبض',
        value: 'weekly',
        onChange: () => {},
        options: [
          { value: 'monthly', label: 'مرة في الشهر' },
          { value: 'weekly', label: 'كل أسبوع' },
        ],
      }),
    );
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('aria-label="عدد مرات القبض"');
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-checked="true"[^>]*>كل أسبوع/);
  });

  it('the page separates estimates from recorded figures and scrolls payments inside their card', () => {
    const page = src('pages/PaydayPage.tsx');
    expect(page).toContain('الخطة (تقديرية)');
    expect(page).toContain('الفعلي (عمليات مسجلة)');
    expect(page).toContain('ليس إجمالي رصيد محافظك');
    // Payment tabs scroll horizontally inside the card (no page overflow at 390px); two columns from lg.
    expect(page).toMatch(/role="tablist"[^>]*overflow-x-auto/);
    expect(page).toContain('lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]');
  });

  it('actions go through the salary API (which uses the existing transaction services), not direct transaction calls', () => {
    const actions = src('features/payday/actions.tsx');
    expect(actions).not.toMatch(/api\.(post|put|patch)\(['`]\/(income|expenses|transfers)/);
    expect(src('features/payday/hooks.ts')).toContain("'/salary/plan'");
  });
});
