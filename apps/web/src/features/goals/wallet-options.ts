/**
 * The wallet pickers of savings goals: every wallet and card of the account
 * (the full /api/wallets list — any currency, any type), each with its name,
 * type and currency, and whether it can be chosen here and why not. Nothing is
 * hidden: what the rules don't allow is shown disabled with its reason.
 *
 * The goal's own wallet: active, not a credit card (a card's balance is what
 * is owed on it), and of the goal's currency — choosing one of the other
 * currency switches the goal to it, unless the goal already has entries (its
 * currency is then fixed). A wallet already linked stays selectable even if
 * archived since (the API keeps it).
 *
 * A contribution's or withdrawal's wallet: active, of the goal's currency
 * (no money moves between currencies without an exchange rate), and not the
 * goal's own wallet. The server checks the same rules.
 */
import { MASTER_STATUS_LABELS, type MasterStatus, WALLET_TYPE_LABELS, type WalletType, foldSearchText, t } from '@pfm/shared';

export interface WalletLike {
  id: number;
  name: string;
  type: WalletType;
  currency: string;
  status: MasterStatus;
}

export interface WalletChoice {
  id: number;
  name: string;
  currency: string;
  /** "Savings account · Bank · EGP" */
  label: string;
  disabled: boolean;
  /** Why it can't be chosen (null: it can). */
  reason: string | null;
}

const labelOf = (w: WalletLike) => `${w.name} · ${WALLET_TYPE_LABELS[w.type]} · ${w.currency}`;

const choice = (w: WalletLike, reason: string | null): WalletChoice => ({ id: w.id, name: w.name, currency: w.currency, label: labelOf(w), disabled: reason !== null, reason });

export function goalWalletChoices(wallets: readonly WalletLike[] | undefined, o: { currency: string; currencyLocked: boolean; keepId: number | null }): WalletChoice[] {
  return (wallets ?? []).map((w) =>
    choice(
      w,
      w.type === 'card'
        ? t('بطاقة ائتمان — لا تُحفظ فيها المدخرات')
        : w.status !== 'active' && w.id !== o.keepId
          ? MASTER_STATUS_LABELS[w.status]
          : o.currencyLocked && w.currency !== o.currency
            ? t('بعملة أخرى — عملة الهدف ثابتة')
            : null,
    ),
  );
}

export function entryWalletChoices(wallets: readonly WalletLike[] | undefined, o: { currency: string; goalWalletId: number | null }): WalletChoice[] {
  return (wallets ?? [])
    .filter((w) => w.id !== o.goalWalletId)
    .map((w) => choice(w, w.status !== 'active' ? MASTER_STATUS_LABELS[w.status] : w.currency !== o.currency ? t('بعملة أخرى — حوّلها أولاً من «التحويلات»') : null));
}

/** The choices matching a search (name, type or currency; Arabic folded), always keeping the selected one. */
export function searchChoices(choices: readonly WalletChoice[], query: string, selectedId: number | null): WalletChoice[] {
  const q = foldSearchText(query.trim());
  if (!q) return [...choices];
  return choices.filter((c) => c.id === selectedId || foldSearchText(c.label).includes(q));
}

/** Show a search box once the list is longer than this. */
export const WALLET_SEARCH_FROM = 6;
