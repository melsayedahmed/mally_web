/**
 * Rights positions: the lifecycle of a rights entitlement (a corporate action
 * of type rights) — exercised (a purchase recorded on the corporate action, or
 * through a subscription application), sold (a rights_sale transaction:
 * cash in, realized in full on the stock — rights carry no cost), expired
 * unused, or adjusted by an official correction.
 *
 * Every change locks the entitlement and checks what is left from all its
 * live movements, so the same rights can never be exercised, sold or expired
 * twice (also under concurrent requests). Movements are voided, never
 * deleted; a sale is undone by reversing its transaction (kept with the
 * reason). Nothing here touches a wallet.
 */
import {
  type CorporateActionRecord,
  FinanceDecimal,
  FinancialRuleError,
  type IsoDate,
  Money,
  type RightsMovementRecord,
  type RightsPosition,
  type RightsPositionView,
  rightsEntitlement,
  rightsPosition,
  tradeGross,
  transactionNet,
} from '@pfm/shared';
import type { z } from 'zod';
import type { rightsAdjustmentSchema, rightsExpirySchema, RightsSaleInput, rightsTermsSchema } from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import * as repo from '../repositories/investment-actions.repo';
import * as subsRepo from '../repositories/investment-subscriptions.repo';
import * as invRepo from '../repositories/investments.repo';
import { insertEntries, requirePortfolio, reverseChecked } from './investments.service';

const q4 = (v: string) => (v.includes('.') ? v.replace(/\.?0+$/, '') : v);

export async function requireRights(q: Queryable, id: number, forUpdate = false): Promise<CorporateActionRecord> {
  const a = await repo.getAction(q, id, forUpdate);
  if (!a || a.actionType !== 'rights') throw new NotFoundError('حق الاكتتاب غير موجود');
  return a;
}

/** Shares the entitlement gives (eligible × ratio, fraction rule). */
export const entitledOf = (a: CorporateActionRecord) => rightsEntitlement(a.eligibleQuantity!, a.ratioNew, a.ratioBase, a.fractionTreatment === 'keep' ? 'keep' : 'round_down').entitled;

/** Positions of these entitlements from their movements, the legacy single exercise and the deliveries of linked applications. */
export async function positionsOf(q: Queryable, actions: readonly CorporateActionRecord[]): Promise<Map<number, { position: RightsPosition; movements: RightsMovementRecord[] }>> {
  const rights = actions.filter((a) => a.actionType === 'rights');
  const movements = await repo.listMovements(
    q,
    rights.map((a) => a.id),
  );
  const appIds = [...new Set(movements.filter((m) => m.applicationId && !m.voidedAt).map((m) => m.applicationId!))];
  const delivered = new Map<number, { net: Money; qty: FinanceDecimal }>();
  for (const t of await subsRepo.cashOf(q, appIds)) {
    if (t.type !== 'buy' || t.reversedAt) continue;
    const d = delivered.get(t.subscriptionId) ?? { net: Money.zero(), qty: new FinanceDecimal(0) };
    delivered.set(t.subscriptionId, { net: d.net.plus(t.netAmount), qty: d.qty.plus(t.quantity ?? 0) });
  }
  const legacyTx = new Map<number, string>();
  for (const a of rights) {
    if (!a.exerciseTransactionId) continue;
    const t = await invRepo.getTransaction(q, a.exerciseTransactionId);
    if (t && !t.reversedAt) legacyTx.set(a.id, t.netAmount);
  }
  const out = new Map<number, { position: RightsPosition; movements: RightsMovementRecord[] }>();
  for (const a of rights) {
    const own = movements.filter((m) => m.actionId === a.id);
    const like = own.map((m) => {
      let applicationCost: string | null = null;
      if (m.applicationId) {
        const d = delivered.get(m.applicationId);
        // The share of the delivered cost that the rights quantity bought (the rest is excess shares).
        if (d && d.qty.gt(0)) applicationCost = d.net.times(FinanceDecimal.min(d.qty, m.quantity).dividedBy(d.qty)).toString();
      }
      return { kind: m.kind, quantity: m.quantity, voidedAt: m.voidedAt, net: m.net, applicationCost };
    });
    const legacy = a.exerciseTransactionId && a.exercisedQuantity && legacyTx.has(a.id) ? { quantity: a.exercisedQuantity, net: legacyTx.get(a.id)! } : null;
    out.set(a.id, { position: rightsPosition(entitledOf(a), a.subscriptionPrice, like, legacy), movements: own });
  }
  return out;
}

export async function positionOf(q: Queryable, a: CorporateActionRecord): Promise<RightsPosition> {
  return (await positionsOf(q, [a])).get(a.id)!.position;
}

/** What may be done with the rights today. */
function abilities(a: CorporateActionRecord, p: RightsPosition, today: IsoDate) {
  const left = new FinanceDecimal(p.remaining).gt(0) && a.status !== 'cancelled';
  const inWindow = (!a.subscriptionStart || today >= a.subscriptionStart) && (!a.subscriptionEnd || today <= a.subscriptionEnd);
  const periodOver = Boolean(a.subscriptionEnd && today > a.subscriptionEnd) && (!a.rightsTradingEnd || today > a.rightsTradingEnd);
  return { canExercise: left && inWindow, canSell: left && a.rightsTradable !== false, canExpire: left && periodOver };
}

export async function rightsViews(q: Queryable, actions: readonly CorporateActionRecord[], today: IsoDate): Promise<RightsPositionView[]> {
  const positions = await positionsOf(q, actions);
  return actions
    .filter((a) => a.actionType === 'rights')
    .map((a) => {
      const { position, movements } = positions.get(a.id)!;
      return { action: a, position, movements, ...abilities(a, position, today) };
    });
}

export async function listRights(q: Queryable, today: IsoDate, f: { offeringId?: number } = {}): Promise<RightsPositionView[]> {
  return rightsViews(q, await repo.listActions(q, { rightsOnly: true, ...f }), today);
}

export async function rightsDetail(q: Queryable, id: number, today: IsoDate): Promise<RightsPositionView> {
  return (await rightsViews(q, [await requireRights(q, id)], today))[0]!;
}

/** Inside a transaction with the entitlement locked: refuse taking more than is left. */
async function checkLeft(q: Queryable, a: CorporateActionRecord, quantity: string, what: string): Promise<RightsPosition> {
  if (a.status === 'cancelled') throw new FinancialRuleError('INVALID_STATE', 'حق الاكتتاب ملغى');
  const p = await positionOf(q, a);
  if (new FinanceDecimal(quantity).gt(p.remaining)) {
    throw new FinancialRuleError('INVALID_INPUT', `${what}: المتبقي من الحقوق ${q4(p.remaining)} فقط (مكتتب ${q4(p.exercised)}، مباع ${q4(p.sold)}، منتهٍ ${q4(p.expired)})`, {
      field: 'quantity',
      remaining: p.remaining,
    });
  }
  return p;
}

const notFuture = (date: IsoDate, today: IsoDate) => {
  if (date > today) throw new FinancialRuleError('INVALID_INPUT', 'التاريخ لا يمكن أن يكون في المستقبل', { field: 'date' });
};

/** Sell rights in the market: cash in for the portfolio, realized in full on the stock (rights carry no cost). */
export async function sellRights(db: Database, id: number, input: RightsSaleInput, today: IsoDate): Promise<number> {
  return db.transaction(async (tx) => {
    if (input.requestId && (await repo.findMovementByRequest(tx, input.requestId))) return id;
    const a = await requireRights(tx, id, true);
    const portfolio = await requirePortfolio(tx, a.portfolioId, true);
    notFuture(input.date, today);
    if (a.rightsTradable === false) throw new FinancialRuleError('INVALID_STATE', 'شروط هذا الحق تمنع تداوله؛ لا يمكن بيعه');
    if (a.rightsTradingStart && input.date < a.rightsTradingStart) throw new FinancialRuleError('INVALID_INPUT', `تداول الحقوق يبدأ ${a.rightsTradingStart}`, { field: 'date' });
    if (a.rightsTradingEnd && input.date > a.rightsTradingEnd) throw new FinancialRuleError('INVALID_INPUT', `انتهى تداول الحقوق في ${a.rightsTradingEnd}`, { field: 'date' });
    await checkLeft(tx, a, input.quantity, 'لا يمكن بيع هذا العدد');
    const gross = tradeGross(input.quantity, input.unitPrice);
    if (Money.of(gross).minus(input.fees).minus(input.taxes).isNegative()) throw new FinancialRuleError('INVALID_INPUT', 'الرسوم والضرائب أكبر من قيمة البيع', { field: 'fees' });
    const [txId] = await insertEntries(tx, portfolio, [
      {
        portfolioId: portfolio.id,
        assetId: a.assetId,
        type: 'rights_sale',
        tradeDate: input.date,
        tradeTime: null,
        quantity: input.quantity,
        unitPrice: input.unitPrice,
        grossAmount: gross,
        fees: input.fees,
        taxes: input.taxes,
        netAmount: transactionNet('rights_sale', gross, input.fees, input.taxes),
        notes: `بيع ${q4(input.quantity)} حق اكتتاب «${a.assetName}» بسعر ${q4(input.unitPrice)} ج.م`,
        walletId: null,
        requestId: null,
        correctsId: null,
        externalReference: input.reference,
      },
    ]);
    await repo.insertMovement(tx, { actionId: id, kind: 'sale', date: input.date, quantity: input.quantity, transactionId: txId, requestId: input.requestId ?? null });
    return id;
  });
}

/** What is left expired unused (once): after the subscription — and trading — period. No cash, no cost. */
export async function expireRights(db: Database, id: number, input: z.output<typeof rightsExpirySchema>, today: IsoDate): Promise<number> {
  return db.transaction(async (tx) => {
    if (input.requestId && (await repo.findMovementByRequest(tx, input.requestId))) return id;
    const a = await requireRights(tx, id, true);
    notFuture(input.date, today);
    const end = [a.subscriptionEnd, a.rightsTradingEnd].filter((d): d is string => Boolean(d)).sort().pop();
    if (!end) throw new FinancialRuleError('INVALID_STATE', 'حدد نهاية فترة الاكتتاب أولاً؛ لا تنتهي الحقوق قبلها');
    if (input.date <= end) throw new FinancialRuleError('INVALID_INPUT', `الحقوق تنتهي بعد ${end}`, { field: 'date' });
    const p = await checkLeft(tx, a, '0', 'انتهاء الحقوق');
    if (!new FinanceDecimal(p.remaining).gt(0)) throw new FinancialRuleError('INVALID_STATE', 'لا توجد حقوق متبقية لتنتهي');
    await repo.insertMovement(tx, { actionId: id, kind: 'expiry', date: input.date, quantity: new FinanceDecimal(p.remaining).toFixed(4), requestId: input.requestId ?? null });
    return id;
  });
}

/** An official correction of the entitlement (+ / −): never below what is already used. */
export async function adjustRights(db: Database, id: number, input: z.output<typeof rightsAdjustmentSchema>, today: IsoDate): Promise<number> {
  return db.transaction(async (tx) => {
    if (input.requestId && (await repo.findMovementByRequest(tx, input.requestId))) return id;
    const a = await requireRights(tx, id, true);
    notFuture(input.date, today);
    if (new FinanceDecimal(input.quantity).isNegative()) await checkLeft(tx, a, new FinanceDecimal(input.quantity).negated().toFixed(4), 'لا يمكن خفض الحقوق بهذا القدر');
    else if (a.status === 'cancelled') throw new FinancialRuleError('INVALID_STATE', 'حق الاكتتاب ملغى');
    await repo.insertMovement(tx, { actionId: id, kind: 'adjustment', date: input.date, quantity: input.quantity, reason: input.reason, requestId: input.requestId ?? null });
    return id;
  });
}

/**
 * Undo a movement: a sale or a recorded exercise purchase is reversed (kept
 * with the reason; the movement is voided with it); an expiry or adjustment
 * is voided. An exercise through an application is undone by cancelling the
 * application.
 */
export async function voidMovement(db: Database, movementId: number, reason: string): Promise<number> {
  return db.transaction(async (tx) => {
    const m = await repo.getMovement(tx, movementId);
    if (!m) throw new NotFoundError('الحركة غير موجودة');
    const a = await requireRights(tx, m.actionId, true);
    await requirePortfolio(tx, a.portfolioId, true);
    if (m.voidedAt) throw new FinancialRuleError('INVALID_STATE', 'الحركة ملغاة بالفعل');
    if (m.applicationId) throw new FinancialRuleError('LINKED_RECORD', 'هذا الاكتتاب مسجل بطلب اكتتاب؛ ألغِ الطلب من «طلباتي»');
    if (m.transactionId) {
      const t = await invRepo.getTransaction(tx, m.transactionId);
      if (!t) throw new NotFoundError('العملية غير موجودة');
      await reverseChecked(tx, t, reason); // voids the movement too
      return a.id;
    }
    if (m.kind === 'adjustment' && new FinanceDecimal(m.quantity).gt(0)) {
      // Removing an increase may not leave less than what is already used.
      await checkLeft(tx, a, m.quantity, 'لا يمكن إلغاء هذه الزيادة لأن الحقوق استُخدمت');
    }
    if (!(await repo.voidMovement(tx, m.id, reason))) throw new FinancialRuleError('INVALID_STATE', 'الحركة ملغاة بالفعل');
    return a.id;
  });
}

export async function setRightsTerms(db: Database, id: number, input: z.output<typeof rightsTermsSchema>): Promise<number> {
  return db.transaction(async (tx) => {
    const a = await requireRights(tx, id, true);
    if (a.status === 'cancelled') throw new FinancialRuleError('INVALID_STATE', 'حق الاكتتاب ملغى');
    await repo.setRightsTerms(tx, id, input);
    return id;
  });
}

// ---------------------------------------------------------------- exercise through an application (called inside the subscription's transaction)

/** Reserve rights for a submitted application: they count as exercised from now on (once per application). */
export async function reserveForApplication(tx: Queryable, actionId: number, applicationId: number, quantity: string, date: IsoDate): Promise<void> {
  if (await repo.movementForApplication(tx, applicationId)) return;
  const a = await requireRights(tx, actionId, true);
  if (a.subscriptionStart && date < a.subscriptionStart) throw new FinancialRuleError('INVALID_INPUT', `فترة الاكتتاب بالحقوق تبدأ ${a.subscriptionStart}`, { field: 'applicationDate' });
  if (a.subscriptionEnd && date > a.subscriptionEnd) throw new FinancialRuleError('INVALID_INPUT', `انتهت فترة الاكتتاب بالحقوق في ${a.subscriptionEnd}`, { field: 'applicationDate' });
  await checkLeft(tx, a, quantity, 'لا يمكن الاكتتاب بهذا العدد من الحقوق');
  await repo.insertMovement(tx, { actionId, kind: 'exercise', date, quantity, applicationId });
}

/** The application was cancelled / rejected: its rights are no longer exercised (the movement is voided with the reason). */
export async function releaseForApplication(tx: Queryable, applicationId: number, reason: string): Promise<void> {
  const id = await repo.movementForApplication(tx, applicationId);
  if (id) await repo.voidMovement(tx, id, reason);
}
