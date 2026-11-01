/**
 * Global search over the signed-in account's records (see @pfm/shared
 * search.ts). Runs on the account's row-level-security connection, so every
 * table answers with that account's rows only. Text is compared folded (lower
 * case, Arabic letter forms and diacritics alike) on both sides; a query that
 * is a number also matches amounts exactly. A few results per kind, newest
 * first; each with the place in the app it opens.
 */
import { SEARCH_TYPES, type SearchQuery, type SearchResponse, type SearchResult, type SearchType, foldSearchText } from '@pfm/shared';
import type { Queryable } from '../db/client';

/** SQL twin of foldSearchText: lower case, no diacritics or tatweel, one form of alef / ya / ta marbuta / waw. */
const fold = (expr: string) => `translate(regexp_replace(lower(coalesce(${expr}, '')), '[ً-ْٰـ]', '', 'g'), 'أإآٱىةؤئ', 'اااايهوي')`;

interface Spec {
  type: SearchType;
  /** FROM … (joins included); `x` is the record's own table. */
  from: string;
  title: string;
  subtitle: string;
  amount: string;
  currency: string;
  date: string;
  /** Columns searched as text. */
  text: string[];
  /** Column compared with a number typed as the query (null: none). */
  amountColumn: string | null;
}

const NONE = 'NULL::text';

const SPECS: Spec[] = [
  {
    type: 'income',
    from: 'income_transactions x LEFT JOIN income_sources s ON s.id = x.income_source_id LEFT JOIN wallets w ON w.id = x.wallet_id',
    title: `coalesce(nullif(x.description, ''), s.name)`,
    subtitle: `concat_ws(' · ', s.name, w.name)`,
    amount: 'x.amount::text',
    currency: 'w.currency::text',
    date: 'x.date::text',
    text: ['x.description', 'x.notes', 's.name'],
    amountColumn: 'x.amount',
  },
  {
    type: 'expense',
    from: 'expense_transactions x LEFT JOIN expense_categories c ON c.id = x.category_id LEFT JOIN wallets w ON w.id = x.wallet_id',
    title: `coalesce(nullif(x.description, ''), c.name)`,
    subtitle: `concat_ws(' · ', c.name, w.name)`,
    amount: 'x.amount::text',
    currency: 'w.currency::text',
    date: 'x.date::text',
    text: ['x.description', 'x.notes', 'c.name'],
    amountColumn: 'x.amount',
  },
  {
    type: 'transfer',
    from: 'wallet_transfers x JOIN wallets f ON f.id = x.from_wallet_id JOIN wallets tw ON tw.id = x.to_wallet_id',
    title: `concat(f.name, ' ← ', tw.name)`,
    subtitle: `nullif(x.notes, '')`,
    amount: 'x.amount::text',
    currency: 'f.currency::text',
    date: 'x.date::text',
    text: ['x.notes', 'f.name', 'tw.name'],
    amountColumn: 'x.amount',
  },
  {
    type: 'wallet',
    from: 'wallets x',
    title: 'x.name',
    subtitle: `nullif(x.notes, '')`,
    amount: NONE,
    currency: 'x.currency::text',
    date: NONE,
    text: ['x.name', 'x.notes'],
    amountColumn: null,
  },
  {
    type: 'certificate',
    from: 'bank_certificates x LEFT JOIN wallets w ON w.id = x.wallet_id',
    title: `coalesce(nullif(x.name, ''), x.certificate_number)`,
    subtitle: `concat_ws(' · ', x.certificate_number, x.bank_name)`,
    amount: 'x.principal::text',
    currency: 'w.currency::text',
    date: 'x.maturity_date::text',
    text: ['x.certificate_number', 'x.bank_name', 'x.name', 'x.notes'],
    amountColumn: 'x.principal',
  },
  {
    type: 'installment',
    from: 'credit_card_installment_plans x JOIN credit_cards k ON k.id = x.card_id',
    title: 'x.description',
    subtitle: 'k.name',
    amount: 'x.purchase_amount::text',
    currency: NONE,
    date: 'x.purchase_date::text',
    text: ['x.description', 'k.name'],
    amountColumn: 'x.purchase_amount',
  },
  {
    type: 'association',
    from: 'associations x',
    title: 'x.name',
    subtitle: `nullif(x.organizer_name, '')`,
    amount: '(x.installment_amount * x.installments_count)::text',
    currency: NONE,
    date: 'x.start_date::text',
    text: ['x.name', 'x.organizer_name', 'x.notes'],
    amountColumn: 'x.installment_amount',
  },
  {
    type: 'loan',
    from: 'loans x LEFT JOIN wallets w ON w.id = x.wallet_id',
    title: 'x.borrower_name',
    subtitle: `nullif(x.notes, '')`,
    amount: 'x.principal::text',
    currency: 'w.currency::text',
    date: 'x.date::text',
    text: ['x.borrower_name', 'x.notes'],
    amountColumn: 'x.principal',
  },
  {
    type: 'debt',
    from: 'debts x LEFT JOIN wallets w ON w.id = x.wallet_id',
    title: 'x.lender_name',
    subtitle: `nullif(x.notes, '')`,
    amount: 'x.principal::text',
    currency: 'w.currency::text',
    date: 'x.date::text',
    text: ['x.lender_name', 'x.notes'],
    amountColumn: 'x.principal',
  },
  {
    type: 'gold',
    from: 'gold_transactions x LEFT JOIN wallets w ON w.id = x.wallet_id',
    title: `coalesce(nullif(x.description, ''), concat(x.weight_grams::text, ' g'))`,
    subtitle: `nullif(x.notes, '')`,
    amount: 'x.purchase_price::text',
    currency: 'w.currency::text',
    date: 'x.date::text',
    text: ['x.description', 'x.notes'],
    amountColumn: 'x.purchase_price',
  },
  {
    type: 'card',
    from: 'credit_cards x',
    title: 'x.name',
    subtitle: `concat_ws(' · ', nullif(x.issuer, ''), CASE WHEN x.last_four IS NOT NULL THEN '•••• ' || x.last_four END)`,
    amount: 'x.credit_limit::text',
    currency: NONE,
    date: NONE,
    text: ['x.name', 'x.issuer', 'x.last_four', 'x.notes'],
    amountColumn: null,
  },
  {
    type: 'recurring',
    from: 'recurring_transactions x LEFT JOIN wallets w ON w.id = x.wallet_id',
    title: 'x.name',
    subtitle: `nullif(x.notes, '')`,
    amount: 'x.amount::text',
    currency: 'w.currency::text',
    date: 'x.next_date::text',
    text: ['x.name', 'x.notes'],
    amountColumn: 'x.amount',
  },
  {
    type: 'asset',
    from: 'assets x',
    title: 'x.name',
    subtitle: `nullif(x.notes, '')`,
    amount: 'x.current_value::text',
    currency: NONE,
    date: 'x.purchase_date::text',
    text: ['x.name', 'x.notes'],
    amountColumn: null,
  },
  {
    type: 'portfolio',
    from: 'investment_portfolios x',
    title: 'x.name',
    subtitle: `nullif(x.description, '')`,
    amount: NONE,
    currency: 'x.currency::text',
    date: NONE,
    text: ['x.name', 'x.description'],
    amountColumn: null,
  },
  {
    type: 'freelance',
    from: `(SELECT id, name, coalesce(nullif(company, ''), notes) AS sub, NULL::text AS kind, created_at FROM freelance_clients
            UNION ALL
            SELECT id, name, description, 'project', created_at FROM freelance_projects) x`,
    title: 'x.name',
    subtitle: `nullif(x.sub, '')`,
    amount: NONE,
    currency: NONE,
    date: NONE,
    text: ['x.name', 'x.sub'],
    amountColumn: null,
  },
];

/** Results per kind (the newest). */
const PER_TYPE = 8;

function urlOf(type: SearchType, id: number, kind: string | null): string {
  switch (type) {
    case 'income':
      return `/income?open=${id}`;
    case 'expense':
      return `/expenses?open=${id}`;
    case 'transfer':
      return '/transfers';
    case 'wallet':
      return '/wallets';
    case 'certificate':
      return '/certificates';
    case 'installment':
      return `/credit-cards/installments/${id}`;
    case 'association':
      return '/associations';
    case 'loan':
      return '/loans';
    case 'debt':
      return '/debts';
    case 'gold':
      return '/gold';
    case 'card':
      return `/credit-cards/${id}`;
    case 'recurring':
      return '/recurring-transactions';
    case 'asset':
      return '/assets';
    case 'portfolio':
      return `/investments/${id}`;
    case 'freelance':
      return kind === 'project' ? `/freelance/projects/${id}` : `/freelance/clients/${id}`;
  }
}

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export async function search(db: Queryable, input: SearchQuery): Promise<SearchResponse> {
  const wanted = new Set<SearchType>(input.types.length ? input.types : SEARCH_TYPES);
  const specs = SPECS.filter((s) => wanted.has(s.type));
  const pattern = `%${escapeLike(foldSearchText(input.q))}%`;
  const asNumber = /^\d{1,13}(\.\d{1,2})?$/.test(input.q.replace(/,/g, '')) ? input.q.replace(/,/g, '') : null;

  const parts = specs.map((s) => {
    const textMatch = s.text.map((c) => `${fold(c)} LIKE $1`).join(' OR ');
    // Every part names $2 (Postgres refuses a parameter no part uses).
    const amountMatch = ` OR ($2::numeric IS NOT NULL AND ${s.amountColumn ? `${s.amountColumn} = $2::numeric` : 'false'})`;
    const kind = s.type === 'freelance' ? 'x.kind' : 'NULL::text';
    const order = s.date === NONE ? 'x.id DESC' : `${s.date} DESC NULLS LAST, x.id DESC`;
    return `(SELECT '${s.type}'::text AS type, x.id::int AS id, (${s.title})::text AS title, nullif(${s.subtitle}, '')::text AS subtitle,
              ${s.amount} AS amount, ${s.currency} AS currency, ${s.date} AS date, ${kind} AS kind
         FROM ${s.from}
        WHERE (${textMatch})${amountMatch}
        ORDER BY ${order}
        LIMIT ${PER_TYPE})`;
  });
  if (!parts.length) return { query: input.q, results: [] };

  const { rows } = await db.query<Omit<SearchResult, 'url'> & { kind: string | null }>(parts.join('\nUNION ALL\n'), [pattern, asNumber]);
  const order = new Map(SEARCH_TYPES.map((t, i) => [t, i]));
  const results = rows
    .map(({ kind, ...r }) => ({ ...r, title: r.title ?? '', url: urlOf(r.type, r.id, kind) }))
    .sort((a, b) => order.get(a.type)! - order.get(b.type)! || (b.date ?? '').localeCompare(a.date ?? '') || b.id - a.id)
    .slice(0, input.limit);
  return { query: input.q, results };
}
