/**
 * Skeleton loading (static markup): layout-matched placeholders show only
 * while data is pending, then real content, the error UI or the empty state
 * replace them; a loaded section stays visible while another still loads; a
 * background refetch keeps the data on screen. Skeletons announce one polite
 * "loading" status and hide their shapes from screen readers, use logical
 * (RTL / LTR safe) spacing, and the CSS delays them briefly and stills them
 * under reduced motion. Illustrative data only.
 */
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DataTable } from '../src/components/ui/DataTable';
import {
  EmptyState,
  ErrorState,
  SkeletonCards,
  SkeletonChart,
  SkeletonDetails,
  SkeletonForm,
  SkeletonList,
  SkeletonPage,
  SkeletonTable,
  SkeletonText,
} from '../src/components/ui/States';

const LOADING = 'data-state="loading"';
const count = (html: string, s: string) => html.split(s).length - 1;

type Row = { id: number; name: string; amount: string };
const columns = [
  { key: 'name', header: 'البند', render: (r: Row) => r.name },
  { key: 'amount', header: 'المبلغ', align: 'end' as const, render: (r: Row) => r.amount },
];
const table = (props: { rows: Row[]; loading?: boolean }) =>
  renderToStaticMarkup(createElement(DataTable<Row>, { columns, rowKey: (r: Row) => r.id, empty: createElement(EmptyState, { title: 'لا توجد عمليات بعد' }), ...props }));

describe('tables', () => {
  it('loading: real headers, placeholder rows aligned like the columns, one status', () => {
    const html = table({ rows: [], loading: true });
    expect(html).toContain('البند');
    expect(html).toContain('aria-busy="true"');
    expect(count(html, 'role="status"')).toBe(1);
    expect(html).toContain('ms-auto'); // the amount column's placeholder sits at its end
    expect(html).not.toContain('لا توجد عمليات بعد');
  });

  it('loaded: the rows replace the skeleton', () => {
    const html = table({ rows: [{ id: 1, name: 'بقالة', amount: '350.00' }] });
    expect(html).toContain('بقالة');
    expect(html).not.toContain(LOADING);
    expect(html).not.toContain('aria-busy');
  });

  it('empty: the empty state, not a skeleton', () => {
    const html = table({ rows: [] });
    expect(html).toContain('لا توجد عمليات بعد');
    expect(html).not.toContain(LOADING);
  });
});

/** A page with two sections that load independently, in the app's pattern. */
function Section({ k, title }: { k: string; title: string }) {
  const q = useQuery<string[]>({ queryKey: [k], queryFn: async () => [] });
  return createElement(
    'section',
    { 'data-section': k },
    q.isPending
      ? createElement(SkeletonList, { rows: 3 })
      : q.isError
        ? createElement(ErrorState, { message: 'تعذر تحميل ' + title, onRetry: () => void q.refetch() })
        : q.data.length === 0
          ? createElement(EmptyState, { title: 'لا يوجد ' + title })
          : createElement('ul', null, q.data.map((x) => createElement('li', { key: x }, x))),
  );
}
function page(setup: (qc: QueryClient) => void) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  setup(qc);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement('div', null, createElement(Section, { k: 'a', title: 'المحافظ' }), createElement(Section, { k: 'b', title: 'الأهداف' }))));
}
const section = (html: string, k: string) => html.split(`data-section="${k}"`)[1]!.split('data-section=')[0]!;

describe('query-driven sections', () => {
  it('partial loading: the loaded section stays visible, only the pending one shows a skeleton', () => {
    const html = page((qc) => qc.setQueryData(['a'], ['الكاش', 'البنك']));
    expect(section(html, 'a')).toContain('الكاش');
    expect(section(html, 'a')).not.toContain(LOADING);
    expect(section(html, 'b')).toContain(LOADING);
  });

  it('error replaces the skeleton with the error UI and its retry', () => {
    const html = page((qc) => {
      qc.setQueryData(['a'], ['الكاش']);
      qc.getQueryCache().build(qc, { queryKey: ['b'] }).setState({ status: 'error', error: new Error('x'), fetchStatus: 'idle' });
    });
    expect(section(html, 'b')).toContain('تعذر تحميل الأهداف');
    expect(section(html, 'b')).toContain('إعادة المحاولة');
    expect(html).not.toContain(LOADING);
  });

  it('empty results show the empty state; a background refetch keeps the data on screen', () => {
    const html = page((qc) => {
      qc.setQueryData(['a'], []);
      qc.setQueryData(['b'], ['ادخار']);
      qc.getQueryCache().find({ queryKey: ['b'] })!.setState({ fetchStatus: 'fetching' });
    });
    expect(section(html, 'a')).toContain('لا يوجد المحافظ');
    expect(section(html, 'b')).toContain('ادخار');
    expect(html).not.toContain(LOADING);
  });
});

describe('shapes and accessibility', () => {
  const all = [
    createElement(SkeletonCards, { count: 4, detail: true }),
    createElement(SkeletonTable, { rows: 3, columns: 5 }),
    createElement(SkeletonList, { rows: 3 }),
    createElement(SkeletonChart, { variant: 'bars' }),
    createElement(SkeletonChart, { variant: 'line' }),
    createElement(SkeletonChart, { variant: 'donut' }),
    createElement(SkeletonDetails, {}),
    createElement(SkeletonForm, { fields: 2, toggles: 2 }),
    createElement(SkeletonText, { lines: 3 }),
  ];

  it('each skeleton is one polite status with a spoken label; its shapes are hidden', () => {
    for (const el of all) {
      const html = renderToStaticMarkup(el);
      expect(count(html, 'role="status"')).toBe(1);
      expect(html).toContain('aria-live="polite"');
      expect(html).toContain('جارٍ التحميل…');
      expect(html).toContain('class="skeleton');
      expect(html).not.toMatch(/<(button|a|input)\b|tabindex/); // nothing focusable
    }
  });

  it('a page skeleton nests sections without announcing each one', () => {
    const html = renderToStaticMarkup(createElement(SkeletonPage, { stats: 4, panels: 2, chart: 'bars' }));
    expect(count(html, 'role="status"')).toBe(1);
    expect(count(html, 'جارٍ التحميل…')).toBe(1);
  });

  it('shapes differ by content: a table has a header row and columns; a chart has bars; a donut has a legend', () => {
    const tableHtml = renderToStaticMarkup(createElement(SkeletonTable, { rows: 3, columns: 5 }));
    expect(tableHtml).toContain('hidden sm:flex'); // later columns hidden on phones, like real tables
    expect(count(renderToStaticMarkup(createElement(SkeletonChart, { variant: 'bars' })), 'rounded-t-md')).toBe(12);
    expect(renderToStaticMarkup(createElement(SkeletonChart, { variant: 'donut' }))).toContain('rounded-full border-[18px]');
  });

  it('RTL / LTR: only logical spacing and alignment, no left / right classes', () => {
    for (const el of [...all, createElement(SkeletonPage, {})]) {
      expect(renderToStaticMarkup(el)).not.toMatch(/\b(ml|mr|pl|pr|left|right|text-left|text-right)-/);
    }
  });
});

describe('animation CSS', () => {
  const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
  it('shimmers after a short delay (no flash for fast data) and stays still under reduced motion', () => {
    expect(css).toMatch(/\.skeleton \{[^}]*skeleton-appear 200ms ease-out 150ms both/);
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(reduced).toMatch(/\.skeleton \{\s*background-image: none !important;/);
  });
});
