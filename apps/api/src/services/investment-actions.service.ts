/**
 * Corporate actions: bonus shares, splits / reverse splits, rights issues and
 * spin-offs, and the unified history (with the cash dividend records).
 *
 * Every change that affects holdings replays the portfolio's whole history
 * (transactions + applied actions) inside one database transaction with the
 * portfolio locked, and is refused if it would break it (e.g. cancelling
 * bonus shares that were since sold). Status changes are atomic (a repeated
 * or concurrent request cannot apply or cancel twice) and every change of a
 * record is kept in audit_log. Nothing here touches a personal wallet; cash
 * moves inside the portfolio only for cash in lieu of fractions and for a
 * rights subscription the user confirms (a purchase transaction).
 */
import {
  CORPORATE_ACTION_STATE_GROUPS,
  type CorporateActionDetail,
  type CorporateActionImpact,
  type CorporateActionInput,
  type CorporateActionPreview,
  type CorporateActionQuery,
  type CorporateActionRecord,
  type CorporateActionRow,
  type CorporateActionState,
  type CorporateActionsView,
  type CorporateEvent,
  FinanceDecimal,
  FinancialRuleError,
  type InvestmentPortfolio,
  type IsoDate,
  Money,
  type RightsExerciseInput,
  type RightsPosition,
  assertNoViolations,
  corporateActionState,
  corporateEvent,
  entitlementDate,
  eventPriceFactor,
  replayInvestments,
  rightsEntitlement,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import type { MarketData } from '../market-data/provider';
import * as repo from '../repositories/investment-actions.repo';
import * as invRepo from '../repositories/investments.repo';
import { getDividends } from './investment-insights.service';
import { positionOf, positionsOf, rightsViews } from './investment-rights.service';
import { type Loaded, eventsOf, insertRightsPurchase, loadComputed, requireAsset, requirePortfolio, reverseChecked } from './investments.service';

const q4 = (v: string) => (v.includes('.') ? v.replace(/\.?0+$/, '') : v);
const activeOnly = (p: InvestmentPortfolio) => {
  if (p.status !== 'active') throw new FinancialRuleError('INVALID_STATE', 'المحفظة الاستثمارية مؤرشفة؛ أعد تفعيلها أولاً');
};

async function requireAction(q: Queryable, id: number, forUpdate = false): Promise<CorporateActionRecord> {
  const a = await repo.getAction(q, id, forUpdate);
  if (!a) throw new NotFoundError('الإجراء غير موجود');
  return a;
}

/** The action as it would be stored, from the form (for previews and checks). */
function asRecord(input: CorporateActionInput, base: Partial<CorporateActionRecord> & { id: number; portfolioId: number }): CorporateActionRecord {
  return {
    portfolioName: '',
    assetName: '',
    symbol: null,
    targetAssetName: null,
    exerciseTransactionId: null,
    exercisedQuantity: null,
    createdAt: '',
    updatedAt: '',
    appliedAt: null,
    cancelledAt: null,
    cancelReason: null,
    status: 'applied',
    ...base,
    assetId: input.assetId,
    actionType: input.actionType,
    announcementDate: input.announcementDate,
    exDate: input.exDate,
    recordDate: input.recordDate,
    effectiveDate: input.effectiveDate,
    ratioNew: input.ratioNew,
    ratioBase: input.ratioBase,
    eligibleQuantity: 'eligibleQuantity' in input ? input.eligibleQuantity : null,
    fractionTreatment: input.fractionTreatment,
    offeringId: null,
    eligibilityStatus: 'unverified',
    eligibilityBasis: null,
    eligibilityCheckedAt: null,
    rightsTradable: null,
    rightsSymbol: null,
    rightsTradingStart: null,
    rightsTradingEnd: null,
    cashInLieu: 'cashInLieu' in input ? input.cashInLieu : '0.00',
    targetAssetId: input.actionType === 'spinoff' ? input.targetAssetId : null,
    allocationPercent: input.actionType === 'spinoff' ? input.allocationPercent : null,
    subscriptionPrice: input.actionType === 'rights' ? input.subscriptionPrice : null,
    subscriptionStart: input.actionType === 'rights' ? input.subscriptionStart : null,
    subscriptionEnd: input.actionType === 'rights' ? input.subscriptionEnd : null,
    source: input.source,
    sourceReference: input.sourceReference,
    verification: input.verification,
    notes: input.notes,
  };
}

const assetNames = async (q: Queryable, portfolioId: number) => new Map((await invRepo.listAssets(q, portfolioId)).map((a) => [a.id, a.name]));

/** Replay the portfolio with these events; throws the first rule the history would break. */
async function checkHistory(q: Queryable, portfolioId: number, events: readonly CorporateEvent[], prefix = '') {
  const txs = await invRepo.listTransactions(q, portfolioId);
  const names = await assetNames(q, portfolioId);
  try {
    assertNoViolations(replayInvestments(txs, { events }).violations, (id) => names.get(id) ?? `#${id}`);
  } catch (err) {
    if (!(err instanceof FinancialRuleError) || !prefix) throw err;
    throw new FinancialRuleError(err.code, `${prefix} ${err.message}`, err.details);
  }
}

/** Shares held at the end of a date, from the transactions and the applied actions (optionally without one of them). */
async function heldAt(q: Queryable, portfolioId: number, assetId: number, date: IsoDate, exceptActionId?: number): Promise<string> {
  const events = (await eventsOf(q, portfolioId)).filter((e) => e.id !== exceptActionId);
  const { state } = replayInvestments(await invRepo.listTransactions(q, portfolioId), { upTo: date, events });
  return state.holdings.get(assetId)?.quantity.toFixed() ?? '0';
}

export async function heldOnDate(q: Queryable, assetId: number, date: IsoDate): Promise<{ assetId: number; date: IsoDate; quantity: string }> {
  const a = await requireAsset(q, assetId);
  return { assetId, date, quantity: q4(await heldAt(q, a.portfolioId, assetId, date)) };
}

/** With an entitlement date that has passed, the eligible shares cannot exceed the shares held at its end. */
async function checkEligible(q: Queryable, portfolioId: number, input: CorporateActionInput, today: IsoDate, exceptId?: number) {
  if (!('eligibleQuantity' in input)) return;
  const date = entitlementDate(input);
  if (!date || date > today) return;
  const held = await heldAt(q, portfolioId, input.assetId, date, exceptId);
  if (new FinanceDecimal(input.eligibleQuantity).gt(held)) {
    throw new FinancialRuleError('INVALID_INPUT', `عدد الأسهم المستحقة أكبر من رصيدك في نهاية ${date} (${q4(held)} سهم)`, { field: 'eligibleQuantity', held: q4(held) });
  }
}

async function checkInput(q: Queryable, portfolioId: number, input: CorporateActionInput, exceptId?: number) {
  if (input.actionType === 'spinoff') {
    const t = await invRepo.getAsset(q, input.targetAssetId);
    if (!t || t.portfolioId !== portfolioId) throw new FinancialRuleError('INVALID_REFERENCE', 'السهم أو الأصل الموزَّع يجب أن يكون في نفس المحفظة (أضفه أولاً)', { field: 'targetAssetId' });
  }
  const date = input.effectiveDate ?? (input.actionType === 'rights' ? (input.subscriptionEnd ?? input.exDate ?? input.recordDate) : null);
  if (await repo.findSame(q, { assetId: input.assetId, actionType: input.actionType, date }, exceptId)) {
    throw new FinancialRuleError('DUPLICATE', 'هذا الإجراء مسجل بالفعل لنفس السهم والنوع والتاريخ', { field: 'effectiveDate' });
  }
}

/** Apply (or re-check) an action in the replay: no rule may break, and cash in lieu needs an actual fraction. */
async function checkApply(q: Queryable, a: CorporateActionRecord, today: IsoDate) {
  if (!a.effectiveDate) throw new FinancialRuleError('INVALID_INPUT', 'حدد تاريخ التنفيذ', { field: 'effectiveDate' });
  if (a.effectiveDate > today) throw new FinancialRuleError('INVALID_STATE', `لا يُطبَّق قبل تاريخ التنفيذ (${a.effectiveDate})؛ سجّله كمعلن الآن وطبّقه عند تنفيذه`, { field: 'effectiveDate' });
  const event = corporateEvent({ ...a, status: 'applied' })!;
  const events = [...(await eventsOf(q, a.portfolioId)).filter((e) => e.id !== a.id), event];
  const { state } = replayInvestments(await invRepo.listTransactions(q, a.portfolioId), { events });
  const r = state.events.get(a.id);
  if (r && a.fractionTreatment === 'cash_in_lieu') {
    const frac = new FinanceDecimal(r.fraction);
    if (frac.isZero() && Money.of(a.cashInLieu).isPositive()) throw new FinancialRuleError('INVALID_INPUT', 'لا ينتج عن هذا الإجراء كسر سهم؛ لا يوجد مبلغ نقدي مقابل الكسور', { field: 'cashInLieu' });
    if (frac.gt(0) && !Money.of(a.cashInLieu).isPositive()) throw new FinancialRuleError('INVALID_INPUT', `ينتج كسر ${q4(frac.toFixed())} سهم؛ أدخل المبلغ النقدي المدفوع عنه أو اختر معالجة أخرى للكسور`, { field: 'cashInLieu' });
  }
  await checkHistory(q, a.portfolioId, events, 'لا يمكن تطبيق الإجراء:');
}

// ---------------------------------------------------------------- impact

function impactOf(l: Loaded, a: CorporateActionRecord, today: IsoDate): CorporateActionImpact {
  const ent = entitlementDate(a);
  const held = ent && ent <= today ? replayInvestments(l.transactions, { upTo: ent, events: l.events.filter((e) => e.id !== a.id) }).state.holdings.get(a.assetId)?.quantity.toFixed() ?? '0' : null;
  let result = null;
  if (a.actionType !== 'rights' && a.status !== 'cancelled' && a.effectiveDate) {
    // Applied: as replayed; announced: what it would do on its date.
    const event = corporateEvent({ ...a, status: 'applied' })!;
    const events = [...l.events.filter((e) => e.id !== a.id), event];
    result = replayInvestments(l.transactions, { events }).state.events.get(a.id) ?? null;
  }
  const rights =
    a.actionType === 'rights' && a.eligibleQuantity && a.subscriptionPrice
      ? (() => {
          const r = rightsEntitlement(a.eligibleQuantity, a.ratioNew, a.ratioBase, a.fractionTreatment === 'keep' ? 'keep' : 'round_down');
          return { ...r, fullCost: Money.fromDecimal(new FinanceDecimal(r.entitled).times(a.subscriptionPrice)).toString() };
        })()
      : null;
  const ev = a.actionType !== 'rights' && a.effectiveDate ? corporateEvent({ ...a, status: 'applied' }) : null;
  const factor = ev ? eventPriceFactor(ev) : null;
  return { entitlementDate: ent, heldAtEntitlement: held === null ? null : q4(held), result, rights, priceFactor: factor ? factor.toDecimalPlaces(8).toFixed() : null };
}

// ---------------------------------------------------------------- history

const DIVIDEND_STATES: Record<string, CorporateActionState> = { expected: 'expected', announced: 'announced', confirmed: 'eligible', received: 'paid', cancelled: 'cancelled' };

function termsOf(a: CorporateActionRecord): string {
  if (a.actionType === 'bonus') return `${a.ratioNew} سهم مجاني لكل ${a.ratioBase}`;
  if (a.actionType === 'split') return `كل ${a.ratioBase} ← ${a.ratioNew} ${new FinanceDecimal(a.ratioNew).gt(a.ratioBase) ? '(تجزئة)' : '(تجميع)'}`;
  if (a.actionType === 'rights') return `${a.ratioNew} لكل ${a.ratioBase} بسعر ${q4(a.subscriptionPrice ?? '0')} ج.م`;
  return `${a.ratioNew} من «${a.targetAssetName ?? ''}» لكل ${a.ratioBase}`;
}

function impactText(a: CorporateActionRecord, impact: CorporateActionImpact, state: CorporateActionState, rights?: RightsPosition): string {
  if (state === 'cancelled') return 'لا أثر (ملغى)';
  if (a.actionType === 'rights') {
    if (rights) {
      const parts = [
        new FinanceDecimal(rights.exercised).gt(0) ? `اكتتاب في ${rights.exercised}` : '',
        new FinanceDecimal(rights.sold).gt(0) ? `بيع ${rights.sold} حق` : '',
        new FinanceDecimal(rights.expired).gt(0) ? `انتهى ${rights.expired}` : '',
      ].filter(Boolean);
      if (parts.length) return `${parts.join('، ')}${new FinanceDecimal(rights.remaining).gt(0) ? ` · متبقٍ ${rights.remaining}` : ''}`;
      return `حق في ${rights.remaining} سهم`;
    }
    if (a.exercisedQuantity) return `اكتتاب في ${q4(a.exercisedQuantity)} سهم`;
    return impact.rights ? `حق في ${q4(impact.rights.entitled)} سهم` : '—';
  }
  const r = impact.result;
  if (!r) return '—';
  const prefix = a.status === 'announced' ? 'متوقع: ' : '';
  if (a.actionType === 'split') return `${prefix}${r.before.quantity} ← ${r.after.quantity} سهم`;
  if (a.actionType === 'bonus') return `${prefix}+${r.delivered} سهم`;
  return `${prefix}+${r.delivered} «${a.targetAssetName ?? ''}»${a.allocationPercent === null ? ' · التكلفة معلّقة' : ''}`;
}

export async function listCorporateActions(q: Queryable, market: MarketData, today: IsoDate, f: CorporateActionQuery): Promise<CorporateActionsView> {
  const portfolios = await invRepo.listPortfolios(q);
  const rows: CorporateActionRow[] = [];
  const assets: CorporateActionsView['assets'] = [];
  for (const p of portfolios) {
    const { l } = await loadComputed(q, market, p, today, 'latest');
    for (const a of l.assets) assets.push({ id: a.id, portfolioId: p.id, name: a.name, symbol: a.security?.symbol ?? a.symbol });
    if (f.portfolioId && f.portfolioId !== p.id) continue;
    const positions = await positionsOf(q, l.actions);
    for (const a of l.actions) {
      const rights = positions.get(a.id)?.position;
      const state = corporateActionState(a, today, rights);
      const impact = impactOf(l, a, today);
      // Rights: cash paid to subscribe (out) and received from selling rights (in).
      const rightsCash = rights ? Money.of(rights.saleProceeds).minus(rights.actualCost) : null;
      const cash =
        state === 'cancelled'
          ? null
          : rightsCash
            ? rightsCash.isZero()
              ? null
              : rightsCash.toString()
            : a.status === 'applied' && Money.of(a.cashInLieu).isPositive()
              ? a.cashInLieu
              : null;
      rows.push({
        key: `a${a.id}`,
        kind: a.actionType,
        id: a.id,
        portfolioId: p.id,
        portfolioName: p.name,
        assetId: a.assetId,
        assetName: a.assetName,
        symbol: a.symbol,
        state,
        group: CORPORATE_ACTION_STATE_GROUPS[state],
        date: a.effectiveDate ?? a.subscriptionEnd ?? a.exDate ?? a.recordDate,
        terms: termsOf(a),
        impact: impactText(a, impact, state, rights),
        cashImpact: cash,
        verification: a.verification,
      });
    }
    const div = await getDividends(q, p.id);
    // Unassigned dividends have no stock to list them under: they show on the dividends page until linked.
    for (const e of div.entries) {
      if (e.assetId === null) continue;
      const state = DIVIDEND_STATES[e.status]!;
      const rec = e.recordId ? div.records.find((r) => r.id === e.recordId) : undefined;
      rows.push({
        key: `d${e.key}`,
        kind: 'cash_dividend',
        id: e.recordId ?? e.transactionId!,
        portfolioId: p.id,
        portfolioName: p.name,
        assetId: e.assetId,
        assetName: e.assetName,
        symbol: e.symbol,
        state,
        group: CORPORATE_ACTION_STATE_GROUPS[state],
        date: e.paymentDate,
        terms: e.perShare && e.quantity ? `${q4(e.perShare)} ج.م للسهم × ${q4(e.quantity)} سهم` : 'مسجل كعملية توزيع',
        impact: state === 'cancelled' ? 'لا أثر (ملغى)' : state === 'paid' ? `صافي ${e.net} ج.م` : `متوقع صافي ${e.net} ج.م — غير مستلم`,
        cashImpact: state === 'paid' ? e.net : null,
        verification: rec?.verification ?? null,
      });
    }
  }
  const filtered = rows
    .filter(
      (r) =>
        (!f.assetId || r.assetId === f.assetId) &&
        (!f.kind || r.kind === f.kind) &&
        (!f.group || r.group === f.group) &&
        (!f.from || (r.date !== null && r.date >= f.from)) &&
        (!f.to || (r.date !== null && r.date <= f.to)),
    )
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || b.key.localeCompare(a.key));
  return { rows: filtered, portfolios: portfolios.map((p) => ({ id: p.id, name: p.name, archived: p.status === 'archived' })), assets };
}

export async function actionDetail(q: Queryable, market: MarketData, id: number, today: IsoDate): Promise<CorporateActionDetail> {
  const a = await requireAction(q, id);
  const { l } = await loadComputed(q, market, await requirePortfolio(q, a.portfolioId), today, 'latest');
  const rights = a.actionType === 'rights' ? (await rightsViews(q, [a], today))[0]! : null;
  return { action: a, state: corporateActionState(a, today, rights?.position), impact: impactOf(l, a, today), rights, history: await repo.auditOf(q, id) };
}

/** Live movements that used the rights (exercise through an application, sale): the terms they rest on can't change. */
async function rightsUsed(q: Queryable, a: CorporateActionRecord): Promise<boolean> {
  if (a.actionType !== 'rights') return false;
  const p = await positionOf(q, a);
  return new FinanceDecimal(p.exercised).gt(a.exercisedQuantity ?? 0) || new FinanceDecimal(p.sold).gt(0) || new FinanceDecimal(p.expired).gt(0) || !new FinanceDecimal(p.adjustments).isZero();
}

/** What an action would do, without saving it (editing: `exceptId` is the action being edited). */
export async function previewAction(q: Queryable, market: MarketData, input: CorporateActionInput, today: IsoDate, exceptId?: number): Promise<CorporateActionPreview> {
  const asset = await requireAsset(q, input.assetId);
  const portfolio = await requirePortfolio(q, asset.portfolioId);
  const { l } = await loadComputed(q, market, portfolio, today, 'latest');
  const rec = asRecord(input, { id: exceptId ?? -1, portfolioId: portfolio.id, targetAssetName: input.actionType === 'spinoff' ? (l.assets.find((x) => x.id === input.targetAssetId)?.name ?? null) : null });
  const impact = impactOf(l, rec, today);
  let problem: string | null = null;
  if (input.actionType !== 'rights' && input.effectiveDate) {
    const events = [...l.events.filter((e) => e.id !== rec.id), corporateEvent(rec)!];
    const v = replayInvestments(l.transactions, { events }).violations[0];
    if (v?.code === 'INSUFFICIENT_SHARES') problem = `بعد هذا الإجراء لن تكفي الأسهم لعملية بيع بتاريخ ${v.date} (المتاح ${q4(v.held)} سهم، المطلوب ${q4(v.requested)}).`;
    else if (v?.code === 'NEGATIVE_CASH') problem = `ستصبح نقدية المحفظة سالبة بتاريخ ${v.date}.`;
  }
  if ('eligibleQuantity' in input && impact.heldAtEntitlement !== null && new FinanceDecimal(input.eligibleQuantity).gt(impact.heldAtEntitlement)) {
    problem = `عدد الأسهم المستحقة أكبر من رصيدك في نهاية ${impact.entitlementDate} (${impact.heldAtEntitlement} سهم).`;
  }
  return { ...impact, problem };
}

// ---------------------------------------------------------------- writes

export async function createAction(db: Database, input: CorporateActionInput, apply: boolean, today: IsoDate, link?: repo.RightsLink): Promise<{ id: number; portfolioId: number; created: boolean }> {
  return db.transaction(async (tx) => {
    if (input.requestId) {
      const existing = await repo.findByRequest(tx, input.requestId);
      if (existing) return { ...existing, created: false };
    }
    const asset = await requireAsset(tx, input.assetId);
    const portfolio = await requirePortfolio(tx, asset.portfolioId, true);
    activeOnly(portfolio);
    await checkInput(tx, portfolio.id, input);
    await checkEligible(tx, portfolio.id, input, today);
    const id = await repo.insertAction(tx, portfolio.id, input, link);
    if (apply && input.actionType !== 'rights') {
      await checkApply(tx, await requireAction(tx, id), today);
      await repo.setStatus(tx, id, 'announced', 'applied');
    }
    return { id, portfolioId: portfolio.id, created: true };
  });
}

/** Change the terms of an action that is not applied (rights: not exercised). Its type and stock stay. */
/** The fields an exercised rights subscription rests on (dates, ratio, eligible shares, price, fractions). */
function sameTerms(a: CorporateActionRecord, b: CorporateActionRecord): boolean {
  const num = (x: string | null, y: string | null) => (x === null || y === null ? x === y : new FinanceDecimal(x).eq(y));
  return (
    a.exDate === b.exDate &&
    a.recordDate === b.recordDate &&
    a.effectiveDate === b.effectiveDate &&
    a.subscriptionStart === b.subscriptionStart &&
    a.subscriptionEnd === b.subscriptionEnd &&
    a.fractionTreatment === b.fractionTreatment &&
    num(a.ratioNew, b.ratioNew) &&
    num(a.ratioBase, b.ratioBase) &&
    num(a.eligibleQuantity, b.eligibleQuantity) &&
    num(a.subscriptionPrice, b.subscriptionPrice)
  );
}

/**
 * Edit an action (its type and stock stay). An announced one changes its
 * terms only. An applied one is re-applied with the new terms in the same
 * database transaction: the whole history is replayed with them and the edit
 * is refused if anything recorded later would break (e.g. sold bonus shares),
 * so holdings, cost basis and cash in lieu follow the corrected terms with no
 * intermediate state. An exercised rights issue keeps the terms its
 * subscription was recorded on (undo the subscription to change them); its
 * source, verification and notes stay editable. A cancelled action is kept
 * as it was.
 */
export async function updateAction(db: Database, id: number, input: CorporateActionInput, today: IsoDate): Promise<number> {
  return db.transaction(async (tx) => {
    const a = await requireAction(tx, id, true);
    const portfolio = await requirePortfolio(tx, a.portfolioId, true);
    if (a.status === 'cancelled') throw new FinancialRuleError('INVALID_STATE', 'الإجراء ملغى ولا يُعدَّل');
    if (input.actionType !== a.actionType || input.assetId !== a.assetId) throw new FinancialRuleError('INVALID_INPUT', 'لا يتغير نوع الإجراء ولا السهم؛ ألغِ هذا الإجراء وسجّل غيره', { field: 'actionType' });
    const next = asRecord(input, a);
    if (a.exerciseTransactionId || (await rightsUsed(tx, a))) {
      if (!sameTerms(a, next)) {
        throw new FinancialRuleError('INVALID_STATE', 'تم الاكتتاب في هذا الحق بهذه الشروط؛ ألغِ الاكتتاب أولاً لتعديل التواريخ أو النسبة أو السعر أو عدد الأسهم المستحقة (المصدر والملاحظات قابلة للتعديل)', { field: 'ratioNew' });
      }
      await repo.updateAction(tx, id, input);
      return a.portfolioId;
    }
    await checkInput(tx, a.portfolioId, input, id);
    await checkEligible(tx, a.portfolioId, input, today, id);
    if (a.status === 'applied') {
      activeOnly(portfolio);
      await checkApply(tx, next, today);
    }
    await repo.updateAction(tx, id, input);
    return a.portfolioId;
  });
}

export async function applyAction(db: Database, id: number, today: IsoDate): Promise<number> {
  return db.transaction(async (tx) => {
    const a = await requireAction(tx, id, true);
    const portfolio = await requirePortfolio(tx, a.portfolioId, true);
    activeOnly(portfolio);
    if (a.actionType === 'rights') throw new FinancialRuleError('INVALID_STATE', 'حق الاكتتاب لا يُطبَّق مباشرة؛ سجّل الاكتتاب والدفع');
    if (a.status !== 'announced') throw new FinancialRuleError('INVALID_STATE', a.status === 'applied' ? 'الإجراء مُطبَّق بالفعل' : 'الإجراء ملغى');
    await checkApply(tx, a, today);
    if (!(await repo.setStatus(tx, id, 'announced', 'applied'))) throw new FinancialRuleError('INVALID_STATE', 'الإجراء مُطبَّق بالفعل');
    return a.portfolioId;
  });
}

/** Undo the application (back to announced): refused if later records depend on it. */
export async function unapplyAction(db: Database, id: number): Promise<number> {
  return db.transaction(async (tx) => {
    const a = await requireAction(tx, id, true);
    await requirePortfolio(tx, a.portfolioId, true);
    if (a.status !== 'applied') throw new FinancialRuleError('INVALID_STATE', 'الإجراء غير مُطبَّق');
    await checkHistory(tx, a.portfolioId, (await eventsOf(tx, a.portfolioId)).filter((e) => e.id !== id), 'لا يمكن إلغاء التطبيق لأن عمليات لاحقة تعتمد عليه:');
    if (!(await repo.setStatus(tx, id, 'applied', 'announced'))) throw new FinancialRuleError('INVALID_STATE', 'الإجراء غير مُطبَّق');
    return a.portfolioId;
  });
}

/** Cancel: no further effect on holdings or cash; kept with the reason. */
export async function cancelAction(db: Database, id: number, reason: string): Promise<number> {
  return db.transaction(async (tx) => {
    const a = await requireAction(tx, id, true);
    await requirePortfolio(tx, a.portfolioId, true);
    if (a.status === 'cancelled') throw new FinancialRuleError('INVALID_STATE', 'الإجراء ملغى بالفعل');
    if (a.exerciseTransactionId) throw new FinancialRuleError('INVALID_STATE', 'تم الاكتتاب في هذا الحق؛ ألغِ الاكتتاب أولاً (تُحفظ عملية الشراء معكوسة مع السبب)');
    if (a.actionType === 'rights') {
      const p = await positionOf(tx, a);
      if (new FinanceDecimal(p.exercised).gt(0) || new FinanceDecimal(p.sold).gt(0)) {
        throw new FinancialRuleError('INVALID_STATE', 'استُخدمت هذه الحقوق (اكتتاب بطلب أو بيع)؛ ألغِ الطلب أو البيع أولاً');
      }
    }
    if (a.status === 'applied') await checkHistory(tx, a.portfolioId, (await eventsOf(tx, a.portfolioId)).filter((e) => e.id !== id), 'لا يمكن إلغاء الإجراء لأن عمليات لاحقة تعتمد عليه:');
    if (!(await repo.setStatus(tx, id, a.status, 'cancelled', reason))) throw new FinancialRuleError('INVALID_STATE', 'تغيرت حالة الإجراء؛ أعد المحاولة');
    return a.portfolioId;
  });
}

/** Confirm a spin-off's cost allocation (share of the source's cost basis moved to the new holding). */
export async function setAllocation(db: Database, id: number, percent: string): Promise<number> {
  return db.transaction(async (tx) => {
    const a = await requireAction(tx, id, true);
    await requirePortfolio(tx, a.portfolioId, true);
    if (a.actionType !== 'spinoff') throw new FinancialRuleError('INVALID_STATE', 'توزيع التكلفة للانقسام / التوزيع العيني فقط');
    if (a.status === 'cancelled') throw new FinancialRuleError('INVALID_STATE', 'الإجراء ملغى');
    if (a.status === 'applied') {
      const events = (await eventsOf(tx, a.portfolioId)).map((e) => (e.id === id && e.kind === 'spinoff' ? { ...e, allocationPercent: percent } : e));
      await checkHistory(tx, a.portfolioId, events);
    }
    await repo.setAllocation(tx, id, percent);
    return a.portfolioId;
  });
}

/** Exercise rights: a purchase at the subscription price (cash out of the portfolio) — recorded only now, on the user's confirmation. */
export async function exerciseRights(db: Database, id: number, input: RightsExerciseInput, today: IsoDate): Promise<number> {
  return db.transaction(async (tx) => {
    const a = await requireAction(tx, id, true);
    const portfolio = await requirePortfolio(tx, a.portfolioId, true);
    if (a.actionType !== 'rights') throw new FinancialRuleError('INVALID_STATE', 'الاكتتاب لحقوق الاكتتاب فقط');
    if (a.exerciseTransactionId) {
      // A retried request finds its own result.
      const again = input.requestId ? await invRepo.findTransactionByRequestId(tx, input.requestId) : null;
      if (again && again.id === a.exerciseTransactionId) return a.portfolioId;
      throw new FinancialRuleError('INVALID_STATE', 'تم تسجيل الاكتتاب في هذا الحق بالفعل؛ ألغه أولاً لتغييره');
    }
    if (a.status === 'cancelled') throw new FinancialRuleError('INVALID_STATE', 'الإجراء ملغى');
    activeOnly(portfolio);
    if (input.date > today) throw new FinancialRuleError('INVALID_INPUT', 'التاريخ لا يمكن أن يكون في المستقبل', { field: 'date' });
    if (a.subscriptionStart && input.date < a.subscriptionStart) throw new FinancialRuleError('INVALID_INPUT', `فترة الاكتتاب تبدأ ${a.subscriptionStart}`, { field: 'date' });
    if (a.subscriptionEnd && input.date > a.subscriptionEnd) throw new FinancialRuleError('INVALID_INPUT', `انتهت فترة الاكتتاب في ${a.subscriptionEnd}`, { field: 'date' });
    // What is left after sales, expiry, adjustments and exercises through applications.
    const { remaining } = await positionOf(tx, a);
    if (new FinanceDecimal(input.quantity).gt(remaining)) throw new FinancialRuleError('INVALID_INPUT', `الحد الأقصى ${q4(remaining)} سهم حسب الحق`, { field: 'quantity', entitled: q4(remaining) });
    const t = await insertRightsPurchase(tx, portfolio, {
      assetId: a.assetId,
      date: input.date,
      quantity: input.quantity,
      unitPrice: a.subscriptionPrice!,
      fees: input.fees,
      taxes: input.taxes,
      notes: `اكتتاب في حق اكتتاب: ${q4(input.quantity)} سهم بسعر ${q4(a.subscriptionPrice!)} ج.م`,
      fundFromNewCapital: input.fundFromNewCapital,
      requestId: input.requestId ?? null,
    });
    if (!(await repo.setExercise(tx, id, t.id, input.quantity))) throw new FinancialRuleError('INVALID_STATE', 'تم تسجيل الاكتتاب بالفعل');
    return a.portfolioId;
  });
}

/** Undo a subscription: its purchase is reversed (kept with the reason) and the rights are available again. */
export async function undoExercise(db: Database, id: number, reason: string): Promise<number> {
  return db.transaction(async (tx) => {
    const a = await requireAction(tx, id, true);
    await requirePortfolio(tx, a.portfolioId, true);
    if (!a.exerciseTransactionId) throw new FinancialRuleError('INVALID_STATE', 'لم يُسجَّل اكتتاب في هذا الحق');
    const t = await invRepo.getTransaction(tx, a.exerciseTransactionId);
    if (!t) throw new NotFoundError('العملية غير موجودة');
    await reverseChecked(tx, t, reason);
    return a.portfolioId;
  });
}
