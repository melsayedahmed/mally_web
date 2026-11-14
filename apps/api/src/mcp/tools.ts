/**
 * The tools of the remote MCP server — every one a thin layer over the app's
 * own services, run in the caller's Row Level Security scope (runAsTenant),
 * so a tool can only ever see and change the authenticated account's data.
 *
 * - Read tools (readOnlyHint): wallets, transactions, summaries, budgets,
 *   financial reports, obligations, investments, assets.
 * - Write tools, only for a connection allowed to write: `prepare_*` reads
 *   the client's (untrusted) arguments with the in-app assistant's planner —
 *   names resolved inside the account's own records, the app's own Zod
 *   schemas, a preview worked out by the server — and stores a pending
 *   action; nothing changes until `confirm_action` runs it, once, before it
 *   expires, through the same services, rules, fees and transactions as the
 *   app's forms. No tool takes a user id, and ids never come from the client.
 */
import {
  type AiActionTool,
  FinancialRuleError,
  type IsoDate,
  MCP_ACTION_TTL_MINUTES,
  Money,
  isCardWallet,
  budgetSetSchema,
  expenseListQuerySchema,
  formatMoney,
  incomeListQuerySchema,
  installmentPlansQuerySchema,
  isValidIsoDate,
  translateText,
} from '@pfm/shared';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { type ActionPayload, execute, plan, query } from '../ai/actions';
import { type Directory, loadDirectory, match } from '../ai/resolve';
import type { Database, Queryable } from '../db/client';
import { runAsTenant } from '../db/tenant';
import { HttpError } from '../lib/errors';
import type { MarketData } from '../market-data/provider';
import { overview as assetsOverview } from '../services/assets.service';
import { getMonthlyBudget, setCategoryBudget } from '../services/budget.service';
import { listPlans } from '../services/credit-card-installments.service';
import { listExpenses, getExpenseSummary } from '../services/expense.service';
import { getFinancialReportsFor } from '../services/financial-reports.service';
import { getIncomeSummary, listIncome } from '../services/income.service';
import { getOverview as investmentsOverview } from '../services/investments.service';
import { getAnnualReport } from '../services/reporting.service';
import { listWalletsWithBalances } from '../services/wallet.service';
import type { McpCaller } from './auth';
import {
  INVESTMENT_PENDING_TOOLS,
  type InvestmentPending,
  type ToolKit,
  afterPrice,
  executeInvestment,
  registerInvestmentReadTools,
  registerInvestmentWriteTools,
} from './investment-tools';

export interface ToolContext {
  db: Database;
  caller: McpCaller;
  market: MarketData;
  today: () => IsoDate;
  /** Called before each write step (rate limit); throws to refuse. */
  beforeWrite: () => Promise<void>;
  /** A write was confirmed (security log: tool name only). */
  onWrite: (tool: string, outcome: 'executed' | 'failed') => Promise<void>;
}

/** A tool's answer: the data as JSON text (and structured, for clients that read it). */
const ok = (data: Record<string, unknown>): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 1) }], structuredContent: data });
const fail = (message: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text: message }] });

/** What a rule, validation or not-found error says, in the account's language; anything else is generic (never a stack or SQL). */
function errorText(err: unknown): string {
  if (err instanceof FinancialRuleError || err instanceof HttpError) return translateText(err.message);
  if (err instanceof z.ZodError) return translateText(err.issues[0]?.message ?? 'بيانات غير صالحة');
  return translateText('تعذر تنفيذ الطلب. حاول مرة أخرى.');
}

/** Run `fn` as the caller (one transaction, the caller's data scope and language). */
async function asCaller(ctx: ToolContext, fn: (q: Database) => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await runAsTenant(ctx.db, ctx.caller.userId, fn);
  } catch (err) {
    return fail(errorText(err));
  }
}

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const PREPARE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const CONFIRM = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

const date = z.string().refine(isValidIsoDate, { message: 'Use YYYY-MM-DD' });
const yearArg = z.number().int().min(2000).max(2100);
const monthArg = z.number().int().min(1).max(12);
const amountArg = z.union([z.string().max(40), z.number()]).describe('The amount as the user said it, e.g. "350" or 1500.5 (in the account currency).');
const name = (what: string) => z.string().max(100).describe(`${what} — by name, as it appears in the app.`);

function periodOf(ctx: ToolContext, year?: number, month?: number) {
  const t = ctx.today();
  return { year: year ?? Number(t.slice(0, 4)), month: month ?? Number(t.slice(5, 7)) };
}

/** One record by name, or an error listing the choices. */
function byName<T extends { id: number; name: string }>(items: readonly T[], q: string, what: string): T {
  const m = match(items, q);
  if (m.kind === 'one') return m.item;
  const options = (m.kind === 'many' ? m.items : items).map((i) => i.name).slice(0, 30).join('، ');
  throw new FinancialRuleError('INVALID_INPUT', m.kind === 'many' ? `أكثر من ${what} يطابق «${q}»: ${options}` : `لا يوجد ${what} باسم «${q}». المتاح: ${options}`);
}

// ======================================================================= read tools

function registerReadTools(server: McpServer, ctx: ToolContext) {
  server.registerTool(
    'list_wallets',
    {
      title: 'Wallets and balances',
      description: "List the user's wallets (cash, bank, e-wallets, credit cards' ledgers) with each one's currency and current balance, and the total per currency (amounts in different currencies are never added together).",
      inputSchema: { include_archived: z.boolean().optional().describe('Also list archived wallets.') },
      annotations: READ,
    },
    ({ include_archived }) =>
      asCaller(ctx, async (q) => {
        const wallets = await listWalletsWithBalances(q, include_archived ? {} : { status: 'active' });
        const totals = new Map<string, Money>();
        for (const w of wallets) if (!isCardWallet(w)) totals.set(w.currency, (totals.get(w.currency) ?? Money.zero()).plus(w.balance.balance));
        return ok({
          wallets: wallets.map((w) => ({ name: w.name, type: w.type, creditCard: isCardWallet(w), currency: w.currency, balance: w.balance.balance, status: w.status, savings: w.isSavings })),
          totalsByCurrency: [...totals].map(([currency, total]) => ({ currency, total: total.toString() })),
          note: 'Credit-card ledgers (creditCard: true — a linked credit card, whatever the wallet type) show what is owed as a negative balance and are not part of the totals.',
        });
      }),
  );

  server.registerTool(
    'search_transactions',
    {
      title: 'Search income and expenses',
      description: 'Search the user\'s income or expenses by date range, category (expenses) or income source (income), wallet and text. Returns one page of transactions (newest first) and the totals per currency of everything matching.',
      inputSchema: {
        type: z.enum(['expense', 'income']).describe('expense or income'),
        from: date.optional().describe('First date, YYYY-MM-DD.'),
        to: date.optional().describe('Last date, YYYY-MM-DD.'),
        category: name('Expense category (expenses only)').optional(),
        source: name('Income source (income only)').optional(),
        wallet: name('Wallet').optional(),
        text: z.string().max(100).optional().describe('Words in the description or notes.'),
        page: z.number().int().min(1).max(1000).optional(),
        page_size: z.number().int().min(1).max(50).optional().describe('At most 50 (default 20).'),
      },
      annotations: READ,
    },
    (a) =>
      asCaller(ctx, async (q) => {
        const { rows: wallets } = await q.query<{ id: number; name: string }>(`SELECT id, name FROM wallets WHERE status <> 'archived' ORDER BY id`);
        const walletId = a.wallet ? byName(wallets, a.wallet, 'محفظة').id : undefined;
        const base = { from: a.from, to: a.to, walletId, search: a.text, page: a.page ?? 1, pageSize: a.page_size ?? 20 };
        if (a.type === 'expense') {
          const { rows: cats } = await q.query<{ id: number; name: string }>('SELECT id, name FROM expense_categories ORDER BY id');
          const categoryId = a.category ? byName(cats, a.category, 'تصنيف').id : undefined;
          const r = await listExpenses(q, expenseListQuerySchema.parse({ ...base, categoryId }));
          return ok({
            type: 'expense',
            total: r.total,
            page: r.page,
            pageSize: r.pageSize,
            totalsByCurrency: r.totals,
            items: r.items.map((e) => ({ date: e.date, amount: e.amount, currency: e.currency, fee: e.feeAmount, category: e.categoryName, wallet: e.walletName, description: e.description, notes: e.notes })),
          });
        }
        const { rows: sources } = await q.query<{ id: number; name: string }>('SELECT id, name FROM income_sources ORDER BY id');
        const incomeSourceId = a.source ? byName(sources, a.source, 'مصدر دخل').id : undefined;
        const r = await listIncome(q, incomeListQuerySchema.parse({ ...base, incomeSourceId }));
        return ok({
          type: 'income',
          total: r.total,
          page: r.page,
          pageSize: r.pageSize,
          totalsByCurrency: r.totals,
          items: r.items.map((i) => ({ date: i.date, amount: i.amount, currency: i.currency, source: i.incomeSourceName, wallet: i.walletName, description: i.description, notes: i.notes })),
        });
      }),
  );

  server.registerTool(
    'get_spending_summary',
    {
      title: 'Monthly or yearly summary',
      description: "Summarize a month (income and expenses by category and source) or a year (month by month), in the account's currency.",
      inputSchema: {
        period: z.enum(['month', 'year']),
        year: yearArg.optional().describe('Default: this year.'),
        month: monthArg.optional().describe('For a month summary; default: this month.'),
      },
      annotations: READ,
    },
    ({ period, year, month }) =>
      asCaller(ctx, async (q) => {
        if (period === 'year') return ok({ period: 'year', ...(await getAnnualReport(q, year ?? periodOf(ctx).year)) });
        const p = periodOf(ctx, year, month);
        const [income, expenses] = await Promise.all([getIncomeSummary(q, p), getExpenseSummary(q, p)]);
        return ok({ period: 'month', year: p.year, month: p.month, income, expenses });
      }),
  );

  server.registerTool(
    'get_budgets',
    {
      title: 'Budgets',
      description: 'The monthly budget: for each expense category, the budget, the amount spent and what is left, with the totals.',
      inputSchema: { year: yearArg.optional(), month: monthArg.optional() },
      annotations: READ,
    },
    ({ year, month }) => asCaller(ctx, async (q) => ok({ ...(await getMonthlyBudget(q, periodOf(ctx, year, month))) })),
  );

  server.registerTool(
    'get_financial_report',
    {
      title: 'Financial report',
      description: 'The financial report of a month or a year: real consumption, expenses by nature, true cash flow, corrected savings rate and financing costs, compared with the previous period.',
      inputSchema: { year: yearArg.optional(), month: monthArg.optional().describe('Leave out for the whole year.') },
      annotations: READ,
    },
    ({ year, month }) =>
      asCaller(ctx, async (q) => {
        const p = periodOf(ctx, year, month);
        return ok({ ...(await getFinancialReportsFor(q, p, month === undefined && year !== undefined ? 'year' : 'month')) });
      }),
  );

  server.registerTool(
    'list_obligations',
    {
      title: 'Upcoming installments and debts',
      description: 'What is coming due: credit-card payments, card installment plans, debts with a due date, and every open debt and loan (amounts left, without names).',
      inputSchema: { days: z.number().int().min(1).max(90).optional().describe('How many days ahead (default 30).') },
      annotations: READ,
    },
    ({ days }) =>
      asCaller(ctx, async (q) => {
        const dir = await loadDirectory(q);
        const today = ctx.today();
        const [upcoming, debts, plans] = await Promise.all([
          query(q, 'get_upcoming_obligations', { days: days ?? 30 }, dir, today),
          query(q, 'get_debts_and_loans', {}, dir, today),
          listPlans(q, installmentPlansQuerySchema.parse({ status: 'open' }), today),
        ]);
        return ok({
          ...upcoming,
          ...debts,
          installmentPlans: {
            totals: plans.totals,
            plans: plans.plans.map((p) => ({ description: p.description, card: p.cardName, currency: p.currency, remaining: p.remaining, overdue: p.overdue, installmentsPaid: p.installmentsPaid, installmentsTotal: p.installmentsTotal, next: p.next, status: p.status })),
          },
        });
      }),
  );

  server.registerTool(
    'get_investments',
    {
      title: 'Investments',
      description: "The user's investments: portfolios and holdings at their latest recorded prices, cost, gains and allocation.",
      inputSchema: {},
      annotations: READ,
    },
    () => asCaller(ctx, async (q) => ok({ ...(await investmentsOverview(q, ctx.market, ctx.today())) })),
  );

  server.registerTool(
    'get_assets',
    {
      title: 'Assets',
      description: "The user's assets and property (real estate, vehicles…): value at the user's ownership share from the recorded valuations, cost and gain.",
      inputSchema: {},
      annotations: READ,
    },
    () => asCaller(ctx, async (q) => ok({ ...(await assetsOverview(q, ctx.today())) })),
  );
}

// ======================================================================= write tools (prepare → confirm)

/** The write rate limit, checked before the caller's transaction opens (it uses the API's own connection); a refusal is the tool's answer. */
async function writeAllowed(ctx: ToolContext): Promise<CallToolResult | null> {
  try {
    await ctx.beforeWrite();
    return null;
  } catch (err) {
    return fail(err instanceof HttpError ? translateText(err.message) : errorText(err));
  }
}

type Pending = { tool: 'set_budget'; categoryId: number; input: ReturnType<typeof budgetSetSchema.parse> } | InvestmentPending | ActionPayload;
const isInvestment = (p: Pending): p is InvestmentPending => INVESTMENT_PENDING_TOOLS.has(p.tool);

async function savePending(q: Queryable, ctx: ToolContext, tool: string, payload: Pending, preview: Record<string, unknown>) {
  const id = randomUUID();
  const { rows } = await q.query<{ expires_at: Date }>(
    `INSERT INTO mcp_pending_actions (id, connection_id, tool, payload, preview, expires_at)
     VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, now() + make_interval(mins => $6)) RETURNING expires_at`,
    [id, ctx.caller.connectionId, tool, JSON.stringify(payload), JSON.stringify(preview), MCP_ACTION_TTL_MINUTES],
  );
  return ok({
    status: 'needs_confirmation',
    confirmation_id: id,
    expires_at: new Date(rows[0]!.expires_at).toISOString(),
    preview,
    next_step: 'Nothing has been saved yet. Show this preview to the user and call confirm_action with this confirmation_id ONLY after the user explicitly approves it; otherwise call cancel_action.',
  });
}

const ACTION_TOOLS: { name: string; tool: AiActionTool; title: string; description: string; input: Record<string, z.ZodType> }[] = [
  {
    name: 'prepare_expense',
    tool: 'record_expense',
    title: 'Prepare an expense',
    description: 'Prepare recording an expense paid from one of the user\'s wallets (not a credit card). Returns a preview; nothing is saved until confirm_action.',
    input: { amount: amountArg, category: name('Expense category').optional(), wallet: name('Wallet it was paid from').optional(), date: date.optional().describe('YYYY-MM-DD; default today.'), description: z.string().max(200).optional(), apply_fee: z.boolean().optional().describe('false only if the user asked to skip the wallet fee.') },
  },
  {
    name: 'prepare_income',
    tool: 'record_income',
    title: 'Prepare an income',
    description: 'Prepare recording income received into one of the user\'s wallets. Returns a preview; nothing is saved until confirm_action.',
    input: { amount: amountArg, source: name('Income source').optional(), wallet: name('Wallet it was received in').optional(), date: date.optional(), description: z.string().max(200).optional() },
  },
  {
    name: 'prepare_transfer',
    tool: 'transfer_money',
    title: 'Prepare a transfer',
    description: 'Prepare a transfer between two of the user\'s wallets in the account currency (not income or expense). Returns a preview with any fee; nothing is saved until confirm_action.',
    input: { amount: amountArg, from_wallet: name('Source wallet').optional(), to_wallet: name('Destination wallet').optional(), date: date.optional(), notes: z.string().max(200).optional(), apply_fee: z.boolean().optional() },
  },
  {
    name: 'prepare_debt',
    tool: 'record_debt',
    title: 'Prepare a debt',
    description: 'Prepare recording money the user borrowed from someone.',
    input: { amount: amountArg, person: z.string().max(100).describe('Who lent the money.'), wallet: name('Wallet the money went into').optional(), no_wallet: z.boolean().optional().describe('true if the money did not go into any wallet.'), date: date.optional(), due_date: date.optional() },
  },
  {
    name: 'prepare_loan',
    tool: 'record_loan',
    title: 'Prepare a loan given',
    description: 'Prepare recording money the user lent to someone.',
    input: { amount: amountArg, person: z.string().max(100).describe('Who received the loan.'), wallet: name('Wallet the money left').optional(), no_wallet: z.boolean().optional(), date: date.optional(), due_date: date.optional() },
  },
  {
    name: 'prepare_debt_repayment',
    tool: 'record_debt_repayment',
    title: 'Prepare a debt repayment',
    description: 'Prepare a payment the user made towards one of their open debts.',
    input: { amount: amountArg, person: z.string().max(100).optional().describe('The lender, to pick the debt.'), wallet: name('Wallet it was paid from').optional(), date: date.optional() },
  },
  {
    name: 'prepare_loan_repayment',
    tool: 'record_loan_repayment',
    title: 'Prepare a loan repayment received',
    description: 'Prepare an amount someone paid back to the user on a loan the user gave.',
    input: { amount: amountArg, person: z.string().max(100).optional(), wallet: name('Wallet it was received in').optional(), date: date.optional() },
  },
  {
    name: 'prepare_card_purchase',
    tool: 'record_card_purchase',
    title: 'Prepare a credit-card purchase',
    description: 'Prepare a purchase made with one of the user\'s credit cards (charged to the card).',
    input: { amount: amountArg, card: name('Credit card').optional(), category: name('Expense category').optional(), date: date.optional(), description: z.string().max(200).optional() },
  },
  {
    name: 'prepare_card_repayment',
    tool: 'record_card_repayment',
    title: 'Prepare a credit-card payment',
    description: 'Prepare paying an amount on one of the user\'s credit cards from a wallet.',
    input: { amount: amountArg, card: name('Credit card').optional(), wallet: name('Wallet it is paid from').optional(), date: date.optional() },
  },
];

function registerWriteTools(server: McpServer, ctx: ToolContext) {
  for (const t of ACTION_TOOLS) {
    server.registerTool(t.name, { title: t.title, description: `${t.description} Amounts are in the account currency.`, inputSchema: t.input, annotations: PREPARE }, async (args: Record<string, unknown>) => {
      const limited = await writeAllowed(ctx);
      if (limited) return limited;
      return asCaller(ctx, async (q) => {
        const dir: Directory = await loadDirectory(q);
        const p = await plan(q, t.tool, args, dir, ctx.today());
        if (p.type === 'clarify') {
          return ok({ status: 'needs_more_information', question: p.text, ...(p.meta?.type === 'clarify' ? { field: p.meta.field, options: p.meta.options } : {}) });
        }
        return savePending(q, ctx, t.name, p.payload, { ...p.preview });
      });
    });
  }

  server.registerTool(
    'prepare_budget',
    {
      title: 'Prepare a budget change',
      description: "Prepare setting (or removing) an expense category's budget — for one month, or the category's default monthly budget. Returns a preview; nothing changes until confirm_action.",
      inputSchema: {
        category: name('Expense category'),
        amount: z.union([z.string().max(40), z.number(), z.null()]).describe('The new budget, or null to remove a month\'s budget.'),
        scope: z.enum(['month', 'default']).optional().describe('month (default) or the default for every month.'),
        year: yearArg.optional(),
        month: monthArg.optional(),
      },
      annotations: PREPARE,
    },
    async (a) => {
      const limited = await writeAllowed(ctx);
      if (limited) return limited;
      return asCaller(ctx, async (q) => {
        const { rows: cats } = await q.query<{ id: number; name: string }>(`SELECT id, name FROM expense_categories WHERE status = 'active' ORDER BY id`);
        const category = byName(cats, a.category, 'تصنيف');
        const p = periodOf(ctx, a.year, a.month);
        const input = budgetSetSchema.parse({ year: p.year, month: p.month, scope: a.scope ?? 'month', amount: a.amount === null ? null : String(a.amount) });
        const current = (await getMonthlyBudget(q, p)).lines.find((l) => l.categoryId === category.id);
        const preview = {
          title: input.scope === 'default' ? 'الميزانية الافتراضية للتصنيف' : `ميزانية ${p.year}-${String(p.month).padStart(2, '0')}`,
          category: category.name,
          scope: input.scope,
          current: current?.budget ?? null,
          new: input.amount,
          spentThisMonth: current?.actual ?? '0.00',
          text: `${category.name}: ${current?.budget ? formatMoney(current.budget) : '—'} → ${input.amount === null ? '—' : formatMoney(input.amount)}`,
        };
        return savePending(q, ctx, 'prepare_budget', { tool: 'set_budget', categoryId: category.id, input }, preview);
      });
    },
  );

  server.registerTool(
    'confirm_action',
    {
      title: 'Confirm a prepared action',
      description: 'Execute an action prepared by a prepare_* tool, once, after the user has seen its preview and explicitly approved it. The app checks every rule again when it runs.',
      inputSchema: { confirmation_id: z.uuid().describe('The confirmation_id returned by the prepare tool.') },
      annotations: CONFIRM,
    },
    ({ confirmation_id }) => decide(ctx, confirmation_id, true),
  );

  server.registerTool(
    'cancel_action',
    {
      title: 'Cancel a prepared action',
      description: 'Discard an action prepared by a prepare_* tool (nothing was saved).',
      inputSchema: { confirmation_id: z.uuid() },
      annotations: { ...CONFIRM, destructiveHint: false },
    },
    ({ confirmation_id }) => decide(ctx, confirmation_id, false),
  );
}

/**
 * Confirm or cancel a pending action of this connection. Under a row lock, a
 * pending, unexpired action runs once through the app's services in a
 * savepoint; a failure is recorded and nothing it did is kept. A second
 * confirmation returns the first outcome.
 */
async function decide(ctx: ToolContext, id: string, confirm: boolean): Promise<CallToolResult> {
  if (confirm) {
    const limited = await writeAllowed(ctx);
    if (limited) return limited;
  }
  let ran: { tool: string; outcome: 'executed' | 'failed' } | null = null;
  const result = await asCaller(ctx, async (q) => {
    const { rows } = await q.query<{ tool: string; payload: Pending; status: string; expired: boolean; result: Record<string, unknown> | null; error: string | null }>(
      'SELECT tool, payload, status, expires_at <= now() AS expired, result, error FROM mcp_pending_actions WHERE id = $1 AND connection_id = $2 FOR UPDATE',
      [id, ctx.caller.connectionId],
    );
    const row = rows[0];
    if (!row) return fail(translateText('العملية غير موجودة — جهّزها من جديد'));
    if (row.status === 'executed') return ok({ status: 'executed', already: true, ...(row.result ?? {}) });
    if (row.status === 'cancelled') return fail(translateText('ألغيت هذه العملية من قبل'));
    if (row.status === 'failed') return fail(row.error ?? translateText('تعذر تنفيذ هذه العملية من قبل — جهّزها من جديد'));
    if (!confirm) {
      await q.query(`UPDATE mcp_pending_actions SET status = 'cancelled', decided_at = now() WHERE id = $1`, [id]);
      return ok({ status: 'cancelled' });
    }
    if (row.expired) return fail(translateText(`انتهت صلاحية هذه العملية (${MCP_ACTION_TTL_MINUTES} دقيقة) — جهّزها من جديد`));
    try {
      const done = await q.transaction(async (tx) => {
        const db = tx as Database;
        const payload = row.payload;
        if (payload.tool === 'set_budget') {
          await setCategoryBudget(db, payload.categoryId, payload.input);
          return { message: 'تم حفظ الميزانية' };
        }
        if (isInvestment(payload)) {
          const r = await executeInvestment(db, ctx, payload, id, ctx.today());
          if (payload.tool === 'stock_price') await afterPrice(ctx, db, r.portfolioId);
          return { message: r.message };
        }
        const e = await execute(db, payload as ActionPayload, id, ctx.today());
        return { message: e.message };
      });
      const out = { status: 'executed', message: translateText(done.message) };
      await q.query(`UPDATE mcp_pending_actions SET status = 'executed', result = $2::jsonb, decided_at = now() WHERE id = $1`, [id, JSON.stringify(out)]);
      ran = { tool: row.tool, outcome: 'executed' };
      return ok(out);
    } catch (err) {
      const message = errorText(err);
      await q.query(`UPDATE mcp_pending_actions SET status = 'failed', error = $2, decided_at = now() WHERE id = $1`, [id, message.slice(0, 500)]);
      ran = { tool: row.tool, outcome: 'failed' };
      return fail(message);
    }
  });
  if (ran) await ctx.onWrite((ran as { tool: string }).tool, (ran as { outcome: 'executed' | 'failed' }).outcome);
  return result;
}

/** Every tool of a connection: read tools always, write tools only when it may write. */
export function registerTools(server: McpServer, ctx: ToolContext) {
  registerReadTools(server, ctx);
  registerInvestmentReadTools(server, ctx, KIT);
  if (ctx.caller.canWrite) {
    registerWriteTools(server, ctx);
    registerInvestmentWriteTools(server, ctx, KIT);
  }
}

/** What the investment tools borrow from here. */
const KIT: ToolKit = {
  ok,
  fail,
  asCaller,
  writeAllowed,
  savePending: (q, ctx, tool, payload, preview) => savePending(q, ctx, tool, payload, preview),
  ruleError: (message) => new FinancialRuleError('INVALID_INPUT', message),
  annotations: { read: READ, prepare: PREPARE },
};
