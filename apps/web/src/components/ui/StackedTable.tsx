/**
 * Phones and tablets: a hand-written table shown as a stack of cards, one per row —
 * the first cell is the card's title and every other cell carries its column header
 * as a small label above it. The table, its cells, buttons and data are unchanged
 * (the layout is CSS in index.css, under 1024px only); this wrapper copies each
 * column's header text onto its cells (data-label), keeping it current as rows
 * change. On the desktop it is the plain wrapper it replaces.
 */
import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { cn } from '../../lib/cn';

function label(root: HTMLElement) {
  for (const table of Array.from(root.querySelectorAll('table'))) {
    const heads = Array.from(table.querySelectorAll<HTMLTableCellElement>(':scope > thead > tr:last-child > th'));
    // Header text by column index (a header spanning columns labels each of them).
    const names: string[] = [];
    for (const th of heads) for (let i = 0; i < th.colSpan; i++) names.push((th.textContent ?? '').trim());
    for (const tr of Array.from(table.querySelectorAll<HTMLTableRowElement>(':scope > tbody > tr, :scope > tfoot > tr'))) {
      let col = 0;
      for (const cell of Array.from(tr.cells)) {
        const name = names[col] ?? '';
        if (cell.dataset.label !== name) {
          if (name) cell.dataset.label = name;
          else delete cell.dataset.label;
        }
        col += cell.colSpan;
      }
    }
  }
}

export function StackedTable({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    label(el);
    // Rows and headers change with the data (paging, filters, a benchmark column…).
    const mo = new MutationObserver(() => label(el));
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    return () => mo.disconnect();
  }, []);
  return (
    <div ref={ref} className={cn('stacked-table', className)}>
      {children}
    </div>
  );
}
