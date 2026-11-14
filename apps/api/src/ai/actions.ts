/**
 * From a proposed operation to a committed one — without the model.
 *
 *   plan()     reads the model's (untrusted) arguments, asks a follow-up
 *              question when something is missing, unclear or unknown, and
 *              resolves every name inside the user's own records. The result
 *              is a payload of the user's own ids plus a preview worked out by
 *              the server (balances, fees, the debt / card left), validated
 *              with the app's own Zod schemas.
 *   execute()  runs the payload through the app's existing service — the same
 *              rules, fees, idempotency keys and atomic transactions as the
 *              forms — and describes what was committed from the database.
 *   query()    answers read-only lookups with aggregates (never single
 *              transactions, descriptions or people's names).
 *
 * The AI never computes balances, fees or results, and never sees an id.
 */
import {
  type AiActionPreview,
  type AiActionTool,
  type AiMessageMeta,
  type AiPreviewImpact,
  type AiPreviewRow,
  type AiQueryTool,
  AI_ACTION_LABELS,
  AI_LOW_RISK_TOOLS,
  FinancialRuleError,
  type IsoDate,
  Money,
  isCardWallet,
  creditCardPurchaseSchema,
  creditCardRepaymentSchema,
  debtCreateSchema,
  expenseCreateSchema,
  formatMoney,
  incomeCreateSchema,
  loanCreateSchema,
  periodRange,
  quoteTransferFee,
  repaymentCreateSchema,
  transferCreateSchema,
  walletTransferFeeRule,
} from '@pfm/shared';
import type { z } from 'zod';
import type { Database, Queryable } from '../db/client';
import type { SettlementKind } from '../repositories/settlements.repo';
import { categoryTotalsForPeriod } from '../repositories/transactions.repo';
import { getMonthlyBudget } from '../services/budget.service';
import { currencyOnly } from '../services/currency.service';
import * as cards from '../services/credit-card.service';
import { createExpense } from '../services/expense.service';
import { createIncome } from '../services/income.service';
import * as settlements from '../services/settlement.service';
import { createTransfer } from '../services/transfer.service';
import { getWalletWithBalance, listWalletsWithBalances } from '../services/wallet.service';
import { type DirNamed, type DirSettlement, type DirWallet, type Directory, match } from './resolve';
import { amount as readAmount, currencyOk, date as readDate, flag, text } from './tools';

// ---------------------------------------------------------------- payloads (the user's own ids, server-resolved)

export type ActionPayload =
  | { tool: 'record_expense'; walletId: number; categoryId: number; amount: string; date: IsoDate; description: string | null; applyFee: boolean }
  | { tool: 'record_income'; walletId: number; incomeSourceId: number; amount: string; date: IsoDate; description: string | null }
  | { tool: 'transfer_money'; fromWalletId: number; toWalletId: number; amount: string; date: IsoDate; notes: string | null; applyFee: boolean }
  | { tool: 'record_debt' | 'record_loan'; personName: string; amount: string; date: IsoDate; walletId: number | null; dueDate: IsoDate | null }
  | { tool: 'record_debt_repayment' | 'record_loan_repayment'; settlementId: number; walletId: number; amount: string; date: IsoDate }
  | { tool: 'record_card_purchase'; cardId: number; categoryId: number; amount: string; date: IsoDate; description: string | null }
  | { tool: 'record_card_repayment'; cardId: number; fromWalletId: number; amount: string; date: IsoDate };

export type Plan =
  | { type: 'clarify'; text: string; meta: AiMessageMeta | null }
  | { type: 'ready'; payload: ActionPayload; preview: AiActionPreview; exact: boolean };

const ask = (textValue: string, field?: string, label?: string, options?: string[]): Plan => ({
  type: 'clarify',
  text: textValue,
  meta: field && options?.length ? { type: 'clarify', field, label: label ?? field, options: options.slice(0, 12) } : null,
});

class Clarify extends Error {
  constructor(readonly plan: Plan) {
    super('clarify');
  }
}

const fmt = (v: string | Money) => formatMoney(typeof v === 'string' ? v : v.toString());

/** One record by the name the user gave, or a follow-up question (missing / unknown / several). */
function pick<T extends { name: string }>(
  items: readonly T[],
  query: string | undefined,
  what: { field: string; label: string; ask: string; none: string },
): { item: T; exact: boolean } {
  if (!items.length) throw new Clarify(ask(what.none));
  if (!query) throw new Clarify(ask(`${what.ask} اختر من الخيارات.`, what.field, what.label, items.map((i) => i.name)));
  const m = match(items, query);
  if (m.kind === 'one') return { item: m.item, exact: m.exact };
  if (m.kind === 'many') throw new Clarify(ask(`أكثر من ${what.label} يطابق «${query}». اختر المقصود.`, what.field, what.label, m.items.map((i) => i.name)));
  throw new Clarify(ask(`لم أجد ${what.label} باسم «${query}» في حسابك. اختر من الخيارات.`, what.field, what.label, items.map((i) => i.name)));
}

const WALLET = (role = 'المحفظة') => ({ field: 'wallet', label: role, ask: `من أي ${role === 'المحفظة' ? 'محفظة' : role}؟`, none: 'لا توجد محافظ نشطة في حسابك. أضف محفظة أولاً.' });
const CATEGORY = { field: 'category', label: 'التصنيف', ask: 'ما تصنيف المصروف؟', none: 'لا توجد تصنيفات مصروفات نشطة. أضف تصنيفاً أولاً.' };
const SOURCE = { field: 'source', label: 'مصدر الدخل', ask: 'ما مصدر هذا الدخل؟', none: 'لا توجد مصادر دخل نشطة. أضف مصدر دخل أولاً.' };
const CARD = { field: 'card', label: 'البطاقة', ask: 'بأي بطاقة؟', none: 'لا توجد بطاقات ائتمان في حسابك.' };

function required(r: ReturnType<typeof readAmount>, missing: string): string {
  if (!r.ok) throw new Clarify(ask(r.message));
  if (!r.value) throw new Clarify(ask(missing));
  return r.value;
}

/** Validate the final operation with the app's own schema (the same one the forms use). */
function validated<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const r = schema.safeParse(value);
  if (!r.success) throw new Clarify(ask(r.error.issues[0]?.message ?? 'بيانات العملية غير صالحة'));
  return r.data;
}

const walletImpact = (w: DirWallet, delta: Money): AiPreviewImpact => ({ label: `رصيد «${w.name}»`, before: w.balance, after: Money.of(w.balance).plus(delta).toString() });

// ---------------------------------------------------------------- plan

export async function plan(q: Queryable, tool: AiActionTool, rawArgs: Record<string, unknown>, dir: Directory, today: IsoDate): Promise<Plan> {
  try {
    if (!currencyOk(rawArgs)) return ask('التطبيق يسجّل المبالغ بالجنيه المصري فقط. اكتب المبلغ بالجنيه.');
    const amount = required(readAmount(rawArgs), 'كم المبلغ؟');
    const d = readDate(rawArgs);
    if (!d.ok) return ask(d.message);
    const date = d.value ?? today;
    const rows: AiPreviewRow[] = [];
    const impacts: AiPreviewImpact[] = [];
    const warnings: string[] = [];
    let fee: string | null = null;
    /** What leaves the paying wallet when a fee is charged on top (null otherwise). */
    let total: string | null = null;
    let exact = true;
    let payload: ActionPayload;
    const take = <T>(r: { item: T; exact: boolean }) => {
      if (!r.exact) exact = false;
      return r.item;
    };

    switch (tool) {
      case 'record_expense': {
        const wallet = take(pick(dir.wallets, text(rawArgs, 'wallet', 100), WALLET()));
        const category = take(pick(dir.categories, text(rawArgs, 'category', 100), CATEGORY));
        const hasFee = wallet.wallet.transferFeeEnabled;
        const applyFee = hasFee && flag(rawArgs, 'apply_fee') !== false;
        if (applyFee) {
          const quote = quoteTransferFee({ ...walletTransferFeeRule(wallet.wallet), payer: 'source' }, amount);
          if (Money.of(quote.fee).isPositive()) {
            fee = quote.fee;
            total = quote.sourceDebit;
          }
        }
        const description = text(rawArgs, 'description') ?? null;
        payload = { tool, walletId: wallet.id, categoryId: category.id, amount, date, description, applyFee };
        validated(expenseCreateSchema, { ...payload, tool: undefined });
        rows.push({ label: 'التصنيف', value: category.name }, { label: 'المحفظة', value: wallet.name });
        if (description) rows.push({ label: 'الوصف', value: description });
        if (hasFee) rows.push({ label: 'رسوم العملية', value: applyFee ? 'مطبقة (من إعدادات المحفظة)' : 'غير مطبقة لهذه العملية' });
        impacts.push(walletImpact(wallet, Money.of(amount).plus(fee ?? 0).negated()));
        break;
      }
      case 'record_income': {
        const wallet = take(pick(dir.wallets, text(rawArgs, 'wallet', 100), WALLET()));
        const source = take(pick(dir.sources, text(rawArgs, 'source', 100), SOURCE));
        const description = text(rawArgs, 'description') ?? null;
        payload = { tool, walletId: wallet.id, incomeSourceId: source.id, amount, date, description };
        validated(incomeCreateSchema, { ...payload, tool: undefined });
        rows.push({ label: 'مصدر الدخل', value: source.name }, { label: 'المحفظة', value: wallet.name });
        if (description) rows.push({ label: 'الوصف', value: description });
        impacts.push(walletImpact(wallet, Money.of(amount)));
        break;
      }
      case 'transfer_money': {
        const from = take(pick(dir.wallets, text(rawArgs, 'from_wallet', 100), { ...WALLET('المحفظة المحوَّل منها'), field: 'from_wallet', ask: 'من أي محفظة تحوّل؟' }));
        const to = take(pick(dir.wallets.filter((w) => w.id !== from.id), text(rawArgs, 'to_wallet', 100), { ...WALLET('المحفظة المحوَّل إليها'), field: 'to_wallet', ask: 'إلى أي محفظة؟', none: 'لا توجد محفظة أخرى للتحويل إليها.' }));
        const applyFee = flag(rawArgs, 'apply_fee') !== false;
        let quote;
        try {
          quote = quoteTransferFee(walletTransferFeeRule(from.wallet), amount, applyFee);
        } catch (err) {
          return ask(err instanceof Error ? err.message : 'تعذر حساب رسوم التحويل');
        }
        if (Money.of(quote.fee).isPositive()) {
          fee = quote.fee;
          if (quote.payer === 'source') total = quote.sourceDebit;
        }
        const notes = text(rawArgs, 'notes') ?? null;
        payload = { tool, fromWalletId: from.id, toWalletId: to.id, amount, date, notes, applyFee };
        validated(transferCreateSchema, { ...payload, tool: undefined });
        rows.push({ label: 'من', value: from.name }, { label: 'إلى', value: to.name });
        if (from.wallet.transferFeeEnabled) rows.push({ label: 'رسوم التحويل', value: applyFee ? `مطبقة — تدفعها «${quote.payer === 'destination' ? to.name : from.name}»` : 'غير مطبقة لهذه العملية' });
        impacts.push(walletImpact(from, Money.of(quote.sourceDebit).negated()), walletImpact(to, Money.of(quote.destinationCredit)));
        if (fee && quote.payer === 'source' && Money.of(from.balance).compare(quote.sourceDebit) < 0) {
          warnings.push(`رصيد «${from.name}» لا يكفي لخصم ${fmt(quote.sourceDebit)} شاملة الرسوم — سيرفض التطبيق التنفيذ.`);
        }
        break;
      }
      case 'record_debt':
      case 'record_loan': {
        const debt = tool === 'record_debt';
        const person = text(rawArgs, 'person', 80);
        if (!person) return ask(debt ? 'ممن اقترضت هذا المبلغ؟' : 'لمن أعطيت هذه السلفة؟');
        const noWallet = flag(rawArgs, 'no_wallet') === true;
        let wallet: DirWallet | null = null;
        if (!noWallet) {
          wallet = take(
            pick(dir.wallets, text(rawArgs, 'wallet', 100), {
              ...WALLET(),
              ask: debt ? 'في أي محفظة استلمت المبلغ؟ (أو قل «بدون محفظة» إن لم يدخل محفظة)' : 'من أي محفظة خرج المبلغ؟ (أو قل «بدون محفظة»)',
            }),
          );
        }
        const due = readDate(rawArgs, 'due_date');
        if (!due.ok) return ask(due.message);
        payload = { tool, personName: person, amount, date, walletId: wallet?.id ?? null, dueDate: due.value ?? null };
        validated(debt ? debtCreateSchema : loanCreateSchema, {
          date,
          affectsWallet: !!wallet,
          walletId: wallet?.id ?? null,
          principal: amount,
          dueDate: due.value ?? null,
          [debt ? 'lenderName' : 'borrowerName']: person,
        });
        rows.push({ label: debt ? 'الدائن' : 'المستلف', value: person }, { label: 'المحفظة', value: wallet ? wallet.name : 'بدون محفظة (تسجيل فقط)' });
        if (due.value) rows.push({ label: 'الاستحقاق', value: due.value });
        if (wallet) impacts.push(walletImpact(wallet, debt ? Money.of(amount) : Money.of(amount).negated()));
        break;
      }
      case 'record_debt_repayment':
      case 'record_loan_repayment': {
        const debt = tool === 'record_debt_repayment';
        const open: DirSettlement[] = debt ? dir.debts : dir.loans;
        const what = debt ? { field: 'person', label: 'صاحب الدين', ask: 'أي دين؟', none: 'لا توجد ديون مفتوحة عليك.' } : { field: 'person', label: 'المستلف', ask: 'سلفة من؟', none: 'لا توجد سلف مفتوحة لك.' };
        const person = text(rawArgs, 'person', 80);
        // One open record and no name given: it is that one (still shown for confirmation).
        const settlement = !person && open.length === 1 ? take({ item: open[0]!, exact: false }) : take(pick(open, person, what));
        const wallet = take(pick(dir.wallets, text(rawArgs, 'wallet', 100), { ...WALLET(), ask: debt ? 'من أي محفظة دفعت؟' : 'في أي محفظة استلمت؟' }));
        payload = { tool, settlementId: settlement.id, walletId: wallet.id, amount, date };
        validated(repaymentCreateSchema, { date, amount, walletId: wallet.id });
        rows.push({ label: what.label, value: settlement.name }, { label: 'المحفظة', value: wallet.name });
        const left = Money.of(settlement.remaining).minus(amount);
        impacts.push({ label: debt ? 'المتبقي من الدين' : 'المتبقي من السلفة', before: settlement.remaining, after: left.isNegative() ? settlement.remaining : left.toString() });
        impacts.push(walletImpact(wallet, debt ? Money.of(amount).negated() : Money.of(amount)));
        if (left.isNegative()) warnings.push(`المبلغ أكبر من المتبقي (${fmt(settlement.remaining)}) — سيرفض التطبيق التنفيذ.`);
        break;
      }
      case 'record_card_purchase': {
        const card = take(pick(dir.cards.filter((c) => c.status === 'active'), text(rawArgs, 'card', 100), CARD));
        const category = take(pick(dir.categories, text(rawArgs, 'category', 100), CATEGORY));
        const description = text(rawArgs, 'description') ?? null;
        payload = { tool, cardId: card.id, categoryId: category.id, amount, date, description };
        validated(creditCardPurchaseSchema, { date, amount, categoryId: category.id, description });
        const figures = (await cards.getCard(q, card.id, today)).figures;
        rows.push({ label: 'البطاقة', value: card.name }, { label: 'التصنيف', value: category.name });
        if (description) rows.push({ label: 'الوصف', value: description });
        impacts.push({ label: `المستحق على «${card.name}»`, before: figures.outstanding, after: Money.of(figures.outstanding).plus(amount).toString() });
        impacts.push({ label: 'المتاح على البطاقة', before: figures.available, after: Money.max(Money.zero(), Money.of(figures.available).minus(amount)).toString() });
        if (Money.of(amount).gt(figures.available)) warnings.push(`المبلغ يتجاوز المتاح على البطاقة (${fmt(figures.available)}).`);
        break;
      }
      case 'record_card_repayment': {
        const card = take(pick(dir.cards, text(rawArgs, 'card', 100), CARD));
        const wallet = take(pick(dir.wallets, text(rawArgs, 'wallet', 100), { ...WALLET(), ask: 'من أي محفظة تسدد؟' }));
        payload = { tool, cardId: card.id, fromWalletId: wallet.id, amount, date };
        validated(creditCardRepaymentSchema, { fromWalletId: wallet.id, date, amount });
        const figures = (await cards.getCard(q, card.id, today)).figures;
        let quote;
        try {
          quote = quoteTransferFee(walletTransferFeeRule(wallet.wallet), amount);
        } catch (err) {
          return ask(err instanceof Error ? err.message : 'تعذر حساب رسوم التحويل');
        }
        if (Money.of(quote.fee).isPositive()) {
          fee = quote.fee;
          if (quote.payer === 'source') total = quote.sourceDebit;
        }
        rows.push({ label: 'البطاقة', value: card.name }, { label: 'من محفظة', value: wallet.name });
        impacts.push(walletImpact(wallet, Money.of(quote.sourceDebit).negated()));
        impacts.push({ label: `المستحق على «${card.name}»`, before: figures.outstanding, after: Money.max(Money.zero(), Money.of(figures.outstanding).minus(quote.destinationCredit)).toString() });
        if (Money.of(amount).gt(figures.outstanding)) warnings.push(`المبلغ أكبر من المستحق على البطاقة (${fmt(figures.outstanding)}) — سيرفض التطبيق التنفيذ.`);
        break;
      }
    }

    for (const i of impacts) {
      if (i.label.startsWith('رصيد') && Money.of(i.after).isNegative() && !warnings.length) warnings.push(`${i.label} سيصبح بالسالب بعد العملية.`);
    }
    const preview: AiActionPreview = {
      tool,
      title: AI_ACTION_LABELS[tool],
      amount,
      date,
      rows,
      fee,
      total,
      impacts,
      warnings,
      risk: AI_LOW_RISK_TOOLS.includes(tool) ? 'low' : 'high',
    };
    return { type: 'ready', payload, preview, exact };
  } catch (err) {
    if (err instanceof Clarify) return err.plan;
    throw err;
  }
}

// ---------------------------------------------------------------- execute (existing services only)

export interface Executed {
  recordId: number;
  message: string;
}

async function balanceLine(q: Queryable, walletId: number): Promise<string> {
  const w = await getWalletWithBalance(q, walletId);
  return `رصيد «${w.name}» الآن ${fmt(w.balance.balance)}`;
}

/**
 * Run the payload through the app's own service inside the caller's
 * transaction (nested = savepoint) and describe what was committed, from
 * the database. `requestId` is passed to every service that accepts one.
 */
export async function execute(db: Database, payload: ActionPayload, requestId: string, today: IsoDate): Promise<Executed> {
  const parse = <S extends z.ZodType>(schema: S, value: unknown): z.output<S> => {
    const r = schema.safeParse(value);
    if (!r.success) throw new FinancialRuleError('INVALID_INPUT', r.error.issues[0]?.message ?? 'بيانات العملية غير صالحة');
    return r.data;
  };
  switch (payload.tool) {
    case 'record_expense': {
      const input = parse(expenseCreateSchema, { date: payload.date, amount: payload.amount, walletId: payload.walletId, categoryId: payload.categoryId, description: payload.description, applyFee: payload.applyFee, requestId });
      const e = await createExpense(db, input);
      const fee = Money.of(e.feeAmount).isPositive() ? ` + رسوم ${fmt(e.feeAmount)}` : '';
      return { recordId: e.id, message: `تم تسجيل مصروف ${fmt(e.amount)}${fee} (${e.categoryName}) من «${e.walletName}». ${await balanceLine(db, e.walletId)}.` };
    }
    case 'record_income': {
      const input = parse(incomeCreateSchema, { date: payload.date, amount: payload.amount, walletId: payload.walletId, incomeSourceId: payload.incomeSourceId, description: payload.description });
      const i = await createIncome(db, input);
      return { recordId: i.id, message: `تم تسجيل دخل ${fmt(i.amount)} (${i.incomeSourceName}) في «${i.walletName}». ${await balanceLine(db, i.walletId)}.` };
    }
    case 'transfer_money': {
      const input = parse(transferCreateSchema, { date: payload.date, amount: payload.amount, fromWalletId: payload.fromWalletId, toWalletId: payload.toWalletId, notes: payload.notes, applyFee: payload.applyFee, requestId });
      const t = await createTransfer(db, input);
      const fee = Money.of(t.feeAmount).isPositive() ? ` (رسوم ${fmt(t.feeAmount)})` : '';
      return { recordId: t.id, message: `تم تحويل ${fmt(t.amount)}${fee} من «${t.fromWalletName}» إلى «${t.toWalletName}». ${await balanceLine(db, t.fromWalletId)}، و${await balanceLine(db, t.toWalletId)}.` };
    }
    case 'record_debt':
    case 'record_loan': {
      const kind: SettlementKind = payload.tool === 'record_debt' ? 'debt' : 'loan';
      const base = { date: payload.date, affectsWallet: payload.walletId !== null, walletId: payload.walletId, principal: payload.amount, dueDate: payload.dueDate };
      const v = kind === 'debt' ? parse(debtCreateSchema, { ...base, lenderName: payload.personName }) : parse(loanCreateSchema, { ...base, borrowerName: payload.personName });
      const s = await settlements.createSettlement(db, kind, { ...v, personName: payload.personName });
      const wallet = s.walletId ? ` ${await balanceLine(db, s.walletId)}.` : '';
      return { recordId: s.id, message: `${kind === 'debt' ? 'تم تسجيل دين' : 'تم تسجيل سلفة'} ${fmt(s.principal)} (${s.personName}).${wallet}` };
    }
    case 'record_debt_repayment':
    case 'record_loan_repayment': {
      const kind: SettlementKind = payload.tool === 'record_debt_repayment' ? 'debt' : 'loan';
      const input = parse(repaymentCreateSchema, { date: payload.date, amount: payload.amount, walletId: payload.walletId });
      const s = await settlements.addRepayment(db, kind, payload.settlementId, input);
      const latest = s.repayments.reduce((a, r) => (r.id > a.id ? r : a), s.repayments[0]!);
      const left = Money.of(s.remaining).isZero() ? (kind === 'debt' ? 'وتم سداد الدين بالكامل' : 'وتم استرداد السلفة بالكامل') : `والمتبقي ${fmt(s.remaining)}`;
      return { recordId: latest.id, message: `تم تسجيل ${kind === 'debt' ? 'سداد' : 'استلام'} ${fmt(payload.amount)} (${s.personName}) ${left}. ${await balanceLine(db, payload.walletId)}.` };
    }
    case 'record_card_purchase': {
      const input = parse(creditCardPurchaseSchema, { date: payload.date, amount: payload.amount, categoryId: payload.categoryId, description: payload.description, requestId });
      const r = await cards.addPurchase(db, payload.cardId, input, today);
      return { recordId: r.expenseId, message: `تم تسجيل شراء ${fmt(payload.amount)} على «${r.card.name}». المستحق على البطاقة الآن ${fmt(r.card.figures.outstanding)} والمتاح ${fmt(r.card.figures.available)}.` };
    }
    case 'record_card_repayment': {
      const input = parse(creditCardRepaymentSchema, { fromWalletId: payload.fromWalletId, date: payload.date, amount: payload.amount, requestId });
      const r = await cards.addRepayment(db, payload.cardId, input, today);
      return { recordId: r.transferId, message: `تم سداد ${fmt(payload.amount)} على «${r.card.name}». المستحق الآن ${fmt(r.card.figures.outstanding)}. ${await balanceLine(db, payload.fromWalletId)}.` };
    }
  }
}

// ---------------------------------------------------------------- read-only lookups (aggregates)

const monthOf = (raw: unknown, today: IsoDate) => {
  const m = typeof raw === 'string' && /^(\d{4})-(\d{2})$/.exec(raw.trim());
  if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12) return { year: Number(m[1]), month: Number(m[2]) };
  return { year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) };
};

export async function query(q: Queryable, tool: AiQueryTool, args: Record<string, unknown>, dir: Directory, today: IsoDate): Promise<Record<string, unknown>> {
  switch (tool) {
    case 'get_wallet_balances': {
      // Credit cards are owed, not owned: left out by their linked card record (never by the wallet type).
      const wallets = (await listWalletsWithBalances(q, { status: 'active' })).filter((w) => !isCardWallet(w));
      return {
        wallets: wallets.map((w) => ({ name: w.name, type: w.type, balance: w.balance.balance })),
        total: Money.sum(wallets.map((w) => w.balance.balance)).toString(),
      };
    }
    case 'get_spending': {
      const period = monthOf(args.month, today);
      // In the account's currency (its budgets are in it).
      const rows = (await categoryTotalsForPeriod(q, periodRange(period), period, await currencyOnly(q))).filter((r) => Money.of(r.amount).isPositive());
      const total = Money.sum(rows.map((r) => r.amount)).toString();
      const month = `${period.year}-${String(period.month).padStart(2, '0')}`;
      const asked = text(args, 'category', 100);
      if (asked) {
        const m = match(dir.categories, asked);
        if (m.kind !== 'one') return { month, found: false, note: `لا يوجد تصنيف واحد مطابق لـ «${asked}»`, categories: dir.categories.map((c: DirNamed) => c.name) };
        const row = rows.find((r) => r.id === m.item.id);
        return { month, category: m.item.name, spent: row?.amount ?? '0.00', transactions: row?.count ?? 0, monthTotal: total };
      }
      return { month, total, byCategory: rows.map((r) => ({ category: r.name, spent: r.amount, transactions: r.count })) };
    }
    case 'get_budget_status': {
      const period = monthOf(args.month, today);
      const b = await getMonthlyBudget(q, period);
      return {
        month: `${period.year}-${String(period.month).padStart(2, '0')}`,
        totals: b.totals,
        categories: b.lines.filter((l) => l.budget !== null).map((l) => ({ category: l.name, budget: l.budget, actual: l.actual, remaining: l.remaining, usagePercent: l.usagePercent })),
      };
    }
    case 'get_debts_and_loans': {
      const row = (s: DirSettlement) => ({ remaining: s.remaining, since: s.date });
      return {
        debtsYouOwe: { count: dir.debts.length, outstanding: Money.sum(dir.debts.map((d) => d.remaining)).toString(), items: dir.debts.map(row) },
        loansOwedToYou: { count: dir.loans.length, outstanding: Money.sum(dir.loans.map((d) => d.remaining)).toString(), items: dir.loans.map(row) },
      };
    }
    case 'get_upcoming_obligations': {
      const n = Number(typeof args.days === 'string' || typeof args.days === 'number' ? args.days : 30);
      const days = Number.isInteger(n) && n >= 1 && n <= 90 ? n : 30;
      const dues = (await cards.allCardDues(q, today)).filter((d) => d.daysUntil <= days);
      const { rows: debtDues } = await q.query<{ due_date: string; remaining: string }>(
        `SELECT d.due_date::text, (d.principal - coalesce((SELECT sum(r.amount) FROM debt_repayments r WHERE r.debt_id = d.id), 0))::numeric(14,2)::text AS remaining
           FROM debts d WHERE d.status = 'open' AND d.due_date IS NOT NULL AND d.due_date <= $1::date + $2::int ORDER BY d.due_date`,
        [today, days],
      );
      return {
        days,
        creditCards: dues.map((d) => ({ card: d.cardName, dueDate: d.dueDate, amount: d.remaining, status: d.status })),
        debts: debtDues.map((d) => ({ dueDate: d.due_date, amount: d.remaining })),
      };
    }
  }
}
