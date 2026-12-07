/**
 * Life events' wallet pickers list every wallet and card of the account —
 * far more than three, in EGP and USD — each with its name, type and
 * currency; what the rules don't allow is shown disabled with the reason, and
 * a long list can be searched.
 */
import { describe, expect, it } from 'vitest';
import { type WalletLike, entryWalletChoices, eventWalletChoices, searchChoices } from '../src/features/life-events/wallet-options';

const wallets: WalletLike[] = [
  { id: 1, name: 'كاش', type: 'cash', currency: 'EGP', status: 'active' },
  { id: 2, name: 'البنك الأهلي', type: 'bank', currency: 'EGP', status: 'active' },
  { id: 3, name: 'حساب التوفير', type: 'bank', currency: 'EGP', status: 'active' },
  { id: 4, name: 'فودافون كاش', type: 'e_wallet', currency: 'EGP', status: 'active' },
  { id: 5, name: 'حساب الدولار', type: 'bank', currency: 'USD', status: 'active' },
  { id: 6, name: 'باي بال', type: 'e_wallet', currency: 'USD', status: 'active' },
  { id: 7, name: 'فيزا الأهلي', type: 'card', currency: 'EGP', status: 'active', isCreditCard: true },
  { id: 8, name: 'ماستركارد دولار', type: 'card', currency: 'USD', status: 'active', isCreditCard: true },
  { id: 9, name: 'محفظة قديمة', type: 'cash', currency: 'EGP', status: 'archived' },
];

const enabled = (list: { id: number; disabled: boolean }[]) => list.filter((c) => !c.disabled).map((c) => c.id);

describe('life event wallet picker', () => {
  it('lists every wallet and card — both currencies, every type — with name, type and currency', () => {
    const choices = eventWalletChoices(wallets, { currency: 'EGP', currencyLocked: false, keepId: null });
    expect(choices.map((c) => c.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(choices.find((c) => c.id === 5)!.label).toBe('حساب الدولار · حساب بنكي · USD');
    // Any active wallet of either currency can hold a new event's money (a USD one makes it a USD event).
    expect(enabled(choices)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(choices.find((c) => c.id === 7)).toMatchObject({ disabled: true, reason: expect.stringMatching(/بطاقة ائتمان/) });
    expect(choices.find((c) => c.id === 9)).toMatchObject({ disabled: true, reason: 'مؤرشف' });
  });

  it('keeps an event with items, plans or entries in its currency, and its archived wallet selectable', () => {
    expect(enabled(eventWalletChoices(wallets, { currency: 'USD', currencyLocked: true, keepId: 9 }))).toEqual([5, 6]);
    const kept = eventWalletChoices(wallets, { currency: 'EGP', currencyLocked: true, keepId: 9 });
    expect(enabled(kept)).toEqual([1, 2, 3, 4, 9]);
    expect(kept.find((c) => c.id === 5)!.reason).toMatch(/بعملة أخرى/);
  });

  it('offers a transfer any other wallet of the event’s currency; a payment may also use the event’s own wallet or a card', () => {
    const transfer = entryWalletChoices(wallets, { currency: 'EGP', eventWalletId: 3 });
    expect(transfer.map((c) => c.id)).toEqual([1, 2, 4, 5, 6, 7, 8, 9]);
    expect(enabled(transfer)).toEqual([1, 2, 4, 7]);
    expect(enabled(entryWalletChoices(wallets, { currency: 'EGP', eventWalletId: 3, includeEventWallet: true }))).toEqual([1, 2, 3, 4, 7]);
    expect(transfer.find((c) => c.id === 5)!.reason).toMatch(/بعملة أخرى/);
  });

  it('a wallet of type "card" without a credit card holds money like any other wallet (never shown as a credit card)', () => {
    const legacyCard: WalletLike = { id: 10, name: 'بطاقة قديمة', type: 'card', currency: 'EGP', status: 'active' };
    const choices = eventWalletChoices([...wallets, legacyCard], { currency: 'EGP', currencyLocked: false, keepId: null });
    expect(choices.find((c) => c.id === 10)).toMatchObject({ disabled: false, reason: null });
    expect(enabled(choices)).toEqual([1, 2, 3, 4, 5, 6, 10]);
  });

  it('searches by name, type or currency, keeping the chosen wallet', () => {
    const choices = eventWalletChoices(wallets, { currency: 'EGP', currencyLocked: false, keepId: null });
    expect(searchChoices(choices, 'usd', null).map((c) => c.id)).toEqual([5, 6, 8]);
    expect(searchChoices(choices, 'الاهلي', null).map((c) => c.id)).toEqual([2, 7]); // «الأهلي» typed without the hamza
    expect(searchChoices(choices, 'بنك', 1).map((c) => c.id)).toEqual([1, 2, 3, 5]);
    expect(searchChoices(choices, '  ', null)).toHaveLength(9);
  });
});
