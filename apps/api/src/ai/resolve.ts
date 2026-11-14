/**
 * Resolving the names the user (and the model) used against the signed-in
 * user's own records, read in their Row Level Security scope. Nothing the
 * model sends is ever used as an id: a name either matches exactly one
 * record, several (the user picks), or none (the user is shown the choices).
 *
 * Matching is spelling-tolerant for Arabic (hamza forms, ta marbuta, alef
 * maqsura, diacritics, the article "ال") and knows a few common Latin ↔
 * Arabic wallet names (InstaPay ↔ إنستاباي, cash ↔ كاش …).
 */
import { type IsoDate, type Wallet, computeWalletBalance, type WalletMovementTotals } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { mapRows } from '../lib/rows';
import { movementTotals } from '../repositories/ledger.repo';
import { latinDigits } from './tools';

const DIACRITICS = /[ً-ٰٟـ]/g;
const STOP = new Set(['محفظه', 'محفظة', 'wallet', 'حساب', 'account', 'بطاقه', 'كارت', 'card', 'من', 'في', 'على', 'الى', 'الي', 'تصنيف', 'بند']);

/** Words of a name, spelling-normalized ("المحفظة البنكية" → ["بنكيه"]). */
export function words(s: string): string[] {
  return latinDigits(s)
    .toLowerCase()
    .replace(DIACRITICS, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .split(/[^\p{L}\p{N}]+/u)
    .map((w) => (w.length > 3 && w.startsWith('ال') ? w.slice(2) : w))
    .filter((w) => w && !STOP.has(w));
}
export const normalize = (s: string) => words(s).join('');

/** Common Latin ↔ Arabic spellings of the same wallet. */
const ALIASES: string[][] = [
  ['instapay', 'انستاباي', 'انستا', 'انستاباى'],
  ['vodafonecash', 'فودافونكاش', 'فودافون', 'vodafone'],
  ['cash', 'كاش', 'نقدي', 'نقديه', 'نقدا', 'كاشي'],
  ['bank', 'بنك', 'بنكي', 'بنكيه'],
  ['etisalatcash', 'اتصالاتكاش', 'etisalat'],
  ['orangecash', 'اورانجكاش', 'orange'],
  ['wepay', 'وي', 'we'],
];
function variants(query: string): string[] {
  const n = normalize(query);
  const out = new Set([n]);
  for (const group of ALIASES) if (group.includes(n)) for (const g of group) out.add(g);
  return [...out].filter(Boolean);
}

export type Match<T> = { kind: 'one'; item: T; exact: boolean } | { kind: 'many'; items: T[] } | { kind: 'none' };

/** One record by name: exact (spelling-normalized) first, else a unique partial match. */
export function match<T extends { name: string }>(items: readonly T[], query: string): Match<T> {
  const vs = variants(query);
  if (!vs.length) return { kind: 'none' };
  const exact = items.filter((i) => vs.includes(normalize(i.name)));
  if (exact.length === 1) return { kind: 'one', item: exact[0]!, exact: true };
  if (exact.length > 1) return { kind: 'many', items: exact };
  const partial = items.filter((i) => {
    const n = normalize(i.name);
    return n.length > 0 && vs.some((v) => v.length >= 2 && (n.includes(v) || (v.includes(n) && n.length >= 3)));
  });
  if (partial.length === 1) return { kind: 'one', item: partial[0]!, exact: false };
  if (partial.length > 1) return { kind: 'many', items: partial };
  return { kind: 'none' };
}

// ---------------------------------------------------------------- the user's directory

export interface DirWallet {
  id: number;
  name: string;
  type: string;
  balance: string;
  wallet: Wallet;
}
export interface DirNamed {
  id: number;
  name: string;
}
export interface DirCard extends DirNamed {
  walletId: number;
  status: 'active' | 'disabled' | 'archived';
}
export interface DirSettlement extends DirNamed {
  /** The person — never sent to the AI provider. */
  remaining: string;
  date: IsoDate;
}

export interface Directory {
  /** Active wallets that are not a credit card's ledger. */
  wallets: DirWallet[];
  categories: DirNamed[];
  sources: DirNamed[];
  cards: DirCard[];
  debts: DirSettlement[];
  loans: DirSettlement[];
}

/**
 * What the assistant can name. Its amounts are taken in the account's
 * currency, so only the wallets and cards kept in it are offered (an amount
 * is never recorded on a wallet of another currency by mistake).
 */
export async function loadDirectory(q: Queryable): Promise<Directory> {
  const [wallets, totals, categories, sources, cards, debts, loans] = await Promise.all([
    // Every active wallet except credit cards' ledgers (a linked credit card record — never the wallet type: a
    // "card" wallet without a credit card is an ordinary wallet the assistant can record on).
    q.query<Wallet & { id: number }>(
      `SELECT w.* FROM wallets w WHERE w.status = 'active' AND NOT EXISTS (SELECT 1 FROM credit_cards cc WHERE cc.wallet_id = w.id) AND w.currency = account_currency() ORDER BY w.id`,
    ),
    movementTotals(q),
    q.query<DirNamed>(`SELECT id, name FROM expense_categories WHERE status = 'active' ORDER BY sort_order, id`),
    q.query<DirNamed>(`SELECT id, name FROM income_sources WHERE status = 'active' ORDER BY id`),
    q.query<DirCard & { wallet_id: number }>(
      `SELECT c.id, c.name, c.wallet_id, c.status FROM credit_cards c JOIN wallets w ON w.id = c.wallet_id
        WHERE c.status <> 'archived' AND c.deleted_at IS NULL AND w.currency = account_currency() ORDER BY c.id`,
    ),
    settlements(q, 'debts', 'lender_name', 'debt_repayments', 'debt_id'),
    settlements(q, 'loans', 'borrower_name', 'loan_repayments', 'loan_id'),
  ]);
  const byWallet = new Map<number, WalletMovementTotals>();
  for (const t of totals) {
    const e = byWallet.get(t.walletId) ?? {};
    e[t.kind] = t.total;
    byWallet.set(t.walletId, e);
  }
  const walletRows = mapRows<Wallet>(wallets.rows as unknown as Record<string, unknown>[]);
  return {
    wallets: walletRows.map((w) => ({ id: w.id, name: w.name, type: w.type, wallet: w, balance: computeWalletBalance(w.openingBalance, byWallet.get(w.id) ?? {}).balance })),
    categories: categories.rows,
    sources: sources.rows,
    cards: cards.rows.map((c) => ({ id: c.id, name: c.name, walletId: c.wallet_id, status: c.status })),
    debts,
    loans,
  };
}

async function settlements(q: Queryable, table: string, person: string, repayments: string, fk: string): Promise<DirSettlement[]> {
  const { rows } = await q.query<{ id: number; name: string; remaining: string; date: string }>(
    `SELECT x.id, x.${person} AS name, x.date::text AS date,
            (x.principal - coalesce((SELECT sum(r.amount) FROM ${repayments} r WHERE r.${fk} = x.id), 0))::numeric(14,2)::text AS remaining
       FROM ${table} x WHERE x.status = 'open' ORDER BY x.date, x.id`,
  );
  return rows;
}
