/**
 * IPOs, follow-on offerings and rights issues: offerings, eligibility,
 * applications, payments, allocation results, refunds and delivered shares.
 *
 * Accounting (see the engine):
 * - Creating or submitting an application moves no money. A payment is
 *   recorded only when the user confirms it: portfolio cash → money held for
 *   the application (from a wallet: a linked deposit first, in the same
 *   database transaction). Held money is shown on its own, never as market
 *   value or as an investment.
 * - An allocation result is a record. The shares are added only when the
 *   user records their delivery: a purchase at the charged price (+ actual
 *   fees and taxes = cost basis) paid from the held money — once per
 *   allocation (unique transaction link, row lock, request id). A purchase
 *   already in the user's history can be linked instead (no new shares, no
 *   new cash).
 * - The expected refund (held − cost still to deliver, once the result is
 *   final) is never added to cash; a refund is recorded when received (to
 *   portfolio cash, or to a wallet: a linked withdrawal). Charges the issuer
 *   kept are a cost paid from the held money.
 * - An application is completed only when the held money is zero and every
 *   allocation is delivered: the records reconcile.
 * Every money write replays the portfolio's whole history (engine) with the
 * portfolio locked; nothing is sent to a broker or the exchange.
 */
import {
  type AllocationRecord,
  type AllocationResultInput,
  type AllocationDeliveryInput,
  type ApplicationDetail,
  type ApplicationInput,
  type ApplicationSummary,
  type ApplicationUpdateInput,
  type ApplicationsQuery,
  APPLICATION_STATE_GROUPS,
  type CatalogOffering,
  type EligibilityRow,
  FinanceDecimal,
  FinancialRuleError,
  type InvestmentOffering,
  type InvestmentPortfolio,
  type IsoDate,
  Money,
  type OfferingDetail,
  type OfferingEntitlementInput,
  type OfferingInput,
  type OfferingListItem,
  type OfferingPhase,
  type OfferingState,
  type OfferingsQuery,
  type PurchaseCandidate,
  type SubscriptionApplication,
  type SubscriptionCashRecord,
  type SubscriptionCashRole,
  type SubscriptionCashRow,
  type SubscriptionChargeInput,
  type SubscriptionPaymentInput,
  type SubscriptionRefundInput,
  type SubscriptionsOverview,
  addDays,
  applicationFinancials,
  applicationNextSteps,
  applicationState,
  corporateActionSchema,
  entitlementDate,
  isLikelySameDelivery,
  offeringState,
  quantityIssues,
  replayInvestments,
  rightsEntitlement,
  subscriptionEntitlement,
  tradeGross,
  transactionNet,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import { validate } from '../lib/validate';
import * as actionsRepo from '../repositories/investment-actions.repo';
import * as repo from '../repositories/investment-subscriptions.repo';
import * as invRepo from '../repositories/investments.repo';
import { createAction, heldOnDate } from './investment-actions.service';
import { listRights, positionOf, releaseForApplication, requireRights, reserveForApplication, rightsViews } from './investment-rights.service';
import { eventsOf, insertEntries, requirePortfolio, reverseChecked } from './investments.service';

const q4 = (v: string) => (v.includes('.') ? v.replace(/\.?0+$/, '') : v);
const notFuture = (date: IsoDate, today: IsoDate, field = 'date') => {
  if (date > today) throw new FinancialRuleError('INVALID_INPUT', 'التاريخ لا يمكن أن يكون في المستقبل', { field });
};
const active = (p: InvestmentPortfolio) => {
  if (p.status !== 'active') throw new FinancialRuleError('INVALID_STATE', 'المحفظة الاستثمارية مؤرشفة؛ أعد تفعيلها أولاً');
};

async function requireOffering(q: Queryable, id: number, forUpdate = false): Promise<InvestmentOffering> {
  const o = await repo.getOffering(q, id, forUpdate);
  if (!o) throw new NotFoundError('الطرح غير موجود');
  return o;
}
async function requireApplication(q: Queryable, id: number, forUpdate = false): Promise<SubscriptionApplication> {
  const a = await repo.getApplication(q, id, forUpdate);
  if (!a) throw new NotFoundError('طلب الاكتتاب غير موجود');
  return a;
}
/** Lock in the same order everywhere: the portfolio, then the application. */
async function lockApplication(tx: Queryable, id: number): Promise<{ app: SubscriptionApplication; portfolio: InvestmentPortfolio }> {
  const pre = await requireApplication(tx, id);
  const portfolio = await requirePortfolio(tx, pre.portfolioId, true);
  return { app: await requireApplication(tx, id, true), portfolio };
}

/** The holding's symbol (catalogue symbol when linked). */
async function assetSymbols(q: Queryable, portfolioId?: number): Promise<{ id: number; portfolioId: number; name: string; symbol: string | null }[]> {
  const assets = await invRepo.listAssets(q, portfolioId);
  const securities = new Map((await invRepo.securitiesByIds(q, [...new Set(assets.map((a) => a.securityId).filter((x): x is number => x !== null))])).map((s) => [s.id, s.symbol]));
  return assets.map((a) => ({ id: a.id, portfolioId: a.portfolioId, name: a.name, symbol: (a.securityId ? securities.get(a.securityId) : null) ?? a.symbol }));
}

// ---------------------------------------------------------------- offerings

type Terms = Omit<OfferingListItem, 'key' | 'offeringId' | 'catalogId' | 'verification' | 'state' | 'catalogChanged' | 'applications'>;
function termsOf(o: InvestmentOffering | CatalogOffering): Terms {
  const { id: _id, ...rest } = o as InvestmentOffering & CatalogOffering;
  const r = rest as Partial<InvestmentOffering & CatalogOffering>;
  delete r.catalogId;
  delete r.catalogVersion;
  delete r.verification;
  delete r.securityId;
  delete r.status;
  return r as Terms;
}
const changed = (o: InvestmentOffering, c: CatalogOffering | undefined) => Boolean(c && o.catalogVersion && Date.parse(c.updatedAt) !== Date.parse(o.catalogVersion));
const STATE_ORDER: OfferingState[] = ['open', 'upcoming', 'awaiting_allocation', 'unscheduled', 'allocation_announced', 'completed', 'cancelled'];

/** The opportunities: the calendar's offerings you don't follow yet and yours (with their state and applications). */
export async function listOpportunities(q: Queryable, today: IsoDate, f: OfferingsQuery): Promise<OfferingListItem[]> {
  const [mine, catalog, apps] = await Promise.all([repo.listOfferings(q), repo.listCatalog(q), repo.listApplications(q)]);
  const byCatalog = new Map(catalog.map((c) => [c.id, c]));
  const followed = new Set(mine.map((o) => o.catalogId).filter(Boolean));
  const counts = new Map<number, number>();
  for (const a of apps) counts.set(a.offeringId, (counts.get(a.offeringId) ?? 0) + 1);
  const items: OfferingListItem[] = [
    ...mine.map((o) => ({
      ...termsOf(o),
      key: `o${o.id}`,
      offeringId: o.id,
      catalogId: o.catalogId,
      verification: o.verification,
      state: offeringState(o, today),
      catalogChanged: changed(o, o.catalogId ? byCatalog.get(o.catalogId) : undefined),
      applications: counts.get(o.id) ?? 0,
    })),
    ...catalog
      .filter((c) => !followed.has(c.id))
      .map((c) => ({ ...termsOf(c), key: `c${c.id}`, offeringId: null, catalogId: c.id, verification: 'official' as const, state: offeringState(c, today), catalogChanged: false, applications: 0 })),
  ];
  const text = f.search?.toLowerCase();
  return items
    .filter(
      (i) =>
        (!f.type || i.offeringType === f.type) &&
        (!f.state || i.state === f.state) &&
        (!f.exchange || i.exchange === f.exchange) &&
        (!text || i.companyName.toLowerCase().includes(text) || (i.symbol ?? '').toLowerCase().includes(text)),
    )
    .sort((a, b) => STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state) || (b.subscriptionStart ?? b.announcementDate ?? '').localeCompare(a.subscriptionStart ?? a.announcementDate ?? ''));
}

/** A calendar offering (published), as users see it. */
export async function catalogOffering(q: Queryable, id: number, today: IsoDate): Promise<{ offering: CatalogOffering; state: OfferingState; followedId: number | null }> {
  const c = await repo.getCatalog(q, id);
  if (!c || c.status !== 'published') throw new NotFoundError('الطرح غير موجود في تقويم الطروحات');
  return { offering: c, state: offeringState(c, today), followedId: await repo.findOfferingByCatalog(q, id) };
}

/** Follow a calendar offering: your copy of its official terms (once; a repeat returns the same). */
export async function followCatalog(db: Database, catalogId: number): Promise<{ id: number; created: boolean }> {
  return db.transaction(async (tx) => {
    const existing = await repo.findOfferingByCatalog(tx, catalogId);
    if (existing) return { id: existing, created: false };
    const c = await repo.getCatalog(tx, catalogId);
    if (!c || c.status !== 'published') throw new NotFoundError('الطرح غير موجود في تقويم الطروحات');
    const same = await repo.findSameOffering(tx, { offeringType: c.offeringType, companyName: c.companyName, date: c.subscriptionStart ?? c.subscriptionEnd ?? c.announcementDate });
    if (same) throw new FinancialRuleError('DUPLICATE', 'سجّلت هذا الطرح بنفسك من قبل (نفس الشركة والنوع والتاريخ)؛ عدّل سجلك أو ألغه أولاً', { field: 'companyName', offeringId: same });
    return { id: await repo.insertOfferingFromCatalog(tx, c), created: true };
  });
}

/** Take the calendar's current official terms (the copy becomes "official" again). */
export async function syncFromCatalog(db: Database, id: number): Promise<void> {
  await db.transaction(async (tx) => {
    const o = await requireOffering(tx, id, true);
    if (!o.catalogId) throw new FinancialRuleError('INVALID_STATE', 'هذا الطرح ليس من تقويم الطروحات');
    const c = await repo.getCatalog(tx, o.catalogId);
    if (!c) throw new NotFoundError('الطرح غير موجود في تقويم الطروحات');
    await repo.syncOfferingFromCatalog(tx, id, c);
  });
}

export async function createOffering(db: Database, input: OfferingInput): Promise<{ id: number; created: boolean }> {
  return db.transaction(async (tx) => {
    if (input.requestId) {
      const existing = await repo.findOfferingByRequest(tx, input.requestId);
      if (existing) return { id: existing, created: false };
    }
    const same = await repo.findSameOffering(tx, { offeringType: input.offeringType, companyName: input.companyName, date: input.subscriptionStart ?? input.subscriptionEnd ?? input.announcementDate });
    if (same) throw new FinancialRuleError('DUPLICATE', 'هذا الطرح مسجل بالفعل (نفس الشركة والنوع والتاريخ)', { field: 'companyName', offeringId: same });
    return { id: await repo.insertOffering(tx, input), created: true };
  });
}

/** Edit your offering. A calendar copy you change is no longer "official" (your own verification applies) until you take the calendar's terms again. */
export async function updateOffering(db: Database, id: number, input: OfferingInput): Promise<void> {
  await db.transaction(async (tx) => {
    const o = await requireOffering(tx, id, true);
    if (o.offeringType !== input.offeringType && (await repo.offeringInUse(tx, id))) throw new FinancialRuleError('INVALID_STATE', 'لا يتغير نوع طرح عليه طلبات أو حقوق مسجلة', { field: 'offeringType' });
    const same = await repo.findSameOffering(tx, { offeringType: input.offeringType, companyName: input.companyName, date: input.subscriptionStart ?? input.subscriptionEnd ?? input.announcementDate }, id);
    if (same) throw new FinancialRuleError('DUPLICATE', 'هذا الطرح مسجل بالفعل (نفس الشركة والنوع والتاريخ)', { field: 'companyName', offeringId: same });
    await repo.updateOffering(tx, id, input);
  });
}

export async function setOfferingPhase(db: Database, id: number, phase: OfferingPhase, reason: string | null): Promise<void> {
  await db.transaction(async (tx) => {
    await requireOffering(tx, id, true);
    await repo.setOfferingPhase(tx, id, phase, reason);
  });
}

export async function deleteOffering(db: Database, id: number): Promise<void> {
  await db.transaction(async (tx) => {
    await requireOffering(tx, id, true);
    if (await repo.offeringInUse(tx, id)) throw new FinancialRuleError('IN_USE', 'على هذا الطرح طلبات أو حقوق مسجلة؛ ألغه بدلاً من حذفه');
    await repo.deleteOffering(tx, id);
  });
}

// ---------------------------------------------------------------- eligibility (rights)

/** Per holding of the offering's stock: the shares held at the entitlement date (from your records) and the theoretical entitlement — never today's holding. */
async function eligibilityRows(q: Queryable, o: InvestmentOffering, today: IsoDate, rightsActions: { id: number; assetId: number }[]): Promise<EligibilityRow[]> {
  if (o.offeringType !== 'rights' || !o.symbol) return [];
  const portfolios = new Map((await invRepo.listPortfolios(q)).filter((p) => p.status === 'active').map((p) => [p.id, p.name]));
  const date = entitlementDate({ exDate: o.exDate, recordDate: o.recordDate, effectiveDate: null });
  const rows: EligibilityRow[] = [];
  for (const a of (await assetSymbols(q)).filter((x) => x.symbol === o.symbol && portfolios.has(x.portfolioId))) {
    const base = { portfolioId: a.portfolioId, portfolioName: portfolios.get(a.portfolioId)!, assetId: a.id, assetName: a.name, symbol: a.symbol, entitlementDate: date, actionId: rightsActions.find((r) => r.assetId === a.id)?.id ?? null };
    if (!o.ratioNew || !o.ratioBase) rows.push({ ...base, status: 'unverified', reason: 'لم تُحدد نسبة الاكتتاب في شروط الطرح', result: null });
    else if (!date) rows.push({ ...base, status: 'unverified', reason: 'لم يُحدد تاريخ الاستحقاق أو القيد في الشروط', result: null });
    else if (date > today) rows.push({ ...base, status: 'unverified', reason: `يُحدد الرصيد المستحق في نهاية ${date}؛ رصيدك الحالي لا يُستخدم بدلاً منه`, result: null });
    else {
      const held = (await heldOnDate(q, a.id, date)).quantity;
      rows.push({
        ...base,
        status: 'theoretical',
        reason: new FinanceDecimal(held).isZero() ? `لم يكن لديك أسهم في نهاية ${date} حسب سجلاتك` : null,
        result: subscriptionEntitlement(held, o),
      });
    }
  }
  return rows;
}

/** Record your rights entitlement from the offering's terms (a rights corporate action on the stock). */
export async function recordEntitlement(db: Database, offeringId: number, input: OfferingEntitlementInput, today: IsoDate): Promise<number> {
  const o = await requireOffering(db, offeringId);
  if (o.offeringType !== 'rights') throw new FinancialRuleError('INVALID_STATE', 'الأحقية بالحقوق لطروحات زيادة رأس المال فقط');
  if (o.phase === 'cancelled') throw new FinancialRuleError('INVALID_STATE', 'الطرح ملغى');
  if (!o.ratioNew || !o.ratioBase || !o.offerPrice) throw new FinancialRuleError('INVALID_STATE', 'أكمل شروط الطرح أولاً: نسبة الاكتتاب وسعره');
  const asset = (await assetSymbols(db)).find((a) => a.id === input.assetId);
  if (!asset) throw new NotFoundError('السهم غير موجود');
  if (!o.symbol || asset.symbol !== o.symbol) throw new FinancialRuleError('INVALID_REFERENCE', 'اختر سهماً رمزه هو رمز الشركة في الطرح', { field: 'assetId' });
  const date = entitlementDate({ exDate: o.exDate, recordDate: o.recordDate, effectiveDate: null });
  let held: string | null = null;
  if (date && date <= today) held = (await heldOnDate(db, asset.id, date)).quantity;
  if (input.eligibility === 'theoretical') {
    if (held === null) throw new FinancialRuleError('INVALID_STATE', 'لا تُحسب الأحقية قبل تاريخ الاستحقاق؛ أكد عدد الأسهم من كشف السمسار', { field: 'eligibility' });
    if (!new FinanceDecimal(held).eq(input.eligibleQuantity)) {
      throw new FinancialRuleError('INVALID_INPUT', `رصيدك المسجل في نهاية ${date}: ${q4(held)} سهم — استخدمه، أو أكد عدداً آخر من كشف السمسار`, { field: 'eligibleQuantity', held: q4(held) });
    }
  }
  const action = validate(corporateActionSchema, {
    actionType: 'rights',
    assetId: asset.id,
    announcementDate: o.announcementDate,
    exDate: o.exDate,
    recordDate: o.recordDate,
    effectiveDate: null,
    ratioNew: o.ratioNew,
    ratioBase: o.ratioBase,
    eligibleQuantity: input.eligibleQuantity,
    subscriptionPrice: o.offerPrice,
    subscriptionStart: o.subscriptionStart,
    subscriptionEnd: o.subscriptionEnd,
    fractionTreatment: o.entitlementRounding ?? 'round_down',
    source: 'manual',
    sourceReference: (o.prospectusUrl ?? o.sourceName ?? '').slice(0, 300) || null,
    verification: o.verification === 'unverified' ? 'unverified' : 'user_verified',
    notes: `من طرح «${o.companyName}»`.slice(0, 500),
    requestId: input.requestId,
  });
  const basis = {
    entitlementDate: date,
    heldOnRecords: held === null ? null : q4(held),
    eligibleQuantity: q4(input.eligibleQuantity),
    ratio: `${o.ratioNew}:${o.ratioBase}`,
    rounding: o.entitlementRounding ?? 'round_down (افتراض — الشروط لم تحدد)',
    quantityStep: o.quantityStep,
    minQuantity: o.minQuantity,
    offerPrice: o.offerPrice,
    offeringVerification: o.verification,
    calculatedOn: today,
  };
  const r = await createAction(db, action, false, today, {
    offeringId: o.id,
    eligibilityStatus: input.eligibility,
    eligibilityBasis: basis,
    rightsTradable: o.rightsTradable,
    rightsSymbol: o.rightsSymbol,
    rightsTradingStart: o.rightsTradingStart,
    rightsTradingEnd: o.rightsTradingEnd,
  });
  return r.id;
}

/** Confirm the eligible shares from your broker's statement (never more than your records hold at the entitlement date, never less than what is used). */
export async function confirmEligibility(db: Database, actionId: number, eligibleQuantity: string, today: IsoDate): Promise<number> {
  return db.transaction(async (tx) => {
    const pre = await requireRights(tx, actionId);
    await requirePortfolio(tx, pre.portfolioId, true);
    const a = await requireRights(tx, actionId, true);
    if (a.status === 'cancelled') throw new FinancialRuleError('INVALID_STATE', 'حق الاكتتاب ملغى');
    const date = entitlementDate(a);
    let held: string | null = null;
    if (date && date <= today) {
      held = (await heldOnDate(tx, a.assetId, date)).quantity;
      if (new FinanceDecimal(eligibleQuantity).gt(held)) throw new FinancialRuleError('INVALID_INPUT', `عدد الأسهم المستحقة أكبر من رصيدك في نهاية ${date} (${q4(held)} سهم)`, { field: 'eligibleQuantity', held: q4(held) });
    }
    const p = await positionOf(tx, a);
    const used = new FinanceDecimal(p.entitled).plus(p.adjustments).minus(p.remaining);
    const entitled = rightsEntitlement(eligibleQuantity, a.ratioNew, a.ratioBase, a.fractionTreatment === 'keep' ? 'keep' : 'round_down').entitled;
    if (new FinanceDecimal(entitled).plus(p.adjustments).lt(used)) throw new FinancialRuleError('INVALID_INPUT', `استُخدم ${q4(used.toFixed(4))} حق بالفعل؛ لا تقل الأحقية عنه`, { field: 'eligibleQuantity' });
    await actionsRepo.setEligibility(tx, actionId, 'confirmed', eligibleQuantity, { ...(a.eligibilityBasis ?? {}), confirmedQuantity: q4(eligibleQuantity), heldOnRecords: held === null ? null : q4(held), confirmedOn: today });
    return actionId;
  });
}

// ---------------------------------------------------------------- applications: reads

type Cash = Awaited<ReturnType<typeof repo.cashOf>>[number];
const ROLES: Record<Cash['type'], SubscriptionCashRole> = { subscription_payment: 'payment', subscription_refund: 'refund', fee: 'charge', buy: 'delivery', deposit: 'funding', withdrawal: 'return' };
const cashRecord = (t: Cash): SubscriptionCashRecord => ({
  transactionId: t.id,
  role: ROLES[t.type],
  date: t.tradeDate,
  amount: t.netAmount,
  quantity: t.quantity,
  reference: t.externalReference,
  walletId: t.walletId,
  walletName: t.walletName,
  notes: t.notes,
  reversedAt: t.reversedAt,
  reversalReason: t.reversalReason,
  createdAt: t.createdAt,
});

interface Bundle {
  app: SubscriptionApplication;
  offering: InvestmentOffering;
  offeringState: OfferingState;
  cash: Cash[];
  allocations: AllocationRecord[];
  financials: ReturnType<typeof applicationFinancials>;
  state: ReturnType<typeof applicationState>;
}

async function bundles(q: Queryable, apps: readonly SubscriptionApplication[], today: IsoDate): Promise<Bundle[]> {
  if (apps.length === 0) return [];
  const ids = apps.map((a) => a.id);
  const [offerings, cash, allocations] = await Promise.all([repo.listOfferings(q), repo.cashOf(q, ids), repo.listAllocations(q, ids)]);
  const byId = new Map(offerings.map((o) => [o.id, o]));
  return apps.map((app) => {
    const offering = byId.get(app.offeringId)!;
    const own = cash.filter((c) => c.subscriptionId === app.id);
    const allocs = allocations.filter((l) => l.applicationId === app.id);
    const financials = applicationFinancials(app, own, allocs);
    const oState = offeringState(offering, today);
    return { app, offering, offeringState: oState, cash: own, allocations: allocs, financials, state: applicationState(app.status, financials, oState) };
  });
}

const summaryOf = (b: Bundle): ApplicationSummary => ({
  id: b.app.id,
  offeringId: b.offering.id,
  companyName: b.offering.companyName,
  symbol: b.offering.symbol,
  offeringType: b.offering.offeringType,
  exchange: b.offering.exchange,
  portfolioId: b.app.portfolioId,
  portfolioName: b.app.portfolioName,
  applicationDate: b.app.applicationDate,
  requestedQuantity: b.app.requestedQuantity,
  subscriptionPrice: b.app.subscriptionPrice,
  grossAmount: b.app.grossAmount,
  status: b.app.status,
  state: b.state,
  group: APPLICATION_STATE_GROUPS[b.state],
  historical: b.app.historical,
  verification: b.app.verification,
  financials: b.financials,
});

function matches(s: ApplicationSummary, f: ApplicationsQuery): boolean {
  const text = f.search?.toLowerCase();
  return (
    (!f.offeringId || s.offeringId === f.offeringId) &&
    (!f.portfolioId || s.portfolioId === f.portfolioId) &&
    (!f.type || s.offeringType === f.type) &&
    (!f.group || s.group === f.group) &&
    (!f.state || s.state === f.state) &&
    (!f.exchange || s.exchange === f.exchange) &&
    (!f.from || s.applicationDate >= f.from) &&
    (!f.to || s.applicationDate <= f.to) &&
    (!text || s.companyName.toLowerCase().includes(text) || (s.symbol ?? '').toLowerCase().includes(text))
  );
}

export async function listApplications(q: Queryable, today: IsoDate, f: ApplicationsQuery): Promise<ApplicationSummary[]> {
  return (await bundles(q, await repo.listApplications(q), today)).map(summaryOf).filter((s) => matches(s, f));
}

/** Purchases already recorded that may be this application's shares (same holding or the subscription price, from the application date). */
async function candidatesFor(q: Queryable, app: SubscriptionApplication, offering: InvestmentOffering, today: IsoDate): Promise<PurchaseCandidate[]> {
  const assets = (await assetSymbols(q, app.portfolioId)).filter((a) => a.id === app.assetId || (offering.symbol && a.symbol === offering.symbol)).map((a) => a.id);
  const rows = await repo.purchasesNear(q, app.portfolioId, null, addDays(app.applicationDate, -7), today);
  return rows
    .filter((r) => assets.includes(r.assetId) || new FinanceDecimal(r.unitPrice).eq(app.subscriptionPrice))
    .map((r) => ({ transactionId: r.transactionId, assetId: r.assetId, assetName: r.assetName, tradeDate: r.tradeDate, quantity: r.quantity, unitPrice: r.unitPrice, netAmount: r.netAmount, linked: r.linked }));
}

export async function applicationDetail(q: Queryable, id: number, today: IsoDate): Promise<ApplicationDetail> {
  const app = await requireApplication(q, id);
  const [b] = await bundles(q, [app], today);
  const portfolio = await requirePortfolio(q, app.portfolioId);
  const cash = replayInvestments(await invRepo.listTransactions(q, app.portfolioId), { events: await eventsOf(q, app.portfolioId) }).state.cash.toString();
  const rights = app.rightsActionId ? ((await rightsViews(q, [await requireRights(q, app.rightsActionId)], today))[0] ?? null) : null;
  return {
    application: app,
    offering: b!.offering,
    offeringState: b!.offeringState,
    state: b!.state,
    financials: b!.financials,
    allocations: b!.allocations,
    cash: b!.cash.map(cashRecord),
    rights,
    nextSteps: applicationNextSteps(app.status, b!.financials, b!.offeringState, b!.offering.paymentDeadline, today),
    candidates: app.status === 'draft' ? [] : await candidatesFor(q, app, b!.offering, today),
    portfolio: { id: portfolio.id, name: portfolio.name, fundingMode: portfolio.fundingMode, cash, archived: portfolio.status !== 'active' },
    assets: (await assetSymbols(q, app.portfolioId)).map(({ id: assetId, name, symbol }) => ({ id: assetId, name, symbol })),
    history: await repo.auditOf(q, 'investment_subscription_applications', id),
  };
}

export async function offeringDetail(q: Queryable, id: number, today: IsoDate): Promise<OfferingDetail> {
  const o = await requireOffering(q, id);
  const catalog = o.catalogId ? await repo.getCatalog(q, o.catalogId) : null;
  const apps = await bundles(q, await repo.listApplications(q, { offeringId: id }), today);
  const rights = await listRights(q, today, { offeringId: id });
  return {
    offering: o,
    state: offeringState(o, today),
    catalog: catalog ? { id: catalog.id, updatedAt: catalog.updatedAt, changed: changed(o, catalog), status: catalog.status } : null,
    eligibility: await eligibilityRows(
      q,
      o,
      today,
      rights.filter((r) => r.action.status !== 'cancelled').map((r) => ({ id: r.action.id, assetId: r.action.assetId })),
    ),
    applications: apps.map(summaryOf),
    rights,
    history: await repo.auditOf(q, 'investment_offerings', id),
  };
}

/** Every money movement of every application (payments, refunds, kept charges, deliveries, wallet moves). */
export async function cashLedger(q: Queryable): Promise<SubscriptionCashRow[]> {
  const apps = await repo.listApplications(q);
  const offerings = new Map((await repo.listOfferings(q)).map((o) => [o.id, o]));
  const byApp = new Map(apps.map((a) => [a.id, a]));
  return (await repo.cashOf(q, apps.map((a) => a.id)))
    .map((t) => {
      const a = byApp.get(t.subscriptionId)!;
      const o = offerings.get(a.offeringId)!;
      return { ...cashRecord(t), applicationId: a.id, offeringId: o.id, companyName: o.companyName, symbol: o.symbol, portfolioId: a.portfolioId, portfolioName: a.portfolioName };
    })
    .sort((x, y) => y.date.localeCompare(x.date) || y.transactionId - x.transactionId);
}

export async function overview(q: Queryable, today: IsoDate, f: ApplicationsQuery): Promise<SubscriptionsOverview> {
  const all = await bundles(q, await repo.listApplications(q), today);
  const list = all.filter((b) => matches(summaryOf(b), f));
  const submitted = list.filter((b) => b.app.submittedAt !== null);
  const sum = (pick: (b: Bundle) => string | null, from = submitted) => Money.sum(from.map(pick).filter((v): v is string => v !== null)).toString();
  const qty = (pick: (b: Bundle) => string | null, from = submitted) => q4(from.reduce((s, b) => s.plus(pick(b) ?? '0'), new FinanceDecimal(0)).toFixed(4));
  const byGroup = { pending: 0, completed: 0, closed: 0 };
  const byState: SubscriptionsOverview['byState'] = {};
  for (const b of list) {
    byGroup[APPLICATION_STATE_GROUPS[b.state]]++;
    byState[b.state] = (byState[b.state] ?? 0) + 1;
  }
  const open = submitted.filter((b) => b.app.status === 'submitted');
  const rights = (await listRights(q, today)).filter((r) => r.action.status !== 'cancelled');
  const rq = (pick: (p: (typeof rights)[number]['position']) => string) => q4(rights.reduce((s, r) => s.plus(pick(r.position)), new FinanceDecimal(0)).toFixed(4));
  const offerings = await repo.listOfferings(q);
  return {
    actual: {
      applications: submitted.length,
      requestedAmount: sum((b) => b.app.grossAmount),
      paid: sum((b) => b.financials.paid),
      refundsReceived: sum((b) => b.financials.refunded),
      retained: sum((b) => b.financials.retained),
      allocatedShares: qty((b) => b.financials.allocatedQuantity),
      deliveredShares: qty((b) => new FinanceDecimal(b.financials.deliveredQuantity).plus(b.financials.linkedQuantity).toFixed(4)),
      acquisitionCost: sum((b) => Money.of(b.financials.deliveredCost).plus(b.financials.linkedCost).toString()),
      unallocatedShares: qty((b) => b.financials.unallocatedQuantity),
    },
    pending: {
      held: sum((b) => (Money.of(b.financials.held).isPositive() ? b.financials.held : null)),
      refundsPending: sum((b) => b.financials.expectedRefund),
      outstandingPayments: sum((b) => (b.financials.allocationStatus === 'not_announced' ? b.financials.outstanding : null), open),
      undeliveredShares: qty((b) => b.financials.undeliveredQuantity),
    },
    byGroup,
    byState,
    rights: {
      active: rights.filter((r) => new FinanceDecimal(r.position.remaining).gt(0)).length,
      entitled: rq((p) => new FinanceDecimal(p.entitled).plus(p.adjustments).toFixed(4)),
      exercised: rq((p) => p.exercised),
      sold: rq((p) => p.sold),
      expired: rq((p) => p.expired),
      remaining: rq((p) => p.remaining),
      saleProceeds: Money.sum(rights.map((r) => r.position.saleProceeds)).toString(),
    },
    applications: list.map(summaryOf),
    unverified: { offerings: offerings.filter((o) => o.verification === 'unverified').length, applications: list.filter((b) => b.app.verification === 'unverified').length },
    exchanges: [...new Set(offerings.map((o) => o.exchange))].sort(),
  };
}

// ---------------------------------------------------------------- applications: writes

async function checkApplicationTerms(
  q: Queryable,
  o: InvestmentOffering,
  portfolioId: number,
  v: { requestedQuantity: string; rightsActionId: number | null; rightsQuantity: string | null; subscriptionPrice: string | null; historical: boolean },
): Promise<string> {
  if (o.phase === 'cancelled') throw new FinancialRuleError('INVALID_STATE', 'الطرح ملغى');
  const price = v.subscriptionPrice ?? o.offerPrice;
  if (!price) throw new FinancialRuleError('INVALID_INPUT', 'سعر الطرح غير محدد في الشروط؛ أدخل سعر الاكتتاب', { field: 'subscriptionPrice' });
  const issue = quantityIssues(o, v.requestedQuantity, price)[0];
  if (issue) throw new FinancialRuleError('INVALID_INPUT', issue.message, { field: issue.field });
  if (v.rightsActionId) {
    const r = await requireRights(q, v.rightsActionId);
    if (r.offeringId !== o.id || r.portfolioId !== portfolioId) throw new FinancialRuleError('INVALID_REFERENCE', 'حق الاكتتاب المختار لا يخص هذا الطرح وهذه المحفظة', { field: 'rightsActionId' });
    if (r.status === 'cancelled') throw new FinancialRuleError('INVALID_STATE', 'حق الاكتتاب ملغى', { field: 'rightsActionId' });
  } else if (o.offeringType === 'rights' && !v.historical) {
    throw new FinancialRuleError('INVALID_INPUT', 'الاكتتاب في زيادة رأس المال بالحقوق: سجّل أحقيتك أولاً ثم اختر الحق', { field: 'rightsActionId' });
  }
  const excess = new FinanceDecimal(v.requestedQuantity).minus(v.rightsQuantity ?? (o.offeringType === 'rights' ? v.requestedQuantity : '0'));
  if (o.offeringType === 'rights' && excess.gt(0) && o.excessAllowed !== true) {
    throw new FinancialRuleError('INVALID_INPUT', 'شروط الطرح لا تذكر الاكتتاب في أسهم إضافية (فائض)؛ الكمية لا تزيد عن الأسهم بالحقوق', { field: 'requestedQuantity' });
  }
  return price;
}

export async function createApplication(db: Database, input: ApplicationInput, today: IsoDate): Promise<{ id: number; created: boolean }> {
  return db.transaction(async (tx) => {
    if (input.requestId) {
      const existing = await repo.findApplicationByRequest(tx, input.requestId);
      if (existing) return { id: existing, created: false };
    }
    const portfolio = await requirePortfolio(tx, input.portfolioId, true);
    active(portfolio);
    const o = await requireOffering(tx, input.offeringId);
    notFuture(input.applicationDate, today, 'applicationDate');
    const price = await checkApplicationTerms(tx, o, portfolio.id, input);
    const asset = o.symbol ? ((await assetSymbols(tx, portfolio.id)).find((a) => a.symbol === o.symbol)?.id ?? null) : null;
    const id = await repo.insertApplication(tx, { ...input, subscriptionPrice: price, grossAmount: tradeGross(input.requestedQuantity, price), assetId: asset });
    return { id, created: true };
  });
}

/** A draft changes freely; a submitted application keeps its terms (fees, reference, link, notes and verification stay editable). */
export async function updateApplication(db: Database, id: number, input: ApplicationUpdateInput, today: IsoDate): Promise<void> {
  await db.transaction(async (tx) => {
    const { app } = await lockApplication(tx, id);
    if (app.status === 'cancelled' || app.status === 'rejected') throw new FinancialRuleError('INVALID_STATE', 'الطلب مغلق ولا يُعدَّل');
    if (app.status !== 'draft') {
      const sameTerms =
        input.applicationDate === app.applicationDate &&
        new FinanceDecimal(input.requestedQuantity).eq(app.requestedQuantity) &&
        input.rightsActionId === app.rightsActionId &&
        (input.rightsQuantity === null ? app.rightsQuantity === null : app.rightsQuantity !== null && new FinanceDecimal(input.rightsQuantity).eq(app.rightsQuantity)) &&
        (input.subscriptionPrice === null || new FinanceDecimal(input.subscriptionPrice).eq(app.subscriptionPrice));
      if (!sameTerms) throw new FinancialRuleError('INVALID_STATE', 'قُدِّم الطلب بهذه الكمية والسعر والتاريخ؛ لتغييرها ألغِ الطلب وسجّل غيره', { field: 'requestedQuantity' });
      await repo.updateApplicationInfo(tx, id, input);
      return;
    }
    notFuture(input.applicationDate, today, 'applicationDate');
    const price = await checkApplicationTerms(tx, await requireOffering(tx, app.offeringId), app.portfolioId, { ...input, historical: app.historical });
    await repo.updateApplication(tx, id, { ...input, subscriptionPrice: price, grossAmount: tradeGross(input.requestedQuantity, price) });
  });
}

/** You submitted it to your broker / bank (the app sends nothing): rights used through it count as exercised from now on. */
export async function submitApplication(db: Database, id: number, referenceNumber: string | null, today: IsoDate): Promise<void> {
  await db.transaction(async (tx) => {
    const { app, portfolio } = await lockApplication(tx, id);
    active(portfolio);
    if (app.status !== 'draft') throw new FinancialRuleError('INVALID_STATE', 'الطلب مقدَّم بالفعل');
    const o = await requireOffering(tx, app.offeringId);
    await checkApplicationTerms(tx, o, app.portfolioId, { ...app, historical: app.historical });
    notFuture(app.applicationDate, today, 'applicationDate');
    if (!app.historical) {
      if (o.subscriptionStart && app.applicationDate < o.subscriptionStart) throw new FinancialRuleError('INVALID_INPUT', `فترة الاكتتاب تبدأ ${o.subscriptionStart}؛ عدّل تاريخ الطلب`, { field: 'applicationDate' });
      if (o.subscriptionEnd && app.applicationDate > o.subscriptionEnd) throw new FinancialRuleError('INVALID_INPUT', `انتهت فترة الاكتتاب في ${o.subscriptionEnd}`, { field: 'applicationDate' });
    }
    if (app.rightsActionId && app.rightsQuantity) await reserveForApplication(tx, app.rightsActionId, app.id, app.rightsQuantity, app.applicationDate);
    if (!(await repo.setApplicationStatus(tx, id, 'draft', 'submitted', { referenceNumber }))) throw new FinancialRuleError('INVALID_STATE', 'الطلب مقدَّم بالفعل');
  });
}

async function closeApplication(db: Database, id: number, to: 'rejected' | 'cancelled', reason: string): Promise<void> {
  await db.transaction(async (tx) => {
    const { app } = await lockApplication(tx, id);
    const allowed = to === 'cancelled' ? ['draft', 'submitted'] : ['submitted'];
    if (!allowed.includes(app.status)) throw new FinancialRuleError('INVALID_STATE', to === 'rejected' ? 'يُسجَّل الرفض لطلب مقدَّم فقط' : 'الطلب مغلق بالفعل');
    const [b] = await bundles(tx, [app], '9999-12-31');
    if (new FinanceDecimal(b!.financials.deliveredQuantity).plus(b!.financials.linkedQuantity).gt(0)) {
      throw new FinancialRuleError('INVALID_STATE', 'استُلمت أسهم من هذا الطلب؛ ألغِ الاستلام أولاً');
    }
    if (b!.allocations.some((l) => !l.voidedAt)) throw new FinancialRuleError('INVALID_STATE', 'سُجلت نتيجة تخصيص لهذا الطلب؛ ألغها أولاً');
    await releaseForApplication(tx, id, `${to === 'rejected' ? 'رُفض' : 'أُلغي'} طلب الاكتتاب: ${reason}`);
    if (!(await repo.setApplicationStatus(tx, id, app.status, to, { reason }))) throw new FinancialRuleError('INVALID_STATE', 'تغيرت حالة الطلب؛ أعد المحاولة');
  });
}
export const cancelApplication = (db: Database, id: number, reason: string) => closeApplication(db, id, 'cancelled', reason);
export const rejectApplication = (db: Database, id: number, reason: string) => closeApplication(db, id, 'rejected', reason);

export async function deleteApplication(db: Database, id: number): Promise<void> {
  await db.transaction(async (tx) => {
    const { app } = await lockApplication(tx, id);
    if (app.status !== 'draft') throw new FinancialRuleError('INVALID_STATE', 'تُحذف المسودات فقط؛ ألغِ الطلب المقدَّم بدلاً من حذفه');
    await repo.deleteApplication(tx, id);
  });
}

/** Load the application's figures inside the write (after the locks). */
async function figures(tx: Queryable, app: SubscriptionApplication) {
  return (await bundles(tx, [app], '9999-12-31'))[0]!;
}

const sameRequest = async (tx: Queryable, requestId: string | undefined) => (requestId ? await invRepo.findTransactionByRequestId(tx, requestId) : null);

async function checkReference(tx: Queryable, app: SubscriptionApplication, type: 'subscription_payment' | 'subscription_refund', reference: string | null) {
  if (!reference) return;
  const own = await repo.cashOf(tx, [app.id]);
  if (own.some((t) => t.type === type && !t.reversedAt && t.externalReference?.trim().toLowerCase() === reference.trim().toLowerCase())) {
    throw new FinancialRuleError('DUPLICATE', 'هذا المرجع مسجل بالفعل لهذا الطلب — هل سجّلت هذه العملية من قبل؟', { field: 'reference' });
  }
}

/** A confirmed payment: portfolio cash → held for the application (from a wallet: a deposit first; new capital: a stand-alone deposit). */
export async function recordPayment(db: Database, id: number, input: SubscriptionPaymentInput, today: IsoDate): Promise<number> {
  return db.transaction(async (tx) => {
    if (await sameRequest(tx, input.requestId)) return id;
    const { app, portfolio } = await lockApplication(tx, id);
    if (app.status !== 'submitted') throw new FinancialRuleError('INVALID_STATE', app.status === 'draft' ? 'سجّل تقديم الطلب أولاً، ثم الدفع' : 'الطلب مغلق');
    notFuture(input.date, today);
    if (input.date < app.applicationDate) throw new FinancialRuleError('INVALID_INPUT', `الدفع في أو بعد تاريخ الطلب (${app.applicationDate})`, { field: 'date' });
    // A bank reference recorded before: most likely the same payment entered twice.
    await checkReference(tx, app, 'subscription_payment', input.reference);
    const b = await figures(tx, app);
    if (b.allocations.some((l) => l.linkedExisting && !l.voidedAt)) throw new FinancialRuleError('INVALID_STATE', 'أسهم هذا الطلب مربوطة بعملية شراء مسجلة سابقاً (دُفعت من نقدية المحفظة)؛ لا يُسجَّل دفع إضافي');
    const cap = Money.max(b.financials.requiredFunding, b.financials.allocatedCost).minus(b.financials.paid);
    if (Money.of(input.amount).gt(cap)) {
      throw new FinancialRuleError('INVALID_INPUT', `المبلغ أكبر من المتبقي للطلب (${Money.max(cap, Money.zero()).toString()} ج.م). إن احتسبت الجهة رسوماً أكثر، عدّل الرسوم المتوقعة أولاً.`, { field: 'amount' });
    }
    const o = await requireOffering(tx, app.offeringId);
    const base = { portfolioId: portfolio.id, assetId: null, tradeTime: null, quantity: null, unitPrice: null, fees: '0.00', taxes: '0.00', correctsId: null, subscriptionId: app.id, tradeDate: input.date };
    const entries: invRepo.TransactionValues[] = [];
    if (input.source !== 'portfolio_cash') {
      entries.push({ ...base, type: 'deposit', grossAmount: input.amount, netAmount: input.amount, walletId: input.source === 'wallet' ? input.walletId : null, requestId: null, notes: `تمويل اكتتاب «${o.companyName}»` });
    }
    entries.push({
      ...base,
      type: 'subscription_payment',
      grossAmount: input.amount,
      netAmount: input.amount,
      walletId: null,
      requestId: input.requestId ?? null,
      externalReference: input.reference,
      notes: input.notes ?? `دفع اكتتاب «${o.companyName}»`,
    });
    await insertEntries(tx, portfolio, entries);
    return id;
  });
}

/** A refund received (never before the result is final, or the application closed): held → portfolio cash (or on to a wallet). */
export async function recordRefund(db: Database, id: number, input: SubscriptionRefundInput, today: IsoDate): Promise<number> {
  return db.transaction(async (tx) => {
    if (await sameRequest(tx, input.requestId)) return id;
    const { app, portfolio } = await lockApplication(tx, id);
    if (app.status === 'draft' || app.status === 'completed') throw new FinancialRuleError('INVALID_STATE', app.status === 'draft' ? 'الطلب مسودة' : 'الطلب مكتمل؛ أعد فتحه أولاً');
    notFuture(input.date, today);
    await checkReference(tx, app, 'subscription_refund', input.reference);
    const b = await figures(tx, app);
    if (b.financials.expectedRefund === null) throw new FinancialRuleError('INVALID_STATE', 'سجّل أن نتيجة التخصيص نهائية أولاً؛ قبلها لا يُعرف مبلغ الاسترداد');
    if (Money.of(input.amount).gt(b.financials.expectedRefund)) throw new FinancialRuleError('INVALID_INPUT', `المستحق للاسترداد ${b.financials.expectedRefund} ج.م فقط (المحجوز ناقص تكلفة الأسهم غير المستلمة)`, { field: 'amount' });
    const o = await requireOffering(tx, app.offeringId);
    const base = { portfolioId: portfolio.id, assetId: null, tradeTime: null, quantity: null, unitPrice: null, fees: '0.00', taxes: '0.00', correctsId: null, subscriptionId: app.id, tradeDate: input.date };
    const entries: invRepo.TransactionValues[] = [
      {
        ...base,
        type: 'subscription_refund',
        grossAmount: input.amount,
        netAmount: input.amount,
        walletId: null,
        requestId: input.requestId ?? null,
        externalReference: input.reference,
        notes: input.notes ?? `استرداد اكتتاب «${o.companyName}»`,
      },
    ];
    if (input.destination === 'wallet') entries.push({ ...base, type: 'withdrawal', grossAmount: input.amount, netAmount: input.amount, walletId: input.walletId, requestId: null, notes: `استرداد اكتتاب «${o.companyName}» إلى المحفظة` });
    await insertEntries(tx, portfolio, entries);
    return id;
  });
}

/** Charges the issuer / broker kept (not refunded): a cost paid from the held money. */
export async function recordCharge(db: Database, id: number, input: SubscriptionChargeInput, today: IsoDate): Promise<number> {
  return db.transaction(async (tx) => {
    if (await sameRequest(tx, input.requestId)) return id;
    const { app, portfolio } = await lockApplication(tx, id);
    if (app.status === 'draft' || app.status === 'completed') throw new FinancialRuleError('INVALID_STATE', app.status === 'draft' ? 'الطلب مسودة' : 'الطلب مكتمل؛ أعد فتحه أولاً');
    notFuture(input.date, today);
    const b = await figures(tx, app);
    if (b.financials.expectedRefund === null) throw new FinancialRuleError('INVALID_STATE', 'سجّل أن نتيجة التخصيص نهائية أولاً');
    if (Money.of(input.amount).gt(b.financials.expectedRefund)) throw new FinancialRuleError('INVALID_INPUT', `الرسوم أكبر من المبلغ المتبقي المحجوز (${b.financials.expectedRefund} ج.م)`, { field: 'amount' });
    await insertEntries(tx, portfolio, [
      {
        portfolioId: portfolio.id,
        assetId: null,
        type: 'fee',
        tradeDate: input.date,
        tradeTime: null,
        quantity: null,
        unitPrice: null,
        grossAmount: input.amount,
        fees: '0.00',
        taxes: '0.00',
        netAmount: input.amount,
        notes: `رسوم احتُجزت من اكتتاب: ${input.reason}`,
        walletId: null,
        requestId: input.requestId ?? null,
        correctsId: null,
        subscriptionId: app.id,
      },
    ]);
    return id;
  });
}

/** Undo a payment, refund or kept charge: reversed (kept with the reason) together with the wallet move recorded with it. */
export async function undoCash(db: Database, id: number, transactionId: number, reason: string): Promise<number> {
  return db.transaction(async (tx) => {
    const { app } = await lockApplication(tx, id);
    if (app.status === 'completed') throw new FinancialRuleError('INVALID_STATE', 'الطلب مكتمل؛ أعد فتحه أولاً');
    const own = await repo.cashOf(tx, [app.id]);
    const t = own.find((x) => x.id === transactionId);
    if (!t || !['subscription_payment', 'subscription_refund', 'fee'].includes(t.type)) throw new NotFoundError('العملية غير موجودة في هذا الطلب');
    if (t.reversedAt) throw new FinancialRuleError('INVALID_STATE', 'هذه العملية معكوسة بالفعل');
    // The deposit / withdrawal recorded in the same request (same time).
    const pair = own.find((x) => !x.reversedAt && (x.type === 'deposit' || x.type === 'withdrawal') && x.createdAt === t.createdAt && x.tradeDate === t.tradeDate && x.netAmount === t.netAmount);
    // Cash must hold after each step: a payment is undone before its deposit, a refund after its withdrawal.
    const order = t.type === 'subscription_refund' ? [pair, t] : [t, pair];
    for (const x of order) if (x) await reverseChecked(tx, (await invRepo.getTransaction(tx, x.id))!, reason);
    return id;
  });
}

// ---------------------------------------------------------------- allocation and delivery

export async function recordAllocation(db: Database, id: number, input: AllocationResultInput, today: IsoDate): Promise<number> {
  return db.transaction(async (tx) => {
    if (input.requestId) {
      const existing = await repo.findAllocationByRequest(tx, input.requestId);
      if (existing) return existing;
    }
    const { app } = await lockApplication(tx, id);
    if (app.status !== 'submitted') throw new FinancialRuleError('INVALID_STATE', app.status === 'draft' ? 'سجّل تقديم الطلب أولاً' : 'الطلب مغلق');
    if (app.allocationFinalOn) throw new FinancialRuleError('INVALID_STATE', 'نتيجة التخصيص مسجلة كنهائية؛ ألغِ ذلك أولاً لإضافة نتيجة');
    notFuture(input.resultDate, today, 'resultDate');
    if (input.resultDate < app.applicationDate) throw new FinancialRuleError('INVALID_INPUT', `النتيجة بعد تاريخ الطلب (${app.applicationDate})`, { field: 'resultDate' });
    const b = await figures(tx, app);
    const total = new FinanceDecimal(b.financials.allocatedQuantity).plus(input.quantity);
    if (total.gt(app.requestedQuantity)) throw new FinancialRuleError('INVALID_INPUT', `المخصص لا يزيد عن المطلوب (${q4(app.requestedQuantity)} سهم؛ مسجل ${b.financials.allocatedQuantity})`, { field: 'quantity' });
    const unitPrice = input.unitPrice ?? app.subscriptionPrice;
    return repo.insertAllocation(tx, id, { ...input, unitPrice, grossAmount: tradeGross(input.quantity, unitPrice) });
  });
}

export async function voidAllocation(db: Database, allocationId: number, reason: string): Promise<number> {
  return db.transaction(async (tx) => {
    const pre = await repo.getAllocation(tx, allocationId);
    if (!pre) throw new NotFoundError('نتيجة التخصيص غير موجودة');
    const { app } = await lockApplication(tx, pre.applicationId);
    if (app.status === 'completed') throw new FinancialRuleError('INVALID_STATE', 'الطلب مكتمل؛ أعد فتحه أولاً');
    if (app.allocationFinalOn) throw new FinancialRuleError('INVALID_STATE', 'نتيجة التخصيص مسجلة كنهائية؛ ألغِ ذلك أولاً');
    const l = await repo.getAllocation(tx, allocationId, true);
    if (l!.transactionId) throw new FinancialRuleError('INVALID_STATE', 'استُلمت أسهم هذه النتيجة؛ ألغِ الاستلام أولاً');
    if (!(await repo.voidAllocation(tx, allocationId, reason))) throw new FinancialRuleError('INVALID_STATE', 'النتيجة ملغاة بالفعل');
    return app.id;
  });
}

/** The allocation result is final (the official result; zero allocation included): unallocated quantity and refunds can now be stated. */
export async function finalizeAllocation(db: Database, id: number, v: { date: IsoDate; reference: string | null }, today: IsoDate): Promise<void> {
  await db.transaction(async (tx) => {
    const { app } = await lockApplication(tx, id);
    if (app.status !== 'submitted') throw new FinancialRuleError('INVALID_STATE', app.status === 'draft' ? 'سجّل تقديم الطلب أولاً' : 'الطلب مغلق');
    if (app.allocationFinalOn) throw new FinancialRuleError('INVALID_STATE', 'النتيجة مسجلة كنهائية بالفعل');
    notFuture(v.date, today);
    const b = await figures(tx, app);
    const last = b.allocations.filter((l) => !l.voidedAt).reduce<string>((m, l) => (l.resultDate > m ? l.resultDate : m), app.applicationDate);
    if (v.date < last) throw new FinancialRuleError('INVALID_INPUT', `النتيجة النهائية في أو بعد ${last}`, { field: 'date' });
    await repo.setAllocationFinal(tx, id, v);
  });
}

export async function reopenAllocation(db: Database, id: number): Promise<void> {
  await db.transaction(async (tx) => {
    const { app } = await lockApplication(tx, id);
    if (app.status !== 'submitted' || !app.allocationFinalOn) throw new FinancialRuleError('INVALID_STATE', app.status === 'completed' ? 'الطلب مكتمل؛ أعد فتحه أولاً' : 'النتيجة ليست نهائية');
    const b = await figures(tx, app);
    if (Money.of(b.financials.refunded).isPositive() || Money.of(b.financials.retained).isPositive()) throw new FinancialRuleError('INVALID_STATE', 'سُجل استرداد أو رسوم محتجزة بناءً على النتيجة؛ ألغها أولاً');
    await repo.setAllocationFinal(tx, id, null);
  });
}

/** The holding the delivered shares go to: chosen, or found / created by name and symbol in the application's portfolio. */
async function deliveryAsset(tx: Queryable, app: SubscriptionApplication, o: InvestmentOffering, input: AllocationDeliveryInput): Promise<number> {
  const assets = await assetSymbols(tx, app.portfolioId);
  if (input.assetId) {
    if (!assets.some((a) => a.id === input.assetId)) throw new FinancialRuleError('INVALID_REFERENCE', 'السهم المحدد لا يخص محفظة الطلب', { field: 'assetId' });
    return input.assetId;
  }
  const symbol = input.newAssetSymbol ?? o.symbol;
  const existing = assets.find((a) => (symbol && a.symbol === symbol) || a.name.trim().toLowerCase() === (input.newAssetName ?? '').trim().toLowerCase());
  if (existing) return existing.id;
  const security = symbol ? (await invRepo.searchSecurities(tx, symbol, false, 5)).find((s) => s.symbol === symbol) : undefined;
  return invRepo.insertAsset(tx, { portfolioId: app.portfolioId, name: input.newAssetName!, symbol, securityId: security?.id ?? null, priceSource: 'manual', sector: null });
}

/**
 * The allocated shares arrived: a purchase at the charged price (+ fees and
 * taxes) paid from the money held for the application — once. A purchase
 * already in your records that looks like this delivery stops it unless you
 * confirm it is a different one (or link it instead).
 */
export async function deliverAllocation(db: Database, allocationId: number, input: AllocationDeliveryInput, today: IsoDate): Promise<number> {
  return db.transaction(async (tx) => {
    const pre = await repo.getAllocation(tx, allocationId);
    if (!pre) throw new NotFoundError('نتيجة التخصيص غير موجودة');
    if (input.requestId) {
      const again = await invRepo.findTransactionByRequestId(tx, input.requestId);
      if (again && again.id === pre.transactionId) return pre.applicationId;
    }
    const { app, portfolio } = await lockApplication(tx, pre.applicationId);
    active(portfolio);
    const l = (await repo.getAllocation(tx, allocationId, true))!;
    if (l.voidedAt) throw new FinancialRuleError('INVALID_STATE', 'نتيجة التخصيص ملغاة');
    if (l.transactionId) throw new FinancialRuleError('INVALID_STATE', 'استُلمت أسهم هذه النتيجة بالفعل');
    if (app.status !== 'submitted') throw new FinancialRuleError('INVALID_STATE', 'الطلب مغلق');
    notFuture(input.deliveredOn, today, 'deliveredOn');
    if (input.deliveredOn < l.resultDate) throw new FinancialRuleError('INVALID_INPUT', `الاستلام في أو بعد تاريخ النتيجة (${l.resultDate})`, { field: 'deliveredOn' });
    const o = await requireOffering(tx, app.offeringId);
    const assetId = await deliveryAsset(tx, app, o, input);
    if (!input.confirmNotDuplicate) {
      const near = await repo.purchasesNear(tx, app.portfolioId, assetId, addDays(input.deliveredOn, -30), addDays(input.deliveredOn, 30));
      const dup = near.find((t) => !t.linked && isLikelySameDelivery(t, { quantity: l.quantity, unitPrice: l.unitPrice, deliveredOn: input.deliveredOn }));
      if (dup) {
        throw new FinancialRuleError('DUPLICATE', `توجد عملية شراء مسجلة (${q4(dup.quantity)} سهم بتاريخ ${dup.tradeDate}) قد تكون هذه الأسهم نفسها — اربطها بدلاً من إضافة أسهم جديدة، أو أكد أنها عملية أخرى`, {
          field: 'confirmNotDuplicate',
          transactionId: dup.transactionId,
        });
      }
    }
    const [txId] = await insertEntries(tx, portfolio, [
      {
        portfolioId: portfolio.id,
        assetId,
        type: 'buy',
        tradeDate: input.deliveredOn,
        tradeTime: null,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        grossAmount: l.grossAmount,
        fees: l.fees,
        taxes: l.taxes,
        netAmount: transactionNet('buy', l.grossAmount, l.fees, l.taxes),
        notes: `أسهم مخصصة من اكتتاب «${o.companyName}»`,
        walletId: null,
        requestId: input.requestId ?? null,
        correctsId: null,
        subscriptionId: app.id,
      },
    ]);
    if (!(await repo.setDelivered(tx, allocationId, txId!, input.deliveredOn, false))) throw new FinancialRuleError('INVALID_STATE', 'استُلمت أسهم هذه النتيجة بالفعل');
    if (!app.assetId) await repo.setApplicationAsset(tx, app.id, assetId);
    return app.id;
  });
}

/**
 * History: these shares are already in your records as a purchase (paid from
 * the portfolio's cash). Link it as the delivery — no new shares, no new
 * cash. Only for an application with no payment recorded here (the purchase
 * already is the payment).
 */
export async function linkAllocation(db: Database, allocationId: number, transactionId: number): Promise<number> {
  return db.transaction(async (tx) => {
    const pre = await repo.getAllocation(tx, allocationId);
    if (!pre) throw new NotFoundError('نتيجة التخصيص غير موجودة');
    const { app } = await lockApplication(tx, pre.applicationId);
    const l = (await repo.getAllocation(tx, allocationId, true))!;
    if (l.voidedAt || l.transactionId) throw new FinancialRuleError('INVALID_STATE', l.voidedAt ? 'نتيجة التخصيص ملغاة' : 'استُلمت أسهم هذه النتيجة بالفعل');
    if (app.status !== 'submitted') throw new FinancialRuleError('INVALID_STATE', 'الطلب مغلق');
    const b = await figures(tx, app);
    if (Money.of(b.financials.paid).isPositive()) throw new FinancialRuleError('INVALID_STATE', 'سُجل دفع لهذا الطلب هنا؛ الربط بعملية سابقة يحسب المبلغ مرتين — سجّل الاستلام بدلاً منه');
    const t = await invRepo.getTransaction(tx, transactionId);
    if (!t || t.portfolioId !== app.portfolioId || t.type !== 'buy' || t.reversedAt) throw new FinancialRuleError('INVALID_REFERENCE', 'اختر عملية شراء قائمة في محفظة الطلب', { field: 'transactionId' });
    const candidate = (await repo.purchasesNear(tx, app.portfolioId, t.assetId, t.tradeDate, t.tradeDate)).find((c) => c.transactionId === t.id);
    if (!candidate || candidate.linked) throw new FinancialRuleError('DUPLICATE', 'هذه العملية مرتبطة بالفعل باكتتاب أو حق آخر', { field: 'transactionId' });
    if (!new FinanceDecimal(t.quantity!).eq(l.quantity)) throw new FinancialRuleError('INVALID_INPUT', `كمية العملية (${q4(t.quantity!)}) لا تساوي الكمية المخصصة (${q4(l.quantity)})`, { field: 'transactionId' });
    if (!(await repo.setDelivered(tx, allocationId, t.id, t.tradeDate, true))) throw new FinancialRuleError('INVALID_STATE', 'استُلمت أسهم هذه النتيجة بالفعل');
    if (!app.assetId) await repo.setApplicationAsset(tx, app.id, t.assetId!);
    return app.id;
  });
}

/** Undo a delivery: the purchase is reversed (kept with the reason) — or, for a linked purchase, only the link is removed. */
export async function undoDelivery(db: Database, allocationId: number, reason: string): Promise<number> {
  return db.transaction(async (tx) => {
    const pre = await repo.getAllocation(tx, allocationId);
    if (!pre) throw new NotFoundError('نتيجة التخصيص غير موجودة');
    const { app } = await lockApplication(tx, pre.applicationId);
    const l = (await repo.getAllocation(tx, allocationId, true))!;
    if (!l.transactionId) throw new FinancialRuleError('INVALID_STATE', 'لم تُسجَّل أسهم مستلمة لهذه النتيجة');
    if (app.status === 'completed') throw new FinancialRuleError('INVALID_STATE', 'الطلب مكتمل؛ أعد فتحه أولاً');
    if (l.linkedExisting) await repo.clearDelivery(tx, l.id);
    else await reverseChecked(tx, (await invRepo.getTransaction(tx, l.transactionId))!, reason);
    return app.id;
  });
}

/** Completed: the result is final, every allocation delivered, and nothing is held any more — the records reconcile. */
export async function completeApplication(db: Database, id: number): Promise<void> {
  await db.transaction(async (tx) => {
    const { app } = await lockApplication(tx, id);
    if (app.status !== 'submitted') throw new FinancialRuleError('INVALID_STATE', app.status === 'completed' ? 'الطلب مكتمل بالفعل' : 'الطلب غير مقدَّم أو مغلق');
    if (!app.allocationFinalOn) throw new FinancialRuleError('INVALID_STATE', 'سجّل أن نتيجة التخصيص نهائية أولاً');
    const f = (await figures(tx, app)).financials;
    if (Money.of(f.undeliveredCost).isPositive()) throw new FinancialRuleError('INVALID_STATE', `لم تُسجَّل الأسهم المستلمة بعد (${f.undeliveredQuantity} سهم)`);
    if (!Money.of(f.held).isZero()) {
      throw new FinancialRuleError('INVALID_STATE', `ما زال ${f.held} ج.م محجوزاً لهذا الطلب: سجّل الاسترداد عند استلامه، أو الرسوم المحتجزة إن لم يُرد`, { field: 'amount' });
    }
    if (!(await repo.setApplicationStatus(tx, id, 'submitted', 'completed'))) throw new FinancialRuleError('INVALID_STATE', 'تغيرت حالة الطلب؛ أعد المحاولة');
  });
}

export async function reopenApplication(db: Database, id: number): Promise<void> {
  await db.transaction(async (tx) => {
    const { app } = await lockApplication(tx, id);
    if (app.status !== 'completed') throw new FinancialRuleError('INVALID_STATE', 'الطلب غير مكتمل');
    await repo.reopenApplication(tx, id);
  });
}

/** Your review of a completed subscription: what happened, and what you'd do next time. */
export async function reviewApplication(db: Database, id: number, review: string): Promise<void> {
  await db.transaction(async (tx) => {
    const { app } = await lockApplication(tx, id);
    if (app.status !== 'completed') throw new FinancialRuleError('INVALID_STATE', 'تُكتب المراجعة بعد اكتمال الطلب');
    await repo.setApplicationReview(tx, id, review);
  });
}
