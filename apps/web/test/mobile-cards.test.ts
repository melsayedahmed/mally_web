/** Phones and tablets: tables become cards — DataTable's column cards, the card list of hand-written tables, and the stacked-table pattern. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CardList, type Column, DataTable, Pairs, cardFromColumns } from '../src/components/ui/DataTable';
import { StackedTable } from '../src/components/ui/StackedTable';

interface Row {
  id: number;
  name: string;
  amount: string;
  status: string;
  note: string;
}
const rows: Row[] = [
  { id: 1, name: 'Alpha', amount: '100.00', status: 'open', note: 'first' },
  { id: 2, name: 'Beta', amount: '250.00', status: 'closed', note: 'second' },
];
const columns: Column<Row>[] = [
  { key: 'name', header: 'Name', sortValue: (r) => r.name, render: (r) => h('b', null, r.name) },
  { key: 'amount', header: 'Amount', align: 'end', sortValue: (r) => Number(r.amount), render: (r) => `${r.amount} EGP` },
  { key: 'status', header: 'Status', render: (r) => `status:${r.status}` },
  { key: 'note', header: 'Note', render: (r) => `note:${r.note}` },
  { key: 'actions', header: '', render: (r) => h('button', { type: 'button', 'aria-label': `Edit ${r.name}` }, 'Edit') },
];

describe('cardFromColumns', () => {
  it('uses the chosen columns for title and figure, the other headed columns as pairs, the header-less one as actions', () => {
    const card = cardFromColumns(columns, { title: 'name', value: 'amount' });
    const html = renderToStaticMarkup(h(CardList<Row>, { card, rows, rowKey: (r) => r.id }));
    expect(html).toContain('<b>Alpha</b>');
    expect(html).toContain('250.00 EGP');
    // Pairs: header as the label, the column's own renderer as the value.
    expect(html).toMatch(/<dt[^>]*>Status<\/dt><dd[^>]*>status:open<\/dd>/);
    expect(html).toMatch(/<dt[^>]*>Note<\/dt><dd[^>]*>note:second<\/dd>/);
    // The title and figure columns are not repeated as pairs.
    expect(html).not.toMatch(/<dt[^>]*>Name<\/dt>/);
    expect(html).not.toMatch(/<dt[^>]*>Amount<\/dt>/);
    // Row buttons sit under each card.
    expect(html.match(/aria-label="Edit (Alpha|Beta)"/g)).toHaveLength(2);
  });

  it('skips columns on request and puts a subtitle column under the title', () => {
    const card = cardFromColumns(columns, { title: 'name', subtitle: 'note', skip: ['status'] });
    const html = renderToStaticMarkup(h(CardList<Row>, { card, rows, rowKey: (r) => r.id }));
    expect(html).toContain('note:first');
    expect(html).not.toContain('status:open');
    expect(html).not.toMatch(/<dt[^>]*>Note<\/dt>/);
  });

  it('a card that opens its row is one button, with its actions outside it', () => {
    const card = cardFromColumns(columns, { title: 'name', value: 'amount' });
    const html = renderToStaticMarkup(h(CardList<Row>, { card, rows, rowKey: (r) => r.id, onRowClick: () => undefined, label: 'Records' }));
    expect(html).toContain('aria-label="Records"');
    // No button nested in a button: each card button closes before its actions.
    for (const li of html.split('<li').slice(1)) {
      const open = li.indexOf('<button type="button" class="flex min-h-[60px]');
      const close = li.indexOf('</button>', open);
      expect(open).toBeGreaterThanOrEqual(0);
      expect(li.slice(open + 1, close)).not.toContain('<button');
    }
  });
});

describe('DataTable on a phone', () => {
  it('shows the cards (with a sort control) instead of the table when a page opts in', () => {
    // Rendered outside a browser, the screen counts as a phone.
    const html = renderToStaticMarkup(h(DataTable<Row>, { rows, columns, rowKey: (r) => r.id, mobile: cardFromColumns(columns, { title: 'name', value: 'amount' }) }));
    expect(html).not.toContain('<table');
    expect(html).toContain('ترتيب حسب');
    expect(html).toContain('<b>Beta</b>');
  });

  it('keeps the table when a page does not opt in', () => {
    const html = renderToStaticMarkup(h(DataTable<Row>, { rows, columns, rowKey: (r) => r.id }));
    expect(html).toContain('<table');
  });
});

describe('Pairs', () => {
  it('shows a dash for a missing value', () => {
    const html = renderToStaticMarkup(h(Pairs, { items: [['Label', null], ['Other', 'x']] }));
    expect(html).toMatch(/<dt[^>]*>Label<\/dt><dd[^>]*>—<\/dd>/);
    expect(html).toContain('>x<');
  });
});

describe('StackedTable', () => {
  it('wraps the table unchanged, keeping the wrapper classes for the desktop', () => {
    const table = h('table', null, h('thead', null, h('tr', null, h('th', null, 'A'))), h('tbody', null, h('tr', null, h('td', null, '1'))));
    const html = renderToStaticMarkup(h(StackedTable, { className: 'relative overflow-x-auto' }, table));
    expect(html).toBe('<div class="stacked-table relative overflow-x-auto"><table><thead><tr><th>A</th></tr></thead><tbody><tr><td>1</td></tr></tbody></table></div>');
  });

  it('stacks only under the desktop breakpoint, and keeps the header row for screen readers', () => {
    const css = readFileSync(join(__dirname, '../src/index.css'), 'utf8');
    const block = css.slice(css.indexOf('@media (max-width: 1023.98px)'));
    expect(block).toContain('.stacked-table thead');
    expect(block).toContain('clip-path: inset(50%)');
    expect(block).toContain('content: attr(data-label)');
    // Nothing outside that media query styles the stacked table.
    expect(css.slice(0, css.indexOf('@media (max-width: 1023.98px)'))).not.toContain('.stacked-table');
  });
});
