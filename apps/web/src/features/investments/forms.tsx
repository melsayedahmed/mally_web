import {
  FinanceDecimal,
  INVESTMENT_TX_LABELS,
  INVESTMENT_FEE_CATEGORIES,
  INVESTMENT_FEE_CATEGORY_LABELS,
  type InvestmentAsset,
  type InvestmentPortfolio,
  type InvestmentPortfolioDetail,
  type InvestmentPriceRecord,
  type InvestmentTransaction,
  type InvestmentTxType,
  type InvestmentValuation,
  type InvestmentValuationMode,
  Money,
  PRICE_PATTERN,
  QUANTITY_PATTERN,
  investmentAssetSchema,
  EGX_SECTORS,
  INVESTMENT_ASSET_TYPES,
  INVESTMENT_ASSET_TYPE_LABELS,
  type InvestmentAssetType,
  investmentCorrectSchema,
  investmentPortfolioCreateSchema,
  investmentPortfolioUpdateSchema,
  investmentPriceSchema,
  investmentReverseSchema,
  investmentTransactionNotesSchema,
  investmentFeeCategorySchema,
  investmentTransactionSchema,
  investmentValuationSchema,
  currentTime,
  today,
  tradeGross,
  transactionNet,
  industryLabel,
} from '@pfm/shared';
import { formatMoney } from '../../lib/money';
import { AlertTriangle, Search } from 'lucide-react';
import { type ReactNode, useRef, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { useDebounced } from '../../components/ui/Filters';
import { cn } from '../../lib/cn';
import { formatShortDate } from '../../lib/format';
import { Segmented } from '../payday/forms';
import { useMasterList } from '../settings/hooks';
import { optionLabel, selectableOptions, inCurrency } from '../settings/options';
import { useEntityForm } from '../settings/useEntityForm';
import { useInvestmentMutations, useSecuritySearch } from './hooks';
import { PriceSource, PriceText, formatQty } from './ui';
import { newRequestId } from '../../lib/request-id';
import { t as tl } from '@pfm/shared';
import { isCardWallet } from '@pfm/shared';

/**
 * How one deposit / withdrawal is funded — asked on every transaction, never
 * fixed for the portfolio: independently (no wallet of the app moves) or with
 * a wallet chosen now (it pays the deposit / receives the withdrawal).
 */
export function FundingMethodField({
  direction,
  useWallet,
  onUseWallet,
  walletId,
  onWallet,
  amount,
  error,
  keepWalletId,
  walletBase,
}: {
  direction: 'deposit' | 'withdrawal';
  useWallet: boolean;
  onUseWallet: (v: boolean) => void;
  walletId: string;
  onWallet: (id: string) => void;
  /** The amount moved (for the before → after line), or null while invalid. */
  amount: string | null;
  error?: string | undefined;
  /** A wallet already used by the record being corrected stays selectable even if archived. */
  keepWalletId?: number | undefined;
  /** The chosen wallet's balance before this transaction (a correction first returns the original's effect). */
  walletBase?: Money | null;
}) {
  const wallets = useMasterList('wallets');
  const wallet = wallets.data?.find((w) => String(w.id) === walletId);
  const deposit = direction === 'deposit';
  const base = walletBase ?? (wallet ? Money.of(wallet.balance.balance) : null);
  return (
    <fieldset className="flex flex-col gap-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
      <legend className="px-1 text-[13px] font-bold text-slate-800 dark:text-slate-100">{tl('طريقة التمويل')}</legend>
      <Segmented
        label={tl('طريقة التمويل')}
        value={useWallet ? 'wallet' : 'independent'}
        onChange={(v) => onUseWallet(v === 'wallet')}
        options={[
          { value: 'independent', label: tl('مستقل') },
          { value: 'wallet', label: deposit ? tl('من محفظة') : tl('إلى محفظة') },
        ]}
      />
      <p className="text-xs leading-5 text-slate-500">
        {useWallet
          ? deposit
            ? tl('يُخصم المبلغ من المحفظة التي تختارها ويُضاف لنقدية المحفظة الاستثمارية.')
            : tl('يُخصم المبلغ من نقدية المحفظة الاستثمارية ويُضاف للمحفظة التي تختارها.')
          : deposit
            ? tl('يُضاف المبلغ لنقدية المحفظة الاستثمارية دون خصمه من أي محفظة في التطبيق (مال من خارج التطبيق).')
            : tl('يُخصم المبلغ من نقدية المحفظة الاستثمارية دون إضافته لأي محفظة في التطبيق.')}
      </p>
      {useWallet && (
        <SelectField label={deposit ? tl('المحفظة التي يُخصم منها') : tl('المحفظة التي يُضاف إليها')} required value={walletId} onChange={(e) => onWallet(e.target.value)} error={error}>
          <option value="">{tl('اختر المحفظة…')}</option>
          {selectableOptions(inCurrency(wallets.data), keepWalletId)
            .filter((w) => !isCardWallet(w))
            .map((o) => (
              <option key={o.id} value={o.id}>
                {optionLabel(o)} — {formatMoney(o.balance.balance)}
              </option>
            ))}
        </SelectField>
      )}
      {useWallet && wallet && base && amount && (
        <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {deposit ? tl('سيُخصم') : tl('سيُضاف')} {formatMoney(amount)} {deposit ? tl('من') : tl('إلى')}{' '}{tl('«{0}»: الرصيد {1} ← {2}', [wallet.name, formatMoney(base), formatMoney(deposit ? base.minus(amount) : base.plus(amount))])}
        </p>
      )}
    </fieldset>
  );
}

/** The request's walletId for a funding choice: a wallet only when chosen; 'missing' fails validation instead of silently recording it as independent. */
export const fundingWalletId = (useWallet: boolean, walletId: string): number | null | 'missing' => (useWallet ? (walletId ? Number(walletId) : 'missing') : null);


function Footer({ onClose, busy, form, label, variant = 'primary' }: { onClose: () => void; busy: boolean; form: string; label: string; variant?: 'primary' | 'danger' | 'success' }) {
  return (
    <>
      <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
        {tl('إلغاء')}
      </Button>
      <Button type="submit" form={form} variant={variant} loading={busy}>
        {label}
      </Button>
    </>
  );
}

function Summary({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid gap-1.5 rounded-xl bg-slate-50 p-3 text-sm dark:bg-slate-800/60">
      {rows.map(([l, v]) => (
        <div key={l} className="flex items-center justify-between gap-3">
          <dt className="text-slate-500">{l}</dt>
          <dd className="font-semibold text-slate-800 dark:text-slate-100">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

// ---------------------------------------------------------------- portfolio

export function PortfolioFormModal({ portfolio, onClose, onSaved }: { portfolio?: InvestmentPortfolio; onClose: () => void; onSaved?: (d: InvestmentPortfolioDetail) => void }) {
  const { createPortfolio, updatePortfolio } = useInvestmentMutations();
  const [requestId] = useState(newRequestId);
  const { form, set, errors, submit } = useEntityForm({
    name: portfolio?.name ?? '',
    description: portfolio?.description ?? '',
    initialCapital: '',
    initialDate: today(),
    fromWallet: false,
    initialWalletId: '',
    valuationMode: 'holdings' as InvestmentValuationMode,
  });
  const busy = createPortfolio.isPending || updatePortfolio.isPending;
  const done = (d: InvestmentPortfolioDetail) => {
    onSaved?.(d);
    onClose();
  };
  const onSubmit = portfolio
    ? submit(investmentPortfolioUpdateSchema, async (data) => done(await updatePortfolio.mutateAsync({ id: portfolio.id, body: data })), tl('تم الحفظ'), () => undefined)
    : submit(
        investmentPortfolioCreateSchema,
        async (data) => done(await createPortfolio.mutateAsync(data)),
        tl('تم إنشاء المحفظة الاستثمارية'),
        () => undefined,
        (f) => ({
          name: f.name,
          description: f.description,
          initialCapital: f.initialCapital,
          initialDate: f.initialDate,
          valuationMode: f.valuationMode,
          initialWalletId: f.initialCapital ? fundingWalletId(f.fromWallet, f.initialWalletId) : null,
          requestId,
        }),
      );
  const capitalOk = Money.isValid(form.initialCapital) && Money.of(form.initialCapital).isPositive();

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      variant="drawer"
      title={portfolio ? tl('تعديل {0}', [portfolio.name]) : tl('محفظة استثمار جديدة (البورصة المصرية)')}
      description={portfolio ? undefined : tl('العملة: الجنيه المصري. يمكنك البدء برأس مال وتسجيل الأسهم لاحقاً، أو تسجيل قيمة المحفظة يدوياً فقط.')}
      footer={<Footer onClose={onClose} busy={busy} form="portfolio-form" label={portfolio ? tl('حفظ') : tl('إنشاء المحفظة')} />}
    >
      <form id="portfolio-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <TextField label={tl('اسم المحفظة')} required maxLength={60} value={form.name} onChange={(e) => set('name', e.target.value)} error={errors.name} placeholder={tl('مثال: محفظة البورصة طويلة الأجل')} />
        <TextAreaField label={tl('وصف (اختياري)')} rows={2} maxLength={500} value={form.description} onChange={(e) => set('description', e.target.value)} error={errors.description} />
        {!portfolio && (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <MoneyField label={tl('رأس المال المبدئي (اختياري)')} value={form.initialCapital} onChange={(e) => set('initialCapital', e.target.value)} error={errors.initialCapital} hint={tl('مثال: 50,000')} />
              <TextField label={tl('تاريخه')} type="date" required max={today()} value={form.initialDate} onChange={(e) => set('initialDate', e.target.value)} error={errors.initialDate} />
            </div>
            {form.initialCapital && (
              <FundingMethodField
                direction="deposit"
                useWallet={form.fromWallet}
                onUseWallet={(v) => set('fromWallet', v)}
                walletId={form.initialWalletId}
                onWallet={(v) => set('initialWalletId', v)}
                amount={capitalOk ? form.initialCapital : null}
                error={errors.initialWalletId}
              />
            )}
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1.5 text-[13px] font-bold text-slate-800 dark:text-slate-100">{tl('طريقة حساب القيمة')}</legend>
              <Segmented
                label={tl('طريقة حساب القيمة')}
                value={form.valuationMode}
                onChange={(v) => set('valuationMode', v)}
                options={[
                  { value: 'holdings', label: tl('من الأسهم وأسعارها') },
                  { value: 'manual', label: tl('تقييم يدوي للمحفظة') },
                ]}
              />
              <p className="text-xs leading-5 text-slate-500">
                {form.valuationMode === 'holdings'
                  ? tl('القيمة = نقدية المحفظة + عدد كل سهم × آخر سعر مسجل له.')
                  : tl('تسجل قيمة المحفظة كلها بنفسك (مثلاً من كشف حساب الشركة) دون إدخال أسعار الأسهم. مثال: بدأت بـ 50,000 وقيمتها الآن 70,000.')}
              </p>
            </fieldset>
          </>
        )}
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- holding (asset)

export function AssetFormModal({ detail, asset, onClose, onAdded }: { detail: InvestmentPortfolioDetail; asset?: InvestmentAsset; onClose: () => void; /** A new stock was added (e.g. continue to its first purchase). */ onAdded?: (assetId: number) => void }) {
  const added = useRef<number | null>(null);
  const { addAsset, updateAsset } = useInvestmentMutations();
  const active = detail.market.state === 'active';
  // A catalogue to search: the provider's list, or the securities an admin entered.
  const catalogue = active || detail.market.securities > 0;
  const [query, setQuery] = useState('');
  const debounced = useDebounced(query, 300);
  const search = useSecuritySearch(debounced, catalogue);
  const { form, set, errors, submit } = useEntityForm({
    name: asset?.name ?? '',
    symbol: asset?.symbol ?? '',
    securityId: asset?.securityId ? String(asset.securityId) : '',
    priceSource: asset?.priceSource ?? 'manual',
    sector: asset?.sector ?? '',
    assetType: asset?.assetType ?? 'stock',
  });
  // Your own classification: suggestions are the EGX sectors and the ones you already used (never filled in for you).
  const used = detail.assets.map((a) => a.sector).filter((s): s is string => Boolean(s));
  const sectors = [...new Set([...EGX_SECTORS.map((s) => tl(s.ar)), ...used])];
  const chosen = asset?.security && String(asset.security.id) === form.securityId ? asset.security : search.data?.results.find((s) => String(s.id) === form.securityId);
  const busy = addAsset.isPending || updateAsset.isPending;
  const prepare = (f: typeof form) => ({
    name: f.name,
    symbol: f.securityId ? null : f.symbol,
    securityId: f.securityId ? Number(f.securityId) : null,
    priceSource: f.securityId ? f.priceSource : 'manual',
    sector: f.sector,
    assetType: f.assetType,
  });
  const onSubmit = submit(
    investmentAssetSchema,
    (data) =>
      asset
        ? updateAsset.mutateAsync({ id: asset.id, body: data })
        : addAsset.mutateAsync({ portfolioId: detail.portfolio.id, body: data }).then((r) => {
            added.current = r.assetId;
          }),
    asset ? tl('تم حفظ السهم') : tl('تمت إضافة السهم'),
    () => (added.current !== null && onAdded ? onAdded(added.current) : onClose()),
    prepare,
  );

  return (
    <Modal open onClose={onClose} busy={busy} title={asset ? tl('تعديل {0}', [asset.name]) : tl('إضافة سهم')} footer={<Footer onClose={onClose} busy={busy} form="asset-form" label={asset ? tl('حفظ') : tl('إضافة')} />}>
      <form id="asset-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        {catalogue ? (
          <div className="flex flex-col gap-2">
            <TextField label={tl('ابحث في قائمة أسهم البورصة المصرية (EGX)')} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={tl('الرمز أو اسم الشركة')} />
            {search.isFetching && <p className="text-xs text-slate-500">{tl('جارٍ البحث…')}</p>}
            {search.data && debounced && (
              <ul className="max-h-48 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700" role="listbox" aria-label={tl('نتائج البحث')}>
                {search.data.results.length === 0 && <li className="px-3 py-2 text-sm text-slate-500">{tl('لا توجد نتيجة. يمكنك إضافته يدوياً بالأسفل.')}</li>}
                {search.data.results.map((s) => (
                  <li key={s.id}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={form.securityId === String(s.id)}
                      onClick={() => {
                        set('securityId', String(s.id));
                        set('name', s.nameAr ?? s.nameEn ?? s.symbol);
                        set('symbol', s.symbol);
                        // Your own classification, suggested from the list's industry when you have none yet.
                        if (!form.sector.trim() && s.industry) set('sector', industryLabel(s.industry) ?? '');
                      }}
                      className={cn('flex w-full items-center justify-between gap-2 px-3 py-2 text-start text-sm hover:bg-slate-50 dark:hover:bg-slate-800', form.securityId === String(s.id) && 'bg-brand-50 dark:bg-brand-500/10')}
                    >
                      <span className="min-w-0 truncate">
                        {s.nameAr ?? s.nameEn}
                        {s.industry && <span className="ms-1.5 text-xs text-slate-500">· {industryLabel(s.industry)}</span>}
                      </span>
                      <span className="num font-bold" dir="ltr">
                        {s.symbol}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <p className="flex items-start gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-600 dark:bg-slate-800/60 dark:text-slate-300">
            <Search className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            {tl('لا توجد قائمة رموز موثقة لأن مزود الأسعار غير مفعّل. أدخل اسم الشركة ورمزها كما يظهران في تطبيق شركة السمسرة — يُستخدمان للتعريف فقط، ويُسعَّر السهم يدوياً.')}
          </p>
        )}
        {chosen ? (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-brand-200 bg-brand-50/60 px-3 py-2 text-sm dark:border-brand-500/30 dark:bg-brand-500/10">
            <span>
              {tl('سهم من القائمة الموثقة:')}{' '}<b dir="ltr">{chosen.symbol}</b> — {chosen.nameAr ?? chosen.nameEn}
            </span>
            <Button size="sm" variant="ghost" onClick={() => set('securityId', '')}>
              {tl('إلغاء الاختيار')}
            </Button>
          </div>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <TextField label={tl('اسم الشركة')} required={!form.securityId} maxLength={120} value={form.name} onChange={(e) => set('name', e.target.value)} error={errors.name} placeholder={tl('مثال: البنك التجاري الدولي')} />
          <TextField label={tl('الرمز (اختياري)')} dir="ltr" maxLength={20} disabled={Boolean(form.securityId)} value={form.symbol} onChange={(e) => set('symbol', e.target.value.toUpperCase())} error={errors.symbol} placeholder="COMI" />
        </div>
        <SelectField
          label={tl('النوع')}
          value={form.assetType}
          onChange={(e) => set('assetType', e.target.value as InvestmentAssetType)}
          error={errors.assetType}
          hint={form.assetType === 'fund' ? tl('الصندوق يُقيَّم بسعر الوثيقة (NAV) الذي تدخله، ولا تُحسب له مؤشرات فنية.') : undefined}
        >
          {INVESTMENT_ASSET_TYPES.map((k) => (
            <option key={k} value={k}>
              {INVESTMENT_ASSET_TYPE_LABELS[k]}
            </option>
          ))}
        </SelectField>
        <TextField
          label={tl('القطاع (اختياري)')}
          maxLength={60}
          list="asset-sectors"
          value={form.sector}
          onChange={(e) => set('sector', e.target.value)}
          error={errors.sector}
          placeholder={tl('مثال: البنوك')}
          hint={tl('اختر من قطاعات البورصة المصرية أو اكتب تصنيفك — يُستخدم لتركّز القطاعات ولا يُملأ تلقائياً.')}
        />
        <datalist id="asset-sectors">
          {sectors.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
        {form.securityId && active && (!chosen || chosen.provider === detail.market.provider) && (
          <SelectField label={tl('مصدر السعر')} value={form.priceSource} onChange={(e) => set('priceSource', e.target.value as 'manual' | 'provider')} error={errors.priceSource} hint={tl('السعر الآلي = سعر إغلاق آخر جلسة من المزود. اليدوي لا يُستبدل تلقائياً أبداً.')}>
            <option value="manual">{tl('يدوي (أُدخل السعر بنفسي)')}</option>
            <option value="provider">{tl('آلي من {0}', [detail.market.providerName])}</option>
          </SelectField>
        )}
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- transactions

const TYPES: InvestmentTxType[] = ['buy', 'sell', 'dividend', 'deposit', 'withdrawal', 'fee', 'tax'];

export function TransactionModal({
  detail,
  initialType = 'buy',
  assetId,
  correcting,
  onClose,
}: {
  detail: InvestmentPortfolioDetail;
  initialType?: InvestmentTxType;
  assetId?: number;
  /** Correct this transaction (reverse it and record the form's values). */
  correcting?: InvestmentTransaction;
  onClose: () => void;
}) {
  const { record, correct } = useInvestmentMutations();
  const wallets = useMasterList('wallets');
  const [requestId] = useState(newRequestId);
  const [confirming, setConfirming] = useState(false);
  const c = correcting;
  const { form, set, errors, submit } = useEntityForm({
    type: (c?.type ?? initialType) as InvestmentTxType,
    assetId: c?.assetId ? String(c.assetId) : assetId ? String(assetId) : '',
    tradeDate: c?.tradeDate ?? today(),
    tradeTime: c?.tradeTime ?? '',
    quantity: c?.quantity ? c.quantity.replace(/\.?0+$/, '') : '',
    unitPrice: c?.unitPrice ? c.unitPrice.replace(/\.?0+$/, '') : '',
    amount: c && !c.quantity ? c.grossAmount : '',
    fees: c && Money.of(c.fees).isPositive() ? c.fees : '',
    taxes: c && Money.of(c.taxes).isPositive() ? c.taxes : '',
    notes: c?.notes ?? '',
    useWallet: Boolean(c?.walletId),
    walletId: c?.walletId ? String(c.walletId) : '',
    fundFromNewCapital: false,
    feeCategory: (c?.feeCategory ?? '') as string,
    reason: '',
  });
  const t = form.type;
  const trade = t === 'buy' || t === 'sell';
  const needsAsset = trade;
  const capital = t === 'deposit' || t === 'withdrawal';
  const holding = detail.holdings.find((h) => String(h.asset.id) === form.assetId);
  const err = (k: string) => errors[k] ?? errors[`transaction.${k}`];

  const payload = (f: typeof form) => {
    const base = { type: f.type, tradeDate: f.tradeDate, tradeTime: f.tradeTime || null, notes: f.notes, requestId };
    if (f.type === 'buy' || f.type === 'sell') {
      return { ...base, assetId: Number(f.assetId) || undefined, quantity: f.quantity, unitPrice: f.unitPrice, fees: f.fees || '0', taxes: f.taxes || '0', ...(f.type === 'buy' ? { fundFromNewCapital: f.fundFromNewCapital } : {}) };
    }
    if (f.type === 'dividend') return { ...base, assetId: f.assetId ? Number(f.assetId) : null, amount: f.amount, fees: f.fees || '0', taxes: f.taxes || '0' };
    if (f.type === 'deposit' || f.type === 'withdrawal') return { ...base, amount: f.amount, walletId: fundingWalletId(f.useWallet, f.walletId) };
    if (f.type === 'fee') return { ...base, amount: f.amount, assetId: f.assetId ? Number(f.assetId) : null, feeCategory: f.feeCategory || null };
    return { ...base, amount: f.amount, assetId: f.assetId ? Number(f.assetId) : null };
  };

  // Live figures (the server recomputes them; these are for the preview only).
  const qtyOk = QUANTITY_PATTERN.test(form.quantity) && Number(form.quantity) > 0;
  const priceOk = PRICE_PATTERN.test(form.unitPrice) && Number(form.unitPrice) > 0;
  const m = (v: string) => (v && Money.isValid(v) ? v : '0');
  const gross = trade ? (qtyOk && priceOk ? tradeGross(form.quantity, form.unitPrice) : null) : Money.isValid(form.amount) && form.amount ? Money.of(form.amount).toString() : null;
  const net = gross ? transactionNet(t, gross, t === 'buy' || t === 'sell' || t === 'dividend' ? m(form.fees) : '0', t === 'buy' || t === 'sell' || t === 'dividend' ? m(form.taxes) : '0') : null;
  const wallet = wallets.data?.find((w) => String(w.id) === form.walletId);
  const walletMove = capital && form.useWallet && wallet && net;
  // A correction first returns the original's effect on its wallet, then applies the corrected amount.
  const walletBase = wallet ? (c?.walletId === wallet.id ? (c.type === 'deposit' ? Money.of(wallet.balance.balance).plus(c.netAmount) : Money.of(wallet.balance.balance).minus(c.netAmount)) : Money.of(wallet.balance.balance)) : null;
  const oversell = t === 'sell' && holding && qtyOk && new FinanceDecimal(form.quantity).gt(holding.quantity);
  const cash = detail.figures.cash;
  const short = t === 'buy' && net && !form.fundFromNewCapital && Money.of(net).gt(cash);

  const busy = record.isPending || correct.isPending;
  const save = submit(
    c ? investmentCorrectSchema : investmentTransactionSchema,
    async (data) => {
      if (c) await correct.mutateAsync({ id: c.id, body: data });
      else await record.mutateAsync({ portfolioId: detail.portfolio.id, body: data });
    },
    c ? tl('تم تصحيح العملية') : tl('تم تسجيل العملية'),
    onClose,
    (f) => (c ? { reason: f.reason, transaction: payload(f) } : payload(f)),
  );
  const onSubmit = (e: React.FormEvent) => {
    // A movement of wallet money is confirmed explicitly before it is sent.
    if (walletMove && !confirming) {
      e.preventDefault();
      setConfirming(true);
      return;
    }
    return save(e);
  };

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      variant="drawer"
      title={c ? tl('تصحيح: {0}', [INVESTMENT_TX_LABELS[c.type]]) : tl('تسجيل عملية')}
      description={c ? tl('تُعكس العملية الأصلية (وتبقى ظاهرة في السجل مع السبب) وتُسجل العملية المصححة بدلاً منها في خطوة واحدة.') : tl('{0} · نقدية المحفظة {1}', [detail.portfolio.name, formatMoney(cash)])}
      footer={<Footer onClose={onClose} busy={busy} form="investment-tx-form" label={walletMove && confirming ? (t === 'deposit' ? tl('تأكيد الخصم من المحفظة') : tl('تأكيد الإيداع في المحفظة')) : c ? tl('تصحيح') : tl('تسجيل')} variant={walletMove && confirming ? 'success' : 'primary'} />}
    >
      <form id="investment-tx-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        {!c && (
          <SelectField label={tl('نوع العملية')} value={t} onChange={(e) => (set('type', e.target.value as InvestmentTxType), setConfirming(false))}>
            {TYPES.map((x) => (
              <option key={x} value={x}>
                {INVESTMENT_TX_LABELS[x]}
              </option>
            ))}
          </SelectField>
        )}
        {(needsAsset || t === 'dividend' || t === 'fee' || t === 'tax') && (
          <SelectField
            label={needsAsset ? tl('السهم') : tl('السهم (اختياري)')}
            required={needsAsset}
            value={form.assetId}
            onChange={(e) => set('assetId', e.target.value)}
            error={err('assetId')}
            hint={t === 'dividend' && !form.assetId ? tl('تُسجَّل كتوزيعة غير محددة: تدخل النقدية الآن، وتربطها بالسهم لاحقاً من صفحة التوزيعات.') : undefined}
          >
            <option value="">{needsAsset ? tl('اختر السهم…') : t === 'dividend' ? tl('توزيعة غير محددة (أربطها بالسهم لاحقاً)') : tl('رسوم عامة على المحفظة')}</option>
            {detail.assets.map((a) => {
              const h = detail.holdings.find((x) => x.asset.id === a.id);
              return (
                <option key={a.id} value={a.id}>
                  {a.name}
                  {a.symbol ? ` (${a.symbol})` : ''}
                  {h?.open ? tl(' — {0} سهم', [formatQty(h.quantity)]) : ''}
                </option>
              );
            })}
          </SelectField>
        )}
        {needsAsset && detail.assets.length === 0 && <p className="text-xs text-amber-700 dark:text-amber-300">{tl('أضف السهم أولاً من «إضافة سهم».')}</p>}
        {t === 'fee' && (
          <SelectField
            label={tl('نوع الرسوم')}
            value={form.feeCategory}
            onChange={(e) => set('feeCategory', e.target.value)}
            error={err('feeCategory')}
            hint={tl('عمولة الشراء والبيع تُسجَّل مع العملية نفسها؛ اشتراك المنصة (مثل ثاندر) يظهر منفصلاً في التقارير.')}
          >
            <option value="">{tl('غير محدد')}</option>
            {INVESTMENT_FEE_CATEGORIES.map((k) => (
              <option key={k} value={k}>
                {INVESTMENT_FEE_CATEGORY_LABELS[k]}
              </option>
            ))}
          </SelectField>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label={tl('التاريخ')} type="date" required max={today()} value={form.tradeDate} onChange={(e) => set('tradeDate', e.target.value)} error={err('tradeDate')} />
          <TextField label={tl('الوقت (اختياري)')} type="time" value={form.tradeTime} onChange={(e) => set('tradeTime', e.target.value)} error={err('tradeTime')} />
        </div>
        {trade ? (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <TextField
                label={tl('عدد الأسهم')}
                required
                inputMode="decimal"
                dir="ltr"
                value={form.quantity}
                onChange={(e) => set('quantity', e.target.value)}
                error={err('quantity') || (oversell ? tl('المتاح {0} سهم فقط', [formatQty(holding!.quantity)]) : undefined)}
                hint={t === 'sell' && holding ? tl('المتاح: {0} سهم', [formatQty(holding.quantity)]) : undefined}
              />
              <TextField money label={tl('سعر السهم (ج.م)')} required inputMode="decimal" dir="ltr" value={form.unitPrice} onChange={(e) => set('unitPrice', e.target.value)} error={err('unitPrice')} hint={tl('حتى 4 منازل عشرية')} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <MoneyField label={tl('العمولة والرسوم')} value={form.fees} onChange={(e) => set('fees', e.target.value)} error={err('fees')} />
              <MoneyField label={tl('الضرائب')} value={form.taxes} onChange={(e) => set('taxes', e.target.value)} error={err('taxes')} />
            </div>
          </>
        ) : (
          <div className={cn('grid gap-3', t === 'dividend' && 'sm:grid-cols-3')}>
            <MoneyField label={t === 'dividend' ? tl('إجمالي التوزيع') : tl('المبلغ')} required value={form.amount} onChange={(e) => set('amount', e.target.value)} error={err('amount')} />
            {t === 'dividend' && (
              <>
                <MoneyField label={tl('رسوم')} value={form.fees} onChange={(e) => set('fees', e.target.value)} error={err('fees')} />
                <MoneyField label={tl('ضرائب')} value={form.taxes} onChange={(e) => set('taxes', e.target.value)} error={err('taxes')} />
              </>
            )}
          </div>
        )}

        {t === 'buy' && c && <p className="text-xs leading-5 text-slate-500">{tl('إن كان هذا الشراء ممولاً بإيداع رأس مال مستقل فلن يتغير الإيداع تلقائياً؛ صحّحه من «الإعدادات ← رأس المال» إن لزم.')}</p>}
        {t === 'buy' && !c && (
          <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
            <input type="checkbox" className="mt-1 size-4 accent-brand-600" checked={form.fundFromNewCapital} onChange={(e) => set('fundFromNewCapital', e.target.checked)} />
            <span>
              {tl('تمويل الشراء برأس مال جديد')}
              <span className="block text-xs text-slate-500">{tl('يُسجَّل إيداع رأس مال بنفس التكلفة وبنفس التاريخ (داخل المحفظة فقط، دون خصم من محافظك).')}</span>
            </span>
          </label>
        )}

        {capital && (
          <FundingMethodField
            direction={t}
            useWallet={form.useWallet}
            onUseWallet={(v) => (set('useWallet', v), setConfirming(false))}
            walletId={form.walletId}
            onWallet={(v) => (set('walletId', v), setConfirming(false))}
            amount={null}
            error={err('walletId')}
            keepWalletId={c?.walletId ?? undefined}
          />
        )}

        {gross && net && (
          <Summary
            rows={[
              ...(trade ? ([[tl('القيمة (العدد × السعر)'), formatMoney(gross)]] as [string, ReactNode][]) : []),
              ...(Money.of(m(form.fees)).isPositive() && (trade || t === 'dividend') ? ([[tl('الرسوم'), formatMoney(form.fees)]] as [string, ReactNode][]) : []),
              ...(Money.of(m(form.taxes)).isPositive() && (trade || t === 'dividend') ? ([[tl('الضرائب'), formatMoney(form.taxes)]] as [string, ReactNode][]) : []),
              [t === 'buy' ? tl('إجمالي التكلفة') : t === 'sell' || t === 'dividend' ? tl('الصافي المستلم') : tl('المبلغ'), formatMoney(net)],
            ]}
          />
        )}
        {short && (
          <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />{' '}{tl('نقدية المحفظة {0} أقل من التكلفة. أضف رأس مال أولاً أو فعّل «تمويل الشراء برأس مال جديد».', [formatMoney(cash)])}
          </p>
        )}
        {walletMove && (
          <div className={cn('rounded-xl px-3 py-2 text-sm leading-6', confirming ? 'bg-emerald-50 text-emerald-900 ring-1 ring-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-200 dark:ring-emerald-500/30' : 'bg-amber-50 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200')}>
            {c?.walletId === wallet!.id && <span className="block text-xs">{tl('يُعاد أولاً أثر العملية الأصلية ({0}) على «{1}».', [formatMoney(c.netAmount), wallet!.name])}</span>}
            {t === 'deposit' ? tl('سيُخصم') : tl('سيُضاف')} {formatMoney(net!)} {t === 'deposit' ? tl('من') : tl('إلى')}{' '}{tl('«{0}»: الرصيد {1} ←{2}{3}', [wallet!.name, formatMoney(wallet!.balance.balance), ' ', formatMoney(t === 'deposit' ? walletBase!.minus(net!) : walletBase!.plus(net!))])}
            {confirming && <span className="block text-xs">{tl('راجع ثم اضغط التأكيد. تُسجَّل كحركة استثمار — ليست دخلاً ولا مصروفاً.')}</span>}
          </div>
        )}
        <TextAreaField label={tl('ملاحظات')} rows={2} maxLength={500} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={err('notes')} />
        {c && capital && net && !Money.of(net).eq(c.netAmount) && (
          <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-600 dark:bg-slate-800/60 dark:text-slate-300">
            {tl('تتغير نقدية المحفظة بالفرق: {0}{1}. تبقى العملية الأصلية في السجل معكوسة مع السبب.', [(t === 'deposit') === Money.of(net).gt(c.netAmount) ? '+' : '−', formatMoney(Money.of(net).minus(c.netAmount).abs().toString())])}
          </p>
        )}
        {c && <TextField label={tl('سبب التصحيح')} required maxLength={300} value={form.reason} onChange={(e) => set('reason', e.target.value)} error={errors.reason} placeholder={tl('مثال: السعر الصحيح في إشعار التنفيذ 45')} />}
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- reversal

export function ReverseModal({ tx, onClose }: { tx: InvestmentTransaction; onClose: () => void }) {
  const { reverse } = useInvestmentMutations();
  const { form, set, errors, submit } = useEntityForm({ reason: '' });
  const onSubmit = submit(investmentReverseSchema, (data) => reverse.mutateAsync({ id: tx.id, reason: data.reason }), tl('تم عكس العملية'), onClose);
  return (
    <Modal
      open
      onClose={onClose}
      busy={reverse.isPending}
      size="sm"
      title={tl('عكس: {0}', [INVESTMENT_TX_LABELS[tx.type]])}
      description={tl('{0} · {1}. تبقى العملية في السجل مع السبب ولا تُحتسب.{2}', [formatShortDate(tx.tradeDate), formatMoney(tx.netAmount), tx.walletId ? tl(' ويُعاد أثرها على «{0}».', [tx.walletName]) : ''])}
      footer={<Footer onClose={onClose} busy={reverse.isPending} form="reverse-form" label={tl('عكس العملية')} variant="danger" />}
    >
      <form id="reverse-form" noValidate onSubmit={onSubmit}>
        <TextField label={tl('السبب')} required maxLength={300} value={form.reason} onChange={(e) => set('reason', e.target.value)} error={errors.reason} placeholder={tl('مثال: سُجلت مرتين')} />
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- note only

/** Edit a transaction's note in place: no amount, date or balance changes (the old note stays in the change history). */
export function NotesModal({ tx, onClose }: { tx: InvestmentTransaction; onClose: () => void }) {
  const { updateNotes } = useInvestmentMutations();
  const { form, set, errors, submit } = useEntityForm({ notes: tx.notes ?? '' });
  const onSubmit = submit(investmentTransactionNotesSchema, (data) => updateNotes.mutateAsync({ id: tx.id, notes: data.notes ?? '' }), tl('تم حفظ الملاحظة'), onClose);
  return (
    <Modal
      open
      onClose={onClose}
      busy={updateNotes.isPending}
      size="sm"
      title={tl('ملاحظة: {0}', [INVESTMENT_TX_LABELS[tx.type]])}
      description={tl('{0} · {1}. تتغير الملاحظة فقط؛ لتعديل المبلغ أو التاريخ أو الكمية استخدم «تعديل».', [formatShortDate(tx.tradeDate), formatMoney(tx.netAmount)])}
      footer={<Footer onClose={onClose} busy={updateNotes.isPending} form="notes-form" label={tl('حفظ')} />}
    >
      <form id="notes-form" noValidate onSubmit={onSubmit}>
        <TextAreaField label={tl('ملاحظات')} rows={3} maxLength={500} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}

/** Classify a stand-alone fee (only its category changes; amounts and dates stay). */
export function FeeCategoryModal({ tx, onClose }: { tx: InvestmentTransaction; onClose: () => void }) {
  const { updateFeeCategory } = useInvestmentMutations();
  const { form, set, errors, submit } = useEntityForm({ feeCategory: (tx.feeCategory ?? '') as string });
  const onSubmit = submit(investmentFeeCategorySchema, (data) => updateFeeCategory.mutateAsync({ id: tx.id, feeCategory: data.feeCategory }), tl('تم حفظ نوع الرسوم'), onClose);
  return (
    <Modal
      open
      onClose={onClose}
      busy={updateFeeCategory.isPending}
      size="sm"
      title={tl('نوع الرسوم')}
      description={tl('{0} · {1}. يتغير التصنيف فقط؛ المبلغ والتاريخ كما هما.', [formatShortDate(tx.tradeDate), formatMoney(tx.netAmount)])}
      footer={<Footer onClose={onClose} busy={updateFeeCategory.isPending} form="fee-category-form" label={tl('حفظ')} />}
    >
      <form id="fee-category-form" noValidate onSubmit={onSubmit}>
        <SelectField label={tl('نوع الرسوم')} value={form.feeCategory} onChange={(e) => set('feeCategory', e.target.value)} error={errors.feeCategory}>
          <option value="">{tl('غير محدد')}</option>
          {INVESTMENT_FEE_CATEGORIES.map((k) => (
            <option key={k} value={k}>
              {INVESTMENT_FEE_CATEGORY_LABELS[k]}
            </option>
          ))}
        </SelectField>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- prices and valuations

export function PriceModal({ detail, assetId, record, onClose }: { detail: InvestmentPortfolioDetail; assetId?: number; /** Edit this recorded price (its stock stays). */ record?: InvestmentPriceRecord; onClose: () => void }) {
  const { setPrice, updatePrice } = useInvestmentMutations();
  const { form, set, errors, submit } = useEntityForm({
    assetId: record ? String(record.assetId) : assetId ? String(assetId) : String(detail.holdings.find((h) => h.open && !h.asset.autoPrices)?.asset.id ?? detail.assets.find((a) => !a.autoPrices)?.id ?? ''),
    price: record ? record.price.replace(/\.?0+$/, '') : '',
    priceDate: record?.priceDate ?? today(),
    // A new reading today gets the current time (several readings a day are kept apart by their time); empty = the day's price.
    priceTime: record ? (record.priceTime ?? '') : currentTime(),
    note: record?.note ?? '',
    open: record?.open?.replace(/\.?0+$/, '') ?? '',
    high: record?.high?.replace(/\.?0+$/, '') ?? '',
    low: record?.low?.replace(/\.?0+$/, '') ?? '',
    volume: record?.volume ?? '',
  });
  const [timeTouched, setTimeTouched] = useState(Boolean(record));
  const [session, setSession] = useState(Boolean(record && (record.open || record.high || record.low || record.volume)));
  // One id for this price while the form is open: sent again after a lost answer, the saved price is found, never saved twice.
  const [requestId] = useState(() => crypto.randomUUID());
  const holding = detail.holdings.find((h) => String(h.asset.id) === form.assetId);
  const fund = detail.assets.find((a) => String(a.id) === form.assetId)?.assetType === 'fund';
  const busy = setPrice.isPending || updatePrice.isPending;
  const onSubmit = submit(
    investmentPriceSchema,
    (data) => (record ? updatePrice.mutateAsync({ id: record.id, body: data }) : setPrice.mutateAsync({ assetId: Number(form.assetId), body: data })),
    record ? tl('تم تعديل السعر') : tl('تم تحديث السعر'),
    onClose,
    (f) => ({
      price: f.price,
      priceDate: f.priceDate,
      priceTime: f.priceTime,
      note: f.note,
      ...(record ? {} : { requestId }),
      // The day's open / high / low / volume go with a day's price only (a timed reading has none).
      ...(session && !f.priceTime && !fund ? { open: f.open, high: f.high, low: f.low, volume: f.volume } : {}),
    }),
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      title={record ? tl('تعديل سعر مسجل') : tl('تحديث السعر يدوياً')}
      description={
        record
          ? tl('يتغير هذا السجل فقط (القيمة أو التاريخ أو الملاحظة) ويُحفظ القديم في سجل التعديلات. لا تتغير أي عملية أو كمية أو تكلفة أو رصيد.')
          : tl('السعر اليدوي يُقيّم السهم ولا يغيّر أي عملية أو كمية أو تكلفة أو رصيد محفظة. يمكن تسجيل أكثر من قراءة في اليوم بأوقات مختلفة، ويُقيَّم السهم بأحدثها. بدون وقت يكون سعر اليوم، وإدخاله مرة أخرى لنفس التاريخ يعدّله ويُحفظ القديم في السجل.')
      }
      footer={<Footer onClose={onClose} busy={busy} form="price-form" label={tl('حفظ السعر')} />}
    >
      <form id="price-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <SelectField label={tl('السهم')} required disabled={Boolean(record)} value={form.assetId} onChange={(e) => set('assetId', e.target.value)}>
          {/* A listed stock's price arrives automatically: only the others are typed (an edited record keeps its stock). */}
          {detail.assets.filter((a) => record || !a.autoPrices || String(a.id) === form.assetId).map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
              {a.symbol ? ` (${a.symbol})` : ''}
            </option>
          ))}
        </SelectField>
        {holding?.price && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-slate-500">{tl('السعر الحالي:')}</span> <PriceText value={holding.price.price} className="font-semibold" /> <PriceSource price={holding.price} compact />
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField
            money
            label={fund ? tl('سعر الوثيقة NAV (ج.م)') : tl('السعر (ج.م)')}
            required
            inputMode="decimal"
            dir="ltr"
            value={form.price}
            onChange={(e) => set('price', e.target.value)}
            error={errors.price}
            hint={tl('حتى 4 منازل عشرية')}
          />
          <TextField
            label={tl('تاريخ السعر')}
            type="date"
            required
            max={today()}
            value={form.priceDate}
            onChange={(e) => {
              set('priceDate', e.target.value);
              // An untouched time follows the date: now for today, none for an earlier day.
              if (!timeTouched) set('priceTime', e.target.value === today() ? currentTime() : '');
            }}
            error={errors.priceDate}
          />
        </div>
        <TextField
          label={tl('وقت القراءة (اختياري)')}
          type="time"
          step={1}
          dir="ltr"
          value={form.priceTime}
          onChange={(e) => {
            setTimeTouched(true);
            set('priceTime', e.target.value);
          }}
          error={errors.priceTime}
          hint={tl('بتوقيت القاهرة، بالثانية لو حابب. سجّل أكثر من قراءة في اليوم بأوقات مختلفة؛ اتركه فارغًا لسعر اليوم بدون وقت.')}
        />
        {!fund && !form.priceTime && (
          <div className="flex flex-col gap-3">
            <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
              <input type="checkbox" className="size-4 rounded" checked={session} onChange={(e) => setSession(e.target.checked)} />
              {tl('بيانات الجلسة: الفتح والأعلى والأقل والحجم (اختياري)')}
            </label>
            {session && (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <TextField label={tl('الفتح')} inputMode="decimal" dir="ltr" value={form.open} onChange={(e) => set('open', e.target.value)} error={errors.open} />
                <TextField label={tl('الأعلى')} inputMode="decimal" dir="ltr" value={form.high} onChange={(e) => set('high', e.target.value)} error={errors.high} />
                <TextField label={tl('الأقل')} inputMode="decimal" dir="ltr" value={form.low} onChange={(e) => set('low', e.target.value)} error={errors.low} />
                <TextField label={tl('الحجم')} inputMode="numeric" dir="ltr" value={form.volume} onChange={(e) => set('volume', e.target.value)} error={errors.volume} />
              </div>
            )}
          </div>
        )}
        <TextField label={tl('ملاحظة (اختياري)')} maxLength={300} value={form.note} onChange={(e) => set('note', e.target.value)} error={errors.note} placeholder={tl('مثال: سعر الإغلاق من تطبيق السمسرة')} />
      </form>
    </Modal>
  );
}

export function ValuationModal({ detail, record, onClose }: { detail: InvestmentPortfolioDetail; /** Edit this valuation. */ record?: InvestmentValuation; onClose: () => void }) {
  const { setValuation, updateValuation } = useInvestmentMutations();
  const { form, set, errors, submit } = useEntityForm({ valuationDate: record?.valuationDate ?? today(), value: record?.value ?? '', note: record?.note ?? '' });
  const busy = setValuation.isPending || updateValuation.isPending;
  const onSubmit = submit(
    investmentValuationSchema,
    (data) => (record ? updateValuation.mutateAsync({ id: record.id, body: data }) : setValuation.mutateAsync({ portfolioId: detail.portfolio.id, body: data })),
    record ? tl('تم تعديل التقييم') : tl('تم تسجيل التقييم'),
    onClose,
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      title={record ? tl('تعديل تقييم المحفظة') : tl('تسجيل قيمة المحفظة')}
      description={tl('القيمة الكلية للمحفظة في هذا التاريخ (الأسهم + النقدية) كما في كشف حسابك. لا تُنشأ أي عملية شراء أو بيع، ولا تُفترض أسعار للأسهم.')}
      footer={<Footer onClose={onClose} busy={busy} form="valuation-form" label={tl('حفظ التقييم')} />}
    >
      <form id="valuation-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <MoneyField label={tl('قيمة المحفظة')} required value={form.value} onChange={(e) => set('value', e.target.value)} error={errors.value} />
          <TextField label={tl('التاريخ')} type="date" required max={today()} value={form.valuationDate} onChange={(e) => set('valuationDate', e.target.value)} error={errors.valuationDate} />
        </div>
        <TextField label={tl('ملاحظة (اختياري)')} maxLength={300} value={form.note} onChange={(e) => set('note', e.target.value)} error={errors.note} placeholder={tl('مثال: كشف حساب شهر يونيو')} />
        <p className="text-xs text-slate-500">{tl('صافي رأس المال المستثمر حتى الآن: {0}', [formatMoney(detail.figures.netInvested)])}</p>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- modes

export function ValuationModeModal({ detail, onClose }: { detail: InvestmentPortfolioDetail; onClose: () => void }) {
  const { setValuationMode } = useInvestmentMutations();
  const next: InvestmentValuationMode = detail.portfolio.valuationMode === 'holdings' ? 'manual' : 'holdings';
  const busy = setValuationMode.isPending;
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      size="sm"
      title={next === 'manual' ? tl('التحويل إلى التقييم اليدوي؟') : tl('التحويل إلى القيمة من الأسهم؟')}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {tl('إلغاء')}
          </Button>
          <Button loading={busy} onClick={() => setValuationMode.mutateAsync({ id: detail.portfolio.id, valuationMode: next }).then(onClose, () => undefined)}>
            {tl('تأكيد')}
          </Button>
        </>
      }
    >
      <p className="text-sm leading-6 text-slate-600 dark:text-slate-300">
        {next === 'manual'
          ? tl('ستُحسب قيمة المحفظة من آخر تقييم تسجله بنفسك (مع ما أُضيف أو سُحب من رأس مال بعده). لا تُجمع مع قيمة الأسهم أبداً. العمليات والأسعار المسجلة تبقى كما هي.')
          : tl('ستُحسب القيمة من النقدية + الأسهم × آخر سعر. التقييمات اليدوية تبقى محفوظة لكنها لا تُستخدم في هذا الوضع.')}
      </p>
    </Modal>
  );
}
