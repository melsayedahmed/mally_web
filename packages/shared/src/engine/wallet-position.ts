/**
 * Wallets as assets, credit cards as liabilities.
 *
 * A credit card keeps its own ledger in the wallet its credit card record is linked to (credit_cards.wallet_id;
 * never decided by the wallet type): a purchase is an expense on it (its balance
 * goes down), a payment is a transfer into it from a real wallet (the wallet goes down, the card's debt by the
 * same amount). Its negative balance is money owed, not negative cash — so it is never added to the wallets'
 * balances. Each card counts on its own:
 *   balance < 0 → owed: −balance is part of the card debt (a positive amount);
 *   balance > 0 → overpaid: a credit the bank owes back, an asset beside the wallets.
 * The ledger itself is unchanged: the same movements, read in two columns. Every card's own figures
 * (outstanding = −balance when negative, available credit, installments) come from the credit-card engine
 * and agree with this split.
 */
import { Money, type MoneyInput, type MoneyString } from '../money';

/**
 * A credit card's ledger: a wallet with a linked credit card record (`isCreditCard`, from the API). The wallet
 * type never decides it — a wallet of type "card" without a credit card (e.g. one kept as "card" only for its
 * negative opening balance) is an ordinary wallet, its money counted with the others.
 */
export const isCardWallet = (w: { isCreditCard?: boolean | null }) => w.isCreditCard === true;

export interface WalletPositionInput {
  isCreditCard?: boolean | null;
  balance: MoneyInput;
}

export interface WalletPosition {
  /** Σ balances of the wallets that are not cards (cash, bank, e-wallets, other): money owned. */
  walletBalance: MoneyString;
  /** Σ owed on the cards (each negative card balance, as a positive amount). */
  cardDebt: MoneyString;
  /** Σ overpaid card balances (owed back by the bank). */
  cardCredit: MoneyString;
  /** walletBalance + cardCredit − cardDebt: the same total the ledger gives when every balance is added. */
  net: MoneyString;
  wallets: number;
  cards: number;
}

/** One currency's wallets and cards (never mix currencies in one call). */
export function walletPosition(rows: Iterable<WalletPositionInput>): WalletPosition {
  let wallet = Money.zero();
  let debt = Money.zero();
  let credit = Money.zero();
  let wallets = 0;
  let cards = 0;
  for (const r of rows) {
    const b = Money.of(r.balance);
    if (!isCardWallet(r)) {
      wallet = wallet.plus(b);
      wallets++;
      continue;
    }
    cards++;
    if (b.isNegative()) debt = debt.plus(b.negated());
    else credit = credit.plus(b);
  }
  return {
    walletBalance: wallet.toString(),
    cardDebt: debt.toString(),
    cardCredit: credit.toString(),
    net: wallet.plus(credit).minus(debt).toString(),
    wallets,
    cards,
  };
}
