/**
 * One «paid from» list (after P1·S12): a wallet and the cards / apps that reach its money side by side, so choosing
 * the card chooses its wallet with it — «InstaPay», then «InstaPay · البنك الأهلي». The balance changes in the wallet
 * only; a wallet without instruments is offered exactly as before. The wallet's card names its payment methods.
 * Illustrative data only.
 */
import { type PaymentInstrument, registerTranslations } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { parsePayFrom, payFromOptions, payFromValue } from '../src/features/instruments/logic';
import { WalletInstrumentLine } from '../src/features/instruments/ui';

const instrument = (id: number, walletId: number, name: string, extra: Partial<PaymentInstrument> = {}): PaymentInstrument => ({
  id,
  walletId,
  walletName: '',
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
const INSTAPAY = { id: 2, name: 'InstaPay', status: 'active' };
const CASH = { id: 1, name: 'كاش', status: 'active' };
const VISA = { id: 3, name: 'فيزا', status: 'active', isCreditCard: true };
const LIST = [
  instrument(7, 2, 'البنك الأهلي', { lastFour: '4821' }),
  instrument(8, 2, 'كارت قديم', { status: 'archived', usageCount: 1 }),
  instrument(9, 3, 'لا يظهر', {}),
];
const plain = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

describe('the «paid from» list', () => {
  it('each wallet, then its active cards / apps; never on a credit card, never an archived one', () => {
    const options = payFromOptions([CASH, INSTAPAY, VISA], LIST);
    expect(options.map((o) => [o.value, o.walletId, o.instrument?.name ?? null])).toEqual([
      ['1', 1, null],
      ['2', 2, null],
      ['2:7', 2, 'البنك الأهلي'],
      ['3', 3, null],
    ]);
  });

  it('a wallet without instruments is offered exactly as before', () => {
    expect(payFromOptions([CASH], LIST).map((o) => o.value)).toEqual(['1']);
    expect(payFromOptions([CASH, INSTAPAY], []).map((o) => o.value)).toEqual(['1', '2']);
  });

  it('choosing the card chooses its wallet with it; the value reads back both', () => {
    expect(parsePayFrom('2:7')).toEqual({ walletId: '2', instrumentId: '7' });
    expect(parsePayFrom('2')).toEqual({ walletId: '2', instrumentId: '' });
    expect(parsePayFrom('')).toEqual({ walletId: '', instrumentId: '' });
    expect(payFromValue('2', '7')).toBe('2:7');
    expect(payFromValue('2', '')).toBe('2');
    expect(payFromValue('', '7')).toBe('');
  });

  it('an edit keeps the record’s own card on its wallet, even archived since', () => {
    const options = payFromOptions([INSTAPAY], LIST, { walletId: 2, instrumentId: 8 });
    expect(options.map((o) => o.value)).toEqual(['2', '2:8', '2:7']);
    // On another wallet the kept card isn't offered.
    expect(payFromOptions([CASH], LIST, { walletId: 2, instrumentId: 8 }).map((o) => o.value)).toEqual(['1']);
  });
});

describe('a wallet’s card', () => {
  it('names its active payment methods, with the last four; nothing for a wallet without any', () => {
    const line = plain(renderToStaticMarkup(createElement(WalletInstrumentLine, { walletId: 2, instruments: LIST })));
    expect(line).toContain('البنك الأهلي •••• 4821');
    expect(line).not.toContain('كارت قديم');
    expect(renderToStaticMarkup(createElement(WalletInstrumentLine, { walletId: 1, instruments: LIST }))).toBe('');
  });

  it('English', () => {
    registerTranslations(en);
    for (const k of ['دفعت من', 'استلمت في', 'المحفظة، أو الكارت أو التطبيق الذي دفعت به منها — الرصيد يتغير في المحفظة وحدها.', 'المحفظة، أو الكارت أو التطبيق الذي حوّلت به منها.']) expect(en[k], k).toBeTruthy();
  });
});
