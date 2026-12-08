/**
 * Merging a wallet into an account in the web app (P1·S9, static markup): which wallets can be merged and where,
 * the balance choice turned into the two amounts the server expects, the preview (where the balance came from, what
 * moves, what never changes, the blockers), the result, the wallet's merge card (merged into / merged here / undo),
 * the adjustment line, and a merge transfer offering no edit. Illustrative data only.
 */
import { type ConsolidationPreview, type WalletConsolidation, registerTranslations, setMoneyDisplayResolver } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { Outcome, PreviewDetails } from '../src/features/consolidation/ConsolidationWizard';
import { ConsolidationsCard } from '../src/features/consolidation/WalletConsolidations';
import { canMergeFrom, mergeTargets, mergedHere, mergedInto, settingLine, treatmentAmounts, undoMessage } from '../src/features/consolidation/logic';
import { MergeTransferNote } from '../src/pages/TransfersPage';

const wallet = (id: number, name: string, extra: Record<string, unknown> = {}) => ({ id, name, status: 'active', currency: 'EGP', balance: { balance: '0.00' }, ...extra });
const BANK = wallet(1, 'حساب البنك', { balance: { balance: '13000.00' } });
const CARD_WALLET = wallet(2, 'كارت البنك القديم', { balance: { balance: '1700.00' } });
const VISA = wallet(3, 'فيزا', { isCreditCard: true });
const USD = wallet(4, 'دولار', { currency: 'USD' });
const OLD = wallet(5, 'محفظة مؤرشفة', { status: 'archived' });
const OFF = wallet(6, 'محفظة موقوفة', { status: 'inactive' });
const ALL = [BANK, CARD_WALLET, VISA, USD, OLD, OFF];

const PREVIEW: ConsolidationPreview = {
  source: { id: 2, name: 'كارت البنك القديم', currency: 'EGP', status: 'active', balance: '1700.00', openingDate: '2026-01-01', movements: 2, firstDate: '2026-03-01', lastDate: '2026-03-05', instruments: 0 },
  target: { id: 1, name: 'حساب البنك', currency: 'EGP', status: 'active', balance: '13000.00', openingDate: '2026-01-01' },
  breakdown: { opening: '0.00', transfersWithTarget: '2000.00', other: '-300.00' },
  possibleDuplicates: [{ kind: 'expense', date: '2026-03-05', amount: '300.00', sourceDescription: 'سوبر ماركت', targetDescription: null }],
  treatment: { transferAmount: '1000.00', adjustmentAmount: '700.00', problem: null },
  after: { sourceBalance: '0.00', targetBalance: '14000.00', netWorthChange: '-700.00' },
  bankCheck: null,
  settings: [
    { key: 'recurring', rowId: 7, name: 'اشتراك شهري' },
    { key: 'goal', rowId: 8, name: 'هدف السفر' },
    { key: 'salary_schedule', rowId: 9, name: '' },
  ],
  goalWarning: true,
  notMoving: ['fee_rule', 'savings_flag'],
  instrument: { kind: 'debit_card', name: 'كارت البنك القديم', lastFour: null },
  renameTo: null,
  blockers: [],
  previewHash: 'a'.repeat(64),
};
const MERGE: WalletConsolidation = {
  id: 1,
  sourceWalletId: 2,
  sourceWalletName: 'كارت البنك القديم',
  targetWalletId: 1,
  targetWalletName: 'حساب البنك',
  instrumentId: 30,
  instrumentName: 'كارت البنك القديم',
  date: '2026-12-01',
  transferId: 40,
  transferAmount: '1000.00',
  adjustmentAmount: '700.00',
  currency: 'EGP',
  settings: [],
  renamedFrom: null,
  createdAt: '2026-12-01T10:00:00Z',
  undoneAt: null,
};

const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el);
const plain = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const lang = (l: 'ar' | 'en') => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: l }));
afterEach(() => lang('ar'));
const noop = () => undefined;

describe('what can be merged, and where', () => {
  it('a wallet that is neither a credit card nor archived; into an active account of the same currency', () => {
    expect([BANK, CARD_WALLET, VISA, USD, OLD, OFF].map(canMergeFrom)).toEqual([true, true, false, true, false, true]);
    expect(mergeTargets(ALL, CARD_WALLET).map((w) => w.id)).toEqual([1]);
    expect(mergeTargets(ALL, USD)).toEqual([]);
    expect(mergeTargets(ALL, undefined)).toEqual([]);
  });

  it('the balance answer becomes a transfer, an adjustment or both, always adding up to the balance', () => {
    expect(treatmentAmounts('transfer', '1700.00', '')).toEqual({ transferAmount: '1700.00', adjustmentAmount: '0.00' });
    expect(treatmentAmounts('adjustment', '1700.00', '')).toEqual({ transferAmount: '0.00', adjustmentAmount: '1700.00' });
    expect(treatmentAmounts('split', '1700.00', '1000')).toEqual({ transferAmount: '1000.00', adjustmentAmount: '700.00' });
    expect(treatmentAmounts('split', '1700.00', '2000')).toBeNull();
    expect(treatmentAmounts('split', '1700.00', 'abc')).toBeNull();
    expect(treatmentAmounts('adjustment', '0.00', '')).toEqual({ transferAmount: '0.00', adjustmentAmount: '0.00' });
  });
});

describe('the preview', () => {
  it('shows both sides, where the balance came from, possible duplicates, what moves, the warnings and what never changes', () => {
    const text = plain(html(createElement(PreviewDetails, { preview: PREVIEW })));
    expect(text).toContain('المحفظة القديمة: «كارت البنك القديم»');
    expect(text).toContain('الحساب الأساسي: «حساب البنك»');
    expect(text).toContain('صافي التحويلات مع «حساب البنك»');
    expect(text).toContain('عمليات ممكن تكون متكررة (للعلم فقط)');
    expect(text).toContain('عملية متكررة: اشتراك شهري');
    expect(text).toContain('هدف مالي: هدف السفر');
    expect(text).toContain('جدول الراتب');
    expect(text).toContain('تقدّم الأهداف المالية هيتقاس برصيد «حساب البنك» بعد الدمج');
    expect(text).toContain('قاعدة رسوم التحويل الخاصة بالمحفظة القديمة لا تنتقل');
    expect(text).toContain('كل عمليات المحفظة القديمة تبقى عليها كما هي، ولا تنتقل');
    expect(text).not.toContain('role="alert"');
  });

  it('lists every blocker; the result shows both balances and the net worth change', () => {
    const blocked = { ...PREVIEW, blockers: [{ code: 'negative_balance', message: 'رصيد «كارت» أقل من صفر' }] };
    expect(html(createElement(PreviewDetails, { preview: blocked }))).toContain('role="alert"');
    const text = plain(html(createElement(Outcome, { preview: PREVIEW })));
    expect(text).toContain('تسوية دمج (تصحيح ازدواج)');
    expect(text).toContain('التغير في صافي الأصول');
    expect(text).toMatch(/700/);
    expect(text).toContain('الدخل والمصروف وكل الشهور السابقة لن تتغير.');
    const problem = plain(html(createElement(Outcome, { preview: { ...PREVIEW, treatment: { ...PREVIEW.treatment, problem: 'sum_mismatch' } } })));
    expect(problem).toContain('مبلغ التحويل ومبلغ التسوية لازم مجموعهم يساوي رصيد المحفظة القديمة');
  });
});

describe("a wallet's merge card", () => {
  it('an account lists the wallets merged into it with undo; an old wallet says where it went; a mergeable wallet offers the merge', () => {
    const here = plain(html(createElement(ConsolidationsCard, { wallet: BANK, consolidations: [MERGE], onMerge: noop, onUndo: noop })));
    expect(here).toContain('محافظ مدمجة في «حساب البنك»');
    expect(here).toContain('كارت البنك القديم');
    expect(here).toContain('وسيلة الدفع «كارت البنك القديم»');
    expect(here).toContain('تراجع');
    const old = plain(html(createElement(ConsolidationsCard, { wallet: { ...CARD_WALLET, status: 'archived' }, consolidations: [MERGE], onMerge: noop, onUndo: noop })));
    expect(old).toContain('تم دمجها في «حساب البنك»');
    expect(old).toContain('تراجع عن الدمج');
    expect(old).not.toContain('دمج في حساب');
    const fresh = plain(html(createElement(ConsolidationsCard, { wallet: CARD_WALLET, consolidations: [], onMerge: noop, onUndo: noop })));
    expect(fresh).toContain('دمج في حساب');
    // Nothing for a credit card, or an archived wallet never merged.
    expect(html(createElement(ConsolidationsCard, { wallet: VISA, consolidations: [], onMerge: noop, onUndo: noop }))).toBe('');
    expect(html(createElement(ConsolidationsCard, { wallet: OLD, consolidations: [], onMerge: noop, onUndo: noop }))).toBe('');
    // An undone merge is history: neither side shows it as merged.
    const undone = { ...MERGE, undoneAt: '2026-12-02T10:00:00Z' };
    expect(mergedInto([undone], 2)).toBeUndefined();
    expect(mergedHere([undone], 1)).toEqual([]);
  });

  it('says what undo does before it happens; a merge transfer offers no edit', () => {
    expect(undoMessage(MERGE)).toContain('هترجع «كارت البنك القديم» زي ما كانت');
    expect(settingLine({ key: 'instrument', rowId: 1, name: 'إنستاباي الكارت' })).toBe('وسيلة دفع: إنستاباي الكارت');
    expect(plain(html(createElement(MergeTransferNote)))).toContain('تحويل دمج');
  });
});

describe('in English', () => {
  it('every new text is translated', () => {
    registerTranslations('en', en);
    lang('en');
    const text = plain(html(createElement(PreviewDetails, { preview: PREVIEW }))) + plain(html(createElement(Outcome, { preview: PREVIEW }))) + plain(html(createElement(ConsolidationsCard, { wallet: BANK, consolidations: [MERGE], onMerge: noop, onUndo: noop })));
    expect(text).toContain('Possible duplicates');
    expect(text).toContain('Change in net worth');
    const left = text.replace(/«[^»]*»|“[^”]*”|كارت البنك القديم|حساب البنك|اشتراك شهري|هدف السفر|سوبر ماركت/g, '');
    expect(left.match(/[؀-ۿ][^A-Za-z]*/g) ?? []).toEqual([]);
  });
});
