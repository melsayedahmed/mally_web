/**
 * Pagination everywhere: the shared Pager (range "x–y من N", page size 10 / 25 / 50 / 100, "صفحة x من y",
 * first / previous / next / last) and DataTable's client paging. A list that fits the smallest page shows
 * no pager; a long one shows only its current page.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DataTable } from '../src/components/ui/DataTable';
import { PAGE_SIZES, Pager } from '../src/components/ui/Pager';

const noop = () => undefined;

describe('Pager', () => {
  it('shows the range, the total, the page of pages and the page sizes', () => {
    const html = renderToStaticMarkup(createElement(Pager, { total: 230, page: 3, pageSize: 25, onPageChange: noop, onPageSizeChange: noop }));
    expect(html).toContain('51–75 من 230');
    expect(html).toContain('صفحة 3 من 10');
    for (const n of PAGE_SIZES) expect(html).toContain(`<option value="${n}"`);
    expect(html).toContain('aria-label="الصفحة الأولى"');
    expect(html).toContain('aria-label="الصفحة الأخيرة"');
  });

  it('the last page shows the rows left; first / previous are enabled, next / last disabled', () => {
    const html = renderToStaticMarkup(createElement(Pager, { total: 230, page: 10, pageSize: 25, onPageChange: noop }));
    expect(html).toContain('226–230 من 230');
    expect(html).toMatch(/disabled=""[^>]*aria-label="الصفحة التالية"/);
    expect(html).not.toMatch(/disabled=""[^>]*aria-label="الصفحة السابقة"/);
    // No size choice without a handler.
    expect(html).not.toContain('<select');
  });

  it('a page past the end shows the last page; a short list shows nothing', () => {
    expect(renderToStaticMarkup(createElement(Pager, { total: 30, page: 9, pageSize: 10, onPageChange: noop }))).toContain('21–30 من 30');
    expect(renderToStaticMarkup(createElement(Pager, { total: 10, page: 1, pageSize: 10, onPageChange: noop }))).toBe('');
    expect(renderToStaticMarkup(createElement(Pager, { total: 0, page: 1, pageSize: 25, onPageChange: noop }))).toBe('');
  });
});

describe('DataTable paging', () => {
  const rows = Array.from({ length: 57 }, (_, i) => ({ id: i + 1, name: `صف ${i + 1}` }));
  const columns = [{ key: 'name', header: 'الاسم', render: (r: { name: string }) => r.name }];

  it('a long client-side table shows its first page and the pager with the size choice', () => {
    const html = renderToStaticMarkup(createElement(DataTable<{ id: number; name: string }>, { rows, columns, rowKey: (r) => r.id, pageSize: 25 }));
    expect(html).toContain('صف 25<');
    expect(html).not.toContain('صف 26<');
    expect(html).toContain('1–25 من 57');
    expect(html).toContain('صفحة 1 من 3');
    expect(html).toContain('<select');
  });

  it('server mode shows the rows it is given and the server total', () => {
    const html = renderToStaticMarkup(
      createElement(DataTable<{ id: number; name: string }>, {
        rows: rows.slice(50, 57),
        columns,
        rowKey: (r) => r.id,
        server: { total: 57, page: 3, pageSize: 25, sort: { key: 'name', dir: 'asc' }, onSortChange: noop, onPageChange: noop, onPageSizeChange: noop },
      }),
    );
    expect(html).toContain('صف 57<');
    expect(html).toContain('51–57 من 57');
    expect(html).toContain('صفحة 3 من 3');
  });
});
