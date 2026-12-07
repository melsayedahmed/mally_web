/**
 * Payment instruments in the web app (P1·S6, static markup): what each screen offers — a wallet's own active
 * instruments only, never on a credit card or an archived wallet, a record's own instrument kept when it is edited,
 * each side of a transfer from its own wallet — the wallet's instruments card (no balance anywhere), the list filter,
 * the instrument beside a record and on the account statement, and records made without one showing nothing extra.
 * Illustrative data only.
 */
import { type PaymentInstrument, registerTranslations, setMoneyDisplayResolver } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { ToastProvider } from '../src/components/ui/Toast';
import { WalletInstruments, WalletInstrumentsCard } from '../src/features/instruments/WalletInstruments';
import {
  instrumentAfterWalletChange,
  instrumentChoices,
  instrumentFilterOptions,
  instrumentLabel,
  instrumentsOf,
  removalMessage,
  takesInstruments,
} from '../src/features/instruments/logic';
import { InstrumentFilter, InstrumentName, InstrumentSelect } from '../src/features/instruments/ui';
import { EntryLines } from '../src/features/wallets/WalletStatement';

const instrument = (id: number, walletId: number, name: string, extra: Partial<PaymentInstrument> = {}): PaymentInstrument => ({
  id,
  walletId,
  walletName: walletId === 1 ? 'حساب البنك' : 'محفظة الموبايل',
  walletCurrency: 'EGP',
  kind: 'debit_card',
  name,
  provider: null,
  lastFour: null,
  status: 'active',
  notes: null,
  usageCount: 0,
  createdAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-01T10:00:00Z',
  ...extra,
});
const BANK = { id: 1, name: 'حساب البنك', status: 'active' };
const MOBILE = { id: 2, name: 'محفظة الموبايل', status: 'active' };
const CARD = { id: 3, name: 'بطاقة ائتمان', status: 'active', isCreditCard: true };
const OLD = { id: 4, name: 'محفظة قديمة', status: 'archived' };
const LIST = [
  instrument(10, 1, 'كارت البنك', { lastFour: '1234', usageCount: 3 }),
  instrument(11, 1, 'إنستاباي', { kind: 'instapay' }),
  instrument(12, 1, 'كارت قديم', { status: 'archived', usageCount: 2 }),
  instrument(13, 1, 'تطبيق موقوف', { kind: 'banking_app', status: 'inactive' }),
  instrument(20, 2, 'تطبيق المحفظة', { kind: 'wallet_app' }),
];
const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el);
/** The visible text: tags dropped, the entities React writes (an apostrophe, quotes) read back. */
const plain = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const lang = (l: 'ar' | 'en') => setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: l }));
afterEach(() => lang('ar'));
const withProviders = (el: ReturnType<typeof createElement>) =>
  createElement(QueryClientProvider, { client: new QueryClient() }, createElement(ToastProvider, null, el));

describe('what a record can be linked to', () => {
  it('only a wallet that is neither a credit card nor archived takes instruments', () => {
    expect(takesInstruments(BANK)).toBe(true);
    expect(takesInstruments(CARD)).toBe(false);
    expect(takesInstruments(OLD)).toBe(false);
    expect(takesInstruments(undefined)).toBe(false);
  });

  it('a new record is offered the wallet’s own active instruments only', () => {
    expect(instrumentChoices(LIST, BANK).map((i) => i.id)).toEqual([10, 11]);
    expect(instrumentChoices(LIST, MOBILE).map((i) => i.id)).toEqual([20]);
    expect(instrumentChoices(LIST, CARD)).toEqual([]);
    expect(instrumentChoices(LIST, OLD)).toEqual([]);
    expect(instrumentChoices(LIST, undefined)).toEqual([]);
  });

  it('an edit keeps the record’s own instrument offered, even archived or made inactive since', () => {
    expect(instrumentChoices(LIST, BANK, 12).map((i) => i.id)).toEqual([12, 10, 11]);
    expect(instrumentChoices(LIST, BANK, 13).map((i) => i.id)).toEqual([13, 10, 11]);
    // Already offered: not listed twice.
    expect(instrumentChoices(LIST, BANK, 10).map((i) => i.id)).toEqual([10, 11]);
  });

  it('another wallet keeps the chosen instrument only if it is one of its own active ones', () => {
    expect(instrumentAfterWalletChange(LIST, '10', '1')).toBe('10');
    expect(instrumentAfterWalletChange(LIST, '10', '2')).toBe('');
    expect(instrumentAfterWalletChange(LIST, '12', '1')).toBe('');
    expect(instrumentAfterWalletChange(LIST, '', '1')).toBe('');
  });

  it('each side of a transfer offers its own wallet’s instruments, independently', () => {
    const from = instrumentChoices(LIST, BANK).map((i) => i.id);
    const to = instrumentChoices(LIST, MOBILE).map((i) => i.id);
    expect(from).toEqual([10, 11]);
    expect(to).toEqual([20]);
    expect(from.some((id) => to.includes(id))).toBe(false);
  });
});

describe('the picker in the forms', () => {
  const select = (props: Partial<Parameters<typeof InstrumentSelect>[0]>) =>
    html(createElement(InstrumentSelect, { instruments: LIST, wallet: BANK, value: '', onChange: () => undefined, ...props }));

  it('optional: "none" first, then the wallet’s active instruments with the last four digits', () => {
    const out = select({});
    expect(out).toMatch(/<option value=""[^>]*>بدون وسيلة دفع<\/option>/);
    expect(plain(out)).toContain('كارت البنك •••• 1234');
    expect(plain(out)).toContain('إنستاباي');
    expect(plain(out)).not.toContain('كارت قديم');
    expect(plain(out)).not.toContain('تطبيق المحفظة');
    expect(plain(out)).toContain('الرصيد يتغير في المحفظة وحدها');
  });

  it('nothing at all on a credit card, an archived wallet or a wallet without instruments', () => {
    expect(select({ wallet: CARD })).toBe('');
    expect(select({ wallet: OLD })).toBe('');
    expect(select({ wallet: { id: 9, name: 'كاش', status: 'active' } })).toBe('');
  });

  it('the server’s refusal is shown on the field', () => {
    const out = select({ error: 'وسيلة الدفع «تطبيق المحفظة» مربوطة بـ«محفظة الموبايل» وليست بـ«حساب البنك»' });
    expect(out).toContain('aria-invalid="true"');
    expect(plain(out)).toContain('مربوطة بـ«محفظة الموبايل»');
  });

  it('an edit shows the kept instrument with its state', () => {
    const out = select({ keepId: 12, value: '12' });
    expect(plain(out)).toContain('كارت قديم (مؤرشف)');
    expect(out).toMatch(/<option value="12" selected="">/);
  });
});

describe('lists and statement', () => {
  it('the filter lists every instrument (archived too), of the chosen wallet when there is one', () => {
    expect(instrumentFilterOptions(LIST).map((i) => i.id)).toEqual([10, 11, 12, 13, 20]);
    expect(instrumentFilterOptions(LIST, '2').map((i) => i.id)).toEqual([20]);
    const out = html(createElement(InstrumentFilter, { instruments: LIST, walletId: '1', value: '', onChange: () => undefined }));
    expect(out).toContain('كل وسائل الدفع');
    expect(plain(out)).not.toContain('تطبيق المحفظة');
    expect(html(createElement(InstrumentFilter, { instruments: [], value: '', onChange: () => undefined }))).toBe('');
  });

  it('a record shows its instrument beside its wallet; one made without (every older record) shows nothing', () => {
    expect(plain(html(createElement(InstrumentName, { name: 'إنستاباي' })))).toContain('عبر إنستاباي');
    expect(html(createElement(InstrumentName, { name: null }))).toBe('');
    expect(html(createElement(InstrumentName, { name: undefined }))).toBe('');
  });

  it('the statement names a movement’s instrument; amounts are untouched', () => {
    const line = { kind: 'expense' as const, amount: '250.00', notes: 'غداء', conversion: null, transferFee: null, transferFeePayer: null, expenseFee: null };
    const withOne = plain(html(createElement(EntryLines, { e: { ...line, instrumentName: 'كارت البنك' } })));
    expect(withOne).toContain('عبر كارت البنك');
    expect(withOne).toContain('غداء');
    const without = plain(html(createElement(EntryLines, { e: { ...line, instrumentName: null } })));
    expect(without).not.toContain('عبر');
    expect(without).toContain('غداء');
  });
});

describe('a wallet’s instruments', () => {
  const card = (props: Partial<Parameters<typeof WalletInstrumentsCard>[0]> = {}) =>
    html(
      createElement(WalletInstrumentsCard, {
        wallet: BANK,
        instruments: instrumentsOf(LIST, 1),
        onAdd: () => undefined,
        onEdit: () => undefined,
        onArchive: () => undefined,
        onRemove: () => undefined,
        ...props,
      }),
    );

  it('lists them in use first with kind, last four and how many records used them; no balance anywhere', () => {
    const out = plain(card());
    expect(out).toContain('وسائل الدفع');
    expect(out).toContain('كارت البنك •••• 1234');
    expect(out).toContain('بطاقة خصم مباشر');
    expect(out).toContain('3 عملية');
    expect(out).toContain('غير مستخدمة');
    expect(out.indexOf('إنستاباي')).toBeLessThan(out.indexOf('تطبيق موقوف'));
    expect(out).toContain('بدون رصيد خاص بها');
    expect(out).not.toMatch(/الرصيد:|EGP/);
  });

  it('archived ones are hidden until asked for, and can’t be archived again', () => {
    const out = card();
    expect(plain(out)).not.toContain('كارت قديم');
    expect(plain(out)).toContain('عرض المؤرشفة (1)');
    expect(out).toContain('aria-label="أرشفة كارت البنك"');
  });

  it('an archived wallet takes no new instrument (no add button, and says why)', () => {
    const out = card({ wallet: OLD, instruments: [] });
    expect(out).not.toContain('>إضافة<');
    expect(plain(out)).toContain('المحفظة مؤرشفة — لا تُضاف لها وسائل دفع جديدة.');
  });

  it('a wallet without any explains what they are for', () => {
    expect(plain(card({ instruments: [] }))).toContain('أضف كارت الخصم أو إنستاباي أو تطبيق البنك');
  });

  it('a credit card shows no instruments card at all', () => {
    const out = plain(html(withProviders(createElement(WalletInstruments, { wallet: CARD }))));
    expect(out).not.toContain('وسائل الدفع');
    expect(out).not.toContain('إضافة');
  });

  it('removing says what will happen: one used in records is archived, an unused one deleted', () => {
    expect(removalMessage({ name: 'كارت البنك', usageCount: 3 })).toContain('ستُؤرشف ولن تُحذف');
    expect(removalMessage({ name: 'إنستاباي', usageCount: 0 })).toContain('ستُحذف «إنستاباي» نهائياً');
  });

  it('labels: last four digits and the state when not active', () => {
    expect(instrumentLabel({ name: 'كارت', lastFour: '9876', status: 'active' })).toBe('كارت •••• 9876');
    expect(instrumentLabel({ name: 'تطبيق', lastFour: null, status: 'inactive' })).toBe('تطبيق (موقوف)');
  });
});

describe('English', () => {
  it("every new text is in English; the user's own names stay as written", () => {
    registerTranslations('en', en);
    lang('en');
    const picker = plain(html(createElement(InstrumentSelect, { instruments: LIST, wallet: BANK, value: '', onChange: () => undefined })));
    expect(picker).toContain('Payment method');
    expect(picker).toContain('No payment method');
    expect(picker).toContain("Only the wallet's balance changes.");
    expect(picker).toContain('كارت البنك •••• 1234');
    expect(plain(html(createElement(InstrumentFilter, { instruments: LIST, value: '', onChange: () => undefined })))).toContain('All payment methods');
    expect(plain(html(createElement(InstrumentName, { name: 'كارت البنك' })))).toContain('via كارت البنك');

    const card = plain(
      html(createElement(WalletInstrumentsCard, { wallet: BANK, instruments: instrumentsOf(LIST, 1), onAdd: () => undefined, onEdit: () => undefined, onArchive: () => undefined, onRemove: () => undefined })),
    );
    expect(card).toContain('Payment methods');
    expect(card).toContain('no balance of their own');
    expect(card).toContain('Not used');
    expect(plain(html(createElement(WalletInstrumentsCard, { wallet: OLD, instruments: [], onAdd: () => undefined, onEdit: () => undefined, onArchive: () => undefined, onRemove: () => undefined })))).toContain(
      'The wallet is archived — no new payment methods can be added to it.',
    );
    expect(removalMessage({ name: 'كارت', usageCount: 2 })).toBe("“كارت” is used in 2 transactions, so it will be archived, not deleted — it stays on those transactions and isn't offered for new ones.");
    expect(removalMessage({ name: 'كارت', usageCount: 0 })).toBe('“كارت” will be deleted for good, as no transaction uses it. No balance changes.');
    const statement = plain(html(createElement(EntryLines, { e: { kind: 'expense', amount: '10.00', notes: null, conversion: null, transferFee: null, transferFeePayer: null, expenseFee: null, instrumentName: 'كارت' } })));
    expect(statement).toContain('via كارت');
  });
});
