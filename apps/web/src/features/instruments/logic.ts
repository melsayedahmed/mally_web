/**
 * Payment instruments in the web app (P1·S6): what each screen offers, worked out from the server's own lists. An
 * instrument says how a wallet's money is reached (a debit card, InstaPay, a banking app) and holds no balance: the
 * wallet is the only thing with one. The server checks every rule again; these only keep the screens from offering
 * what it would refuse.
 */
import { INSTRUMENT_KIND_LABELS, MASTER_STATUS_LABELS, type PaymentInstrument, t } from '@pfm/shared';

/** The wallet fields these rules read. */
export interface InstrumentWallet {
  id: number;
  name: string;
  status: string;
  isCreditCard?: boolean;
}

/** A wallet that can take instruments: never a credit card (a liability of its own), never an archived wallet. */
export const takesInstruments = (wallet: InstrumentWallet | undefined): boolean => !!wallet && !wallet.isCreditCard && wallet.status !== 'archived';

/** A wallet's own instruments: in use first (active, then inactive), then archived; by name within each. */
export function instrumentsOf(list: readonly PaymentInstrument[] | undefined, walletId: number): PaymentInstrument[] {
  const rank = { active: 0, inactive: 1, archived: 2 } as const;
  return (list ?? []).filter((i) => i.walletId === walletId).sort((a, b) => rank[a.status] - rank[b.status] || a.name.localeCompare(b.name, 'ar'));
}

/**
 * What a record's instrument picker offers on a wallet: its active instruments, plus the record's own instrument when
 * editing (kept even if it was archived, made inactive or moved to another wallet since — its history stays).
 */
export function instrumentChoices(list: readonly PaymentInstrument[] | undefined, wallet: InstrumentWallet | undefined, keepId?: number | null): PaymentInstrument[] {
  if (!wallet) return [];
  const offered = takesInstruments(wallet) ? (list ?? []).filter((i) => i.walletId === wallet.id && i.status === 'active') : [];
  const kept = keepId ? (list ?? []).find((i) => i.id === keepId && !offered.includes(i)) : undefined;
  return kept ? [kept, ...offered] : offered;
}

/** The instrument kept when the wallet changes: only one of the new wallet's active instruments, else none. */
export function instrumentAfterWalletChange(list: readonly PaymentInstrument[] | undefined, instrumentId: string, walletId: string): string {
  if (!instrumentId) return '';
  const i = (list ?? []).find((x) => String(x.id) === instrumentId);
  return i && String(i.walletId) === walletId && i.status === 'active' ? instrumentId : '';
}

/** "Ahly card •••• 1234", with its state when it isn't active. */
export function instrumentLabel(i: Pick<PaymentInstrument, 'name' | 'lastFour' | 'status'>): string {
  const name = i.lastFour ? `${i.name} •••• ${i.lastFour}` : i.name;
  return i.status === 'active' ? name : `${name} (${MASTER_STATUS_LABELS[i.status]})`;
}

/** The kind's label ("InstaPay", "Banking app"…). */
export const instrumentKindLabel = (i: Pick<PaymentInstrument, 'kind'>): string => INSTRUMENT_KIND_LABELS[i.kind];

/** The filter's choices: every instrument (archived ones too: their records stay), of one wallet when one is chosen. */
export function instrumentFilterOptions(list: readonly PaymentInstrument[] | undefined, walletId?: string): PaymentInstrument[] {
  return (list ?? []).filter((i) => !walletId || String(i.walletId) === walletId);
}

/** What removing does, said before it happens: an instrument records were made with is archived, never deleted. */
export function removalMessage(i: Pick<PaymentInstrument, 'name' | 'usageCount'>): string {
  return i.usageCount > 0
    ? t('«{0}» مستخدمة في {1} عملية، لذلك ستُؤرشف ولن تُحذف — تبقى ظاهرة في تلك العمليات ولا تُعرض في العمليات الجديدة.', [i.name, i.usageCount])
    : t('ستُحذف «{0}» نهائياً لأنها غير مستخدمة في أي عملية. لا يتغير أي رصيد.', [i.name]);
}

/**
 * The «paid from» / «received in» picker: one list where a wallet and each of its instruments are side by side
 * («InstaPay», then «InstaPay · البنك الأهلي»), so choosing the card chooses its wallet with it. The balance still
 * changes in the wallet only. A value is `walletId` or `walletId:instrumentId`.
 */
export interface PayFromOption {
  value: string;
  walletId: number;
  instrument: PaymentInstrument | null;
}

export const payFromValue = (walletId: string, instrumentId: string): string => (walletId ? (instrumentId ? `${walletId}:${instrumentId}` : walletId) : '');

export function parsePayFrom(value: string): { walletId: string; instrumentId: string } {
  const [walletId = '', instrumentId = ''] = value.split(':');
  return { walletId, instrumentId };
}

/** Each wallet, then the instruments a record on it can name (its active ones; an edit's own kept on its wallet). */
export function payFromOptions(
  wallets: readonly InstrumentWallet[] | undefined,
  instruments: readonly PaymentInstrument[] | undefined,
  keep?: { walletId: number; instrumentId: number | null } | null,
): PayFromOption[] {
  const out: PayFromOption[] = [];
  for (const w of wallets ?? []) {
    out.push({ value: String(w.id), walletId: w.id, instrument: null });
    for (const i of instrumentChoices(instruments, w, keep?.walletId === w.id ? keep.instrumentId : null)) out.push({ value: `${w.id}:${i.id}`, walletId: w.id, instrument: i });
  }
  return out;
}
