/**
 * Empty values and icon tooltips: blank values show "—" while 0, false,
 * amounts, dates, percentages, elements (privacy-masked amounts, badges) and
 * arrays render as before; tables and detail rows use it; icon-only controls
 * get a tooltip from their own name (never one repeating a visible label),
 * placed inside the viewport.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DataTable } from '../src/components/ui/DataTable';
import { EM_DASH, isBlank, orDash } from '../src/lib/display';
import { placeTooltip, tooltipText } from '../src/lib/icon-tooltip';

describe('blank values show a dash', () => {
  it('null, undefined, empty and spaces-only are blank', () => {
    for (const v of [null, undefined, '', '   ', '\n\t']) {
      expect(isBlank(v)).toBe(true);
      expect(orDash(v)).toBe(EM_DASH);
    }
  });

  it('0, false, numbers, amounts, dates and percentages stay as they are', () => {
    for (const v of [0, false, 12.5, '0', '0.00 ج.م', 'EGP 0.00', '2026-11-10', '١٠ نوفمبر', '0%', '—', '•••']) expect(orDash(v)).toBe(v);
  });

  it('elements and arrays keep their own rendering (privacy masks, badges, lists)', () => {
    const masked = createElement('span', { 'data-private': '' }, '•••');
    const list = ['a', 'b'];
    expect(orDash(masked)).toBe(masked);
    expect(orDash(list)).toBe(list);
  });
});

describe('tables', () => {
  const rows = [
    { id: 1, notes: '  ', amount: '0.00', wallet: null as string | null },
    { id: 2, notes: 'غداء', amount: '350.00', wallet: 'كاش' },
  ];
  const html = renderToStaticMarkup(
    createElement(DataTable<(typeof rows)[number]>, {
      rows,
      rowKey: (r) => r.id,
      columns: [
        { key: 'notes', header: 'ملاحظات', render: (r) => r.notes },
        { key: 'amount', header: 'المبلغ', render: (r) => r.amount },
        { key: 'wallet', header: 'المحفظة', render: (r) => r.wallet },
        { key: 'actions', header: '', render: () => null },
      ],
    }),
  );
  const cells = [...html.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]!.replace(/<!--.*?-->/g, ''));

  it('a missing value or relation shows "—"; 0.00 stays', () => {
    expect(cells.slice(0, 3)).toEqual([EM_DASH, '0.00', EM_DASH]);
    expect(cells.slice(4, 7)).toEqual(['غداء', '350.00', 'كاش']);
  });
  it('an action column (no header) stays empty', () => {
    expect(cells[3]).toBe('');
    expect(cells[7]).toBe('');
  });
});

describe('icon tooltips', () => {
  it('an icon-only control is named by its aria-label, else its title', () => {
    expect(tooltipText({ visibleText: '', ariaLabel: 'تعديل', title: 'x' })).toBe('تعديل');
    expect(tooltipText({ visibleText: '  ', title: 'Delete' })).toBe('Delete');
    expect(tooltipText({ visibleText: '3', ariaLabel: 'الإشعارات، 3 غير مقروء' })).toBe('الإشعارات، 3 غير مقروء'); // a count badge isn't a label
    expect(tooltipText({ visibleText: '99+', ariaLabel: 'Notifications' })).toBe('Notifications');
  });

  it('never repeats a visible label; nothing without a name', () => {
    expect(tooltipText({ visibleText: 'حفظ', ariaLabel: 'حفظ' })).toBeNull();
    expect(tooltipText({ visibleText: 'Add an expense', title: 'Add an expense' })).toBeNull();
    expect(tooltipText({ visibleText: '', ariaLabel: ' ', title: '' })).toBeNull();
    expect(tooltipText({ visibleText: '' })).toBeNull();
  });

  const viewport = { width: 390, height: 800 };
  const tip = { width: 120, height: 28 };
  it('above the control, centred; below when there is no room above', () => {
    expect(placeTooltip({ top: 300, left: 100, width: 40, height: 40 }, tip, viewport)).toEqual({ top: 264, left: 60, side: 'top' });
    expect(placeTooltip({ top: 10, left: 100, width: 40, height: 40 }, tip, viewport)).toEqual({ top: 58, left: 60, side: 'bottom' });
  });

  it('kept inside the screen at either edge (RTL end or LTR end)', () => {
    expect(placeTooltip({ top: 300, left: 360, width: 24, height: 24 }, tip, viewport).left).toBe(390 - 120 - 8);
    expect(placeTooltip({ top: 300, left: 2, width: 24, height: 24 }, tip, viewport).left).toBe(8);
  });
});
