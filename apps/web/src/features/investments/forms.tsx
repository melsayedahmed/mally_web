import {
  FinanceDecimal,
  INVESTMENT_TX_LABELS,
  type InvestmentAsset,
  type InvestmentFundingMode,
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
  formatMoney,
  investmentAssetSchema,
  investmentCorrectSchema,
  investmentPortfolioCreateSchema,
  investmentPortfolioUpdateSchema,
  investmentPriceSchema,
  investmentReverseSchema,
  investmentTransactionNotesSchema,
  investmentTransactionSchema,
  investmentValuationSchema,
  today,
  tradeGross,
  transactionNet,
} from '@pfm/shared';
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
import { optionLabel, selectableOptions } from '../settings/options';
import { useEntityForm } from '../settings/useEntityForm';
import { useInvestmentMutations, useSecuritySearch } from './hooks';
import { FundingExplainer, PriceSource, PriceText, formatQty } from './ui';

const newRequestId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : undefined);

function Footer({ onClose, busy, form, label, variant = 'primary' }: { onClose: () => void; busy: boolean; form: string; label: string; variant?: 'primary' | 'danger' | 'success' }) {
  return (
    <>
      <Button variant="secondary" onClick={onClose} disabled={busy}>
        إلغاء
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
  const wallets = useMasterList('wallets');
  const [requestId] = useState(newRequestId);
  const { form, set, errors, submit } = useEntityForm({
    name: portfolio?.name ?? '',
    description: portfolio?.description ?? '',
    initialCapital: '',
    initialDate: today(),
    fundingMode: 'standalone' as InvestmentFundingMode,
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
    ? submit(investmentPortfolioUpdateSchema, async (data) => done(await updatePortfolio.mutateAsync({ id: portfolio.id, body: data })), 'تم الحفظ', () => undefined)
    : submit(
        investmentPortfolioCreateSchema,
        async (data) => done(await createPortfolio.mutateAsync(data)),
        'تم إنشاء المحفظة الاستثمارية',
        () => undefined,
        (f) => ({
          name: f.name,
          description: f.description,
          initialCapital: f.initialCapital,
          initialDate: f.initialDate,
          fundingMode: f.fundingMode,
          valuationMode: f.valuationMode,
          initialWalletId: f.fundingMode === 'linked' && f.fromWallet && f.initialWalletId ? Number(f.initialWalletId) : null,
          requestId,
        }),
      );
  const wallet = wallets.data?.find((w) => String(w.id) === form.initialWalletId);
  const capitalOk = Money.isValid(form.initialCapital) && Money.of(form.initialCapital).isPositive();

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      variant="drawer"
      title={portfolio ? `تعديل ${portfolio.name}` : 'محفظة استثمار جديدة (البورصة المصرية)'}
      description={portfolio ? undefined : 'العملة: الجنيه المصري. يمكنك البدء برأس مال وتسجيل الأسهم لاحقاً، أو تسجيل قيمة المحفظة يدوياً فقط.'}
      footer={<Footer onClose={onClose} busy={busy} form="portfolio-form" label={portfolio ? 'حفظ' : 'إنشاء المحفظة'} />}
    >
      <form id="portfolio-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <TextField label="اسم المحفظة" required maxLength={60} value={form.name} onChange={(e) => set('name', e.target.value)} error={errors.name} placeholder="مثال: محفظة البورصة طويلة الأجل" />
        <TextAreaField label="وصف (اختياري)" rows={2} maxLength={500} value={form.description} onChange={(e) => set('description', e.target.value)} error={errors.description} />
        {!portfolio && (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <MoneyField label="رأس المال المبدئي (اختياري)" value={form.initialCapital} onChange={(e) => set('initialCapital', e.target.value)} error={errors.initialCapital} hint="مثال: 50,000" />
              <TextField label="تاريخه" type="date" required max={today()} value={form.initialDate} onChange={(e) => set('initialDate', e.target.value)} error={errors.initialDate} />
            </div>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1.5 text-[13px] font-bold text-slate-800 dark:text-slate-100">طريقة التمويل</legend>
              <Segmented
                label="طريقة التمويل"
                value={form.fundingMode}
                onChange={(v) => set('fundingMode', v)}
                options={[
                  { value: 'standalone', label: 'مستقلة (لا تمس محافظي)' },
                  { value: 'linked', label: 'مرتبطة بمحفظة' },
                ]}
              />
              <FundingExplainer mode={form.fundingMode} />
              {form.fundingMode === 'linked' && (
                <div className="flex flex-col gap-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
                  <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
                    <input type="checkbox" className="mt-1 size-4 accent-brand-600" checked={form.fromWallet} onChange={(e) => set('fromWallet', e.target.checked)} />
                    <span>اخصم رأس المال المبدئي من محفظة</span>
                  </label>
                  {form.fromWallet && (
                    <SelectField label="المحفظة" required value={form.initialWalletId} onChange={(e) => set('initialWalletId', e.target.value)} error={errors.initialWalletId}>
                      <option value="">اختر المحفظة…</option>
                      {selectableOptions(wallets.data)
                        .filter((w) => w.type !== 'card')
                        .map((o) => (
                          <option key={o.id} value={o.id}>
                            {optionLabel(o)} — {formatMoney(o.balance.balance)}
                          </option>
                        ))}
                    </SelectField>
                  )}
                  {form.fromWallet && wallet && capitalOk && (
                    <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
                      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                      سيُخصم {formatMoney(form.initialCapital)} من «{wallet.name}»: الرصيد {formatMoney(wallet.balance.balance)} ← {formatMoney(Money.of(wallet.balance.balance).minus(form.initialCapital))}
                    </p>
                  )}
                </div>
              )}
            </fieldset>
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-1.5 text-[13px] font-bold text-slate-800 dark:text-slate-100">طريقة حساب القيمة</legend>
              <Segmented
                label="طريقة حساب القيمة"
                value={form.valuationMode}
                onChange={(v) => set('valuationMode', v)}
                options={[
                  { value: 'holdings', label: 'من الأسهم وأسعارها' },
                  { value: 'manual', label: 'تقييم يدوي للمحفظة' },
                ]}
              />
              <p className="text-xs leading-5 text-slate-500">
                {form.valuationMode === 'holdings'
                  ? 'القيمة = نقدية المحفظة + عدد كل سهم × آخر سعر مسجل له.'
                  : 'تسجل قيمة المحفظة كلها بنفسك (مثلاً من كشف حساب الشركة) دون إدخال أسعار الأسهم. مثال: بدأت بـ 50,000 وقيمتها الآن 70,000.'}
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
  });
  // Your own classification only: suggestions are the sectors you already used.
  const sectors = [...new Set(detail.assets.map((a) => a.sector).filter((s): s is string => Boolean(s)))].sort((a, b) => a.localeCompare(b, 'ar'));
  const chosen = asset?.security && String(asset.security.id) === form.securityId ? asset.security : search.data?.results.find((s) => String(s.id) === form.securityId);
  const busy = addAsset.isPending || updateAsset.isPending;
  const prepare = (f: typeof form) => ({ name: f.name, symbol: f.securityId ? null : f.symbol, securityId: f.securityId ? Number(f.securityId) : null, priceSource: f.securityId ? f.priceSource : 'manual', sector: f.sector });
  const onSubmit = submit(
    investmentAssetSchema,
    (data) =>
      asset
        ? updateAsset.mutateAsync({ id: asset.id, body: data })
        : addAsset.mutateAsync({ portfolioId: detail.portfolio.id, body: data }).then((r) => {
            added.current = r.assetId;
          }),
    asset ? 'تم حفظ السهم' : 'تمت إضافة السهم',
    () => (added.current !== null && onAdded ? onAdded(added.current) : onClose()),
    prepare,
  );

  return (
    <Modal open onClose={onClose} busy={busy} title={asset ? `تعديل ${asset.name}` : 'إضافة سهم'} footer={<Footer onClose={onClose} busy={busy} form="asset-form" label={asset ? 'حفظ' : 'إضافة'} />}>
      <form id="asset-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        {catalogue ? (
          <div className="flex flex-col gap-2">
            <TextField label={active ? 'ابحث في قائمة الرموز الموثقة (EGX)' : 'ابحث في قائمة الرموز المعتمدة من الإدارة'} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="الرمز أو اسم الشركة" />
            {search.isFetching && <p className="text-xs text-slate-500">جارٍ البحث…</p>}
            {search.data && debounced && (
              <ul className="max-h-48 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700" role="listbox" aria-label="نتائج البحث">
                {search.data.results.length === 0 && <li className="px-3 py-2 text-sm text-slate-500">لا توجد نتيجة. يمكنك إضافته يدوياً بالأسفل.</li>}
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
                      }}
                      className={cn('flex w-full items-center justify-between gap-2 px-3 py-2 text-start text-sm hover:bg-slate-50 dark:hover:bg-slate-800', form.securityId === String(s.id) && 'bg-brand-50 dark:bg-brand-500/10')}
                    >
                      <span className="min-w-0 truncate">{s.nameAr ?? s.nameEn}</span>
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
            لا توجد قائمة رموز موثقة لأن مزود الأسعار غير مفعّل. أدخل اسم الشركة ورمزها كما يظهران في تطبيق شركة السمسرة — يُستخدمان للتعريف فقط، ويُسعَّر السهم يدوياً.
          </p>
        )}
        {chosen ? (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-brand-200 bg-brand-50/60 px-3 py-2 text-sm dark:border-brand-500/30 dark:bg-brand-500/10">
            <span>
              سهم من القائمة الموثقة: <b dir="ltr">{chosen.symbol}</b> — {chosen.nameAr ?? chosen.nameEn}
            </span>
            <Button size="sm" variant="ghost" onClick={() => set('securityId', '')}>
              إلغاء الاختيار
            </Button>
          </div>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <TextField label="اسم الشركة" required={!form.securityId} maxLength={120} value={form.name} onChange={(e) => set('name', e.target.value)} error={errors.name} placeholder="مثال: البنك التجاري الدولي" />
          <TextField label="الرمز (اختياري)" dir="ltr" maxLength={20} disabled={Boolean(form.securityId)} value={form.symbol} onChange={(e) => set('symbol', e.target.value.toUpperCase())} error={errors.symbol} placeholder="COMI" />
        </div>
        <TextField
          label="القطاع (اختياري)"
          maxLength={60}
          list="asset-sectors"
          value={form.sector}
          onChange={(e) => set('sector', e.target.value)}
          error={errors.sector}
          placeholder="مثال: البنوك"
          hint="تصنيفك أنت، يُستخدم لحساب تركّز القطاعات فقط. لا يُملأ تلقائياً."
        />
        <datalist id="asset-sectors">
          {sectors.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
        {form.securityId && active && (!chosen || chosen.provider === detail.market.provider) && (
          <SelectField label="مصدر السعر" value={form.priceSource} onChange={(e) => set('priceSource', e.target.value as 'manual' | 'provider')} error={errors.priceSource} hint="السعر الآلي = سعر إغلاق آخر جلسة من المزود. اليدوي لا يُستبدل تلقائياً أبداً.">
            <option value="manual">يدوي (أُدخل السعر بنفسي)</option>
            <option value="provider">آلي من {detail.market.providerName}</option>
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
  const linked = detail.portfolio.fundingMode === 'linked';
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
    reason: '',
  });
  const t = form.type;
  const trade = t === 'buy' || t === 'sell';
  const needsAsset = trade || t === 'dividend';
  const capital = t === 'deposit' || t === 'withdrawal';
  const holding = detail.holdings.find((h) => String(h.asset.id) === form.assetId);
  const err = (k: string) => errors[k] ?? errors[`transaction.${k}`];

  const payload = (f: typeof form) => {
    const base = { type: f.type, tradeDate: f.tradeDate, tradeTime: f.tradeTime || null, notes: f.notes, requestId };
    if (f.type === 'buy' || f.type === 'sell') {
      return { ...base, assetId: Number(f.assetId) || undefined, quantity: f.quantity, unitPrice: f.unitPrice, fees: f.fees || '0', taxes: f.taxes || '0', ...(f.type === 'buy' ? { fundFromNewCapital: f.fundFromNewCapital } : {}) };
    }
    if (f.type === 'dividend') return { ...base, assetId: Number(f.assetId) || undefined, amount: f.amount, fees: f.fees || '0', taxes: f.taxes || '0' };
    if (f.type === 'deposit' || f.type === 'withdrawal') return { ...base, amount: f.amount, walletId: linked && f.useWallet && f.walletId ? Number(f.walletId) : null };
    return { ...base, amount: f.amount, assetId: f.assetId ? Number(f.assetId) : null };
  };

  // Live figures (the server recomputes them; these are for the preview only).
  const qtyOk = QUANTITY_PATTERN.test(form.quantity) && Number(form.quantity) > 0;
  const priceOk = PRICE_PATTERN.test(form.unitPrice) && Number(form.unitPrice) > 0;
  const m = (v: string) => (v && Money.isValid(v) ? v : '0');
  const gross = trade ? (qtyOk && priceOk ? tradeGross(form.quantity, form.unitPrice) : null) : Money.isValid(form.amount) && form.amount ? Money.of(form.amount).toString() : null;
  const net = gross ? transactionNet(t, gross, t === 'buy' || t === 'sell' || t === 'dividend' ? m(form.fees) : '0', t === 'buy' || t === 'sell' || t === 'dividend' ? m(form.taxes) : '0') : null;
  const wallet = wallets.data?.find((w) => String(w.id) === form.walletId);
  const walletMove = capital && linked && form.useWallet && wallet && net;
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
    c ? 'تم تصحيح العملية' : 'تم تسجيل العملية',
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
      title={c ? `تصحيح: ${INVESTMENT_TX_LABELS[c.type]}` : 'تسجيل عملية'}
      description={c ? 'تُعكس العملية الأصلية (وتبقى ظاهرة في السجل مع السبب) وتُسجل العملية المصححة بدلاً منها في خطوة واحدة.' : `${detail.portfolio.name} · نقدية المحفظة ${formatMoney(cash)}`}
      footer={<Footer onClose={onClose} busy={busy} form="investment-tx-form" label={walletMove && confirming ? (t === 'deposit' ? 'تأكيد الخصم من المحفظة' : 'تأكيد الإيداع في المحفظة') : c ? 'تصحيح' : 'تسجيل'} variant={walletMove && confirming ? 'success' : 'primary'} />}
    >
      <form id="investment-tx-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        {!c && (
          <SelectField label="نوع العملية" value={t} onChange={(e) => (set('type', e.target.value as InvestmentTxType), setConfirming(false))}>
            {TYPES.map((x) => (
              <option key={x} value={x}>
                {INVESTMENT_TX_LABELS[x]}
              </option>
            ))}
          </SelectField>
        )}
        {(needsAsset || t === 'fee' || t === 'tax') && (
          <SelectField label={needsAsset ? 'السهم' : 'السهم (اختياري)'} required={needsAsset} value={form.assetId} onChange={(e) => set('assetId', e.target.value)} error={err('assetId')}>
            <option value="">{needsAsset ? 'اختر السهم…' : 'رسوم عامة على المحفظة'}</option>
            {detail.assets.map((a) => {
              const h = detail.holdings.find((x) => x.asset.id === a.id);
              return (
                <option key={a.id} value={a.id}>
                  {a.name}
                  {a.symbol ? ` (${a.symbol})` : ''}
                  {h?.open ? ` — ${formatQty(h.quantity)} سهم` : ''}
                </option>
              );
            })}
          </SelectField>
        )}
        {needsAsset && detail.assets.length === 0 && <p className="text-xs text-amber-700 dark:text-amber-300">أضف السهم أولاً من «إضافة سهم».</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label="التاريخ" type="date" required max={today()} value={form.tradeDate} onChange={(e) => set('tradeDate', e.target.value)} error={err('tradeDate')} />
          <TextField label="الوقت (اختياري)" type="time" value={form.tradeTime} onChange={(e) => set('tradeTime', e.target.value)} error={err('tradeTime')} />
        </div>
        {trade ? (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <TextField
                label="عدد الأسهم"
                required
                inputMode="decimal"
                dir="ltr"
                value={form.quantity}
                onChange={(e) => set('quantity', e.target.value)}
                error={err('quantity') || (oversell ? `المتاح ${formatQty(holding!.quantity)} سهم فقط` : undefined)}
                hint={t === 'sell' && holding ? `المتاح: ${formatQty(holding.quantity)} سهم` : undefined}
              />
              <TextField label="سعر السهم (ج.م)" required inputMode="decimal" dir="ltr" value={form.unitPrice} onChange={(e) => set('unitPrice', e.target.value)} error={err('unitPrice')} hint="حتى 4 منازل عشرية" />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <MoneyField label="العمولة والرسوم" value={form.fees} onChange={(e) => set('fees', e.target.value)} error={err('fees')} />
              <MoneyField label="الضرائب" value={form.taxes} onChange={(e) => set('taxes', e.target.value)} error={err('taxes')} />
            </div>
          </>
        ) : (
          <div className={cn('grid gap-3', t === 'dividend' && 'sm:grid-cols-3')}>
            <MoneyField label={t === 'dividend' ? 'إجمالي التوزيع' : 'المبلغ'} required value={form.amount} onChange={(e) => set('amount', e.target.value)} error={err('amount')} />
            {t === 'dividend' && (
              <>
                <MoneyField label="رسوم" value={form.fees} onChange={(e) => set('fees', e.target.value)} error={err('fees')} />
                <MoneyField label="ضرائب" value={form.taxes} onChange={(e) => set('taxes', e.target.value)} error={err('taxes')} />
              </>
            )}
          </div>
        )}

        {t === 'buy' && c && <p className="text-xs leading-5 text-slate-500">إن كان هذا الشراء ممولاً بإيداع رأس مال مستقل فلن يتغير الإيداع تلقائياً؛ صحّحه من «الإعدادات ← رأس المال» إن لزم.</p>}
        {t === 'buy' && !c && (
          <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
            <input type="checkbox" className="mt-1 size-4 accent-brand-600" checked={form.fundFromNewCapital} onChange={(e) => set('fundFromNewCapital', e.target.checked)} />
            <span>
              تمويل الشراء برأس مال جديد
              <span className="block text-xs text-slate-500">يُسجَّل إيداع رأس مال بنفس التكلفة وبنفس التاريخ (داخل المحفظة فقط، دون خصم من محافظك).</span>
            </span>
          </label>
        )}

        {capital &&
          (linked ? (
            <div className="flex flex-col gap-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
              <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
                <input type="checkbox" className="mt-1 size-4 accent-brand-600" checked={form.useWallet} onChange={(e) => (set('useWallet', e.target.checked), setConfirming(false))} />
                <span>{t === 'deposit' ? 'اخصم المبلغ من محفظة' : 'أضف المبلغ إلى محفظة'}</span>
              </label>
              {form.useWallet && (
                <SelectField label="المحفظة" required value={form.walletId} onChange={(e) => (set('walletId', e.target.value), setConfirming(false))} error={err('walletId')}>
                  <option value="">اختر المحفظة…</option>
                  {selectableOptions(wallets.data, c?.walletId ?? undefined)
                    .filter((w) => w.type !== 'card')
                    .map((o) => (
                      <option key={o.id} value={o.id}>
                        {optionLabel(o)} — {formatMoney(o.balance.balance)}
                      </option>
                    ))}
                </SelectField>
              )}
              {!form.useWallet && <p className="text-xs text-slate-500">بدون محفظة: يُسجَّل داخل المحفظة الاستثمارية فقط.</p>}
            </div>
          ) : (
            <p className="text-xs leading-5 text-slate-500">هذه المحفظة مستقلة: {t === 'deposit' ? 'لن يُخصم المبلغ من أي محفظة.' : 'لن يُضاف المبلغ إلى أي محفظة.'}</p>
          ))}

        {gross && net && (
          <Summary
            rows={[
              ...(trade ? ([['القيمة (العدد × السعر)', formatMoney(gross)]] as [string, ReactNode][]) : []),
              ...(Money.of(m(form.fees)).isPositive() && (trade || t === 'dividend') ? ([['الرسوم', formatMoney(form.fees)]] as [string, ReactNode][]) : []),
              ...(Money.of(m(form.taxes)).isPositive() && (trade || t === 'dividend') ? ([['الضرائب', formatMoney(form.taxes)]] as [string, ReactNode][]) : []),
              [t === 'buy' ? 'إجمالي التكلفة' : t === 'sell' || t === 'dividend' ? 'الصافي المستلم' : 'المبلغ', formatMoney(net)],
            ]}
          />
        )}
        {short && (
          <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden /> نقدية المحفظة {formatMoney(cash)} أقل من التكلفة. أضف رأس مال أولاً أو فعّل «تمويل الشراء برأس مال جديد».
          </p>
        )}
        {walletMove && (
          <div className={cn('rounded-xl px-3 py-2 text-sm leading-6', confirming ? 'bg-emerald-50 text-emerald-900 ring-1 ring-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-200 dark:ring-emerald-500/30' : 'bg-amber-50 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200')}>
            {c?.walletId === wallet!.id && <span className="block text-xs">يُعاد أولاً أثر العملية الأصلية ({formatMoney(c.netAmount)}) على «{wallet!.name}».</span>}
            {t === 'deposit' ? 'سيُخصم' : 'سيُضاف'} {formatMoney(net!)} {t === 'deposit' ? 'من' : 'إلى'} «{wallet!.name}»: الرصيد {formatMoney(wallet!.balance.balance)} ←{' '}
            {formatMoney(t === 'deposit' ? walletBase!.minus(net!) : walletBase!.plus(net!))}
            {confirming && <span className="block text-xs">راجع ثم اضغط التأكيد. تُسجَّل كحركة استثمار — ليست دخلاً ولا مصروفاً.</span>}
          </div>
        )}
        <TextAreaField label="ملاحظات" rows={2} maxLength={500} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={err('notes')} />
        {c && capital && net && !Money.of(net).eq(c.netAmount) && (
          <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-600 dark:bg-slate-800/60 dark:text-slate-300">
            تتغير نقدية المحفظة بالفرق: {(t === 'deposit') === Money.of(net).gt(c.netAmount) ? '+' : '−'}
            {formatMoney(Money.of(net).minus(c.netAmount).abs().toString())}. تبقى العملية الأصلية في السجل معكوسة مع السبب.
          </p>
        )}
        {c && <TextField label="سبب التصحيح" required maxLength={300} value={form.reason} onChange={(e) => set('reason', e.target.value)} error={errors.reason} placeholder="مثال: السعر الصحيح في إشعار التنفيذ 45" />}
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- reversal

export function ReverseModal({ tx, onClose }: { tx: InvestmentTransaction; onClose: () => void }) {
  const { reverse } = useInvestmentMutations();
  const { form, set, errors, submit } = useEntityForm({ reason: '' });
  const onSubmit = submit(investmentReverseSchema, (data) => reverse.mutateAsync({ id: tx.id, reason: data.reason }), 'تم عكس العملية', onClose);
  return (
    <Modal
      open
      onClose={onClose}
      busy={reverse.isPending}
      size="sm"
      title={`عكس: ${INVESTMENT_TX_LABELS[tx.type]}`}
      description={`${formatShortDate(tx.tradeDate)} · ${formatMoney(tx.netAmount)}. تبقى العملية في السجل مع السبب ولا تُحتسب.${tx.walletId ? ` ويُعاد أثرها على «${tx.walletName}».` : ''}`}
      footer={<Footer onClose={onClose} busy={reverse.isPending} form="reverse-form" label="عكس العملية" variant="danger" />}
    >
      <form id="reverse-form" noValidate onSubmit={onSubmit}>
        <TextField label="السبب" required maxLength={300} value={form.reason} onChange={(e) => set('reason', e.target.value)} error={errors.reason} placeholder="مثال: سُجلت مرتين" />
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- note only

/** Edit a transaction's note in place: no amount, date or balance changes (the old note stays in the change history). */
export function NotesModal({ tx, onClose }: { tx: InvestmentTransaction; onClose: () => void }) {
  const { updateNotes } = useInvestmentMutations();
  const { form, set, errors, submit } = useEntityForm({ notes: tx.notes ?? '' });
  const onSubmit = submit(investmentTransactionNotesSchema, (data) => updateNotes.mutateAsync({ id: tx.id, notes: data.notes ?? '' }), 'تم حفظ الملاحظة', onClose);
  return (
    <Modal
      open
      onClose={onClose}
      busy={updateNotes.isPending}
      size="sm"
      title={`ملاحظة: ${INVESTMENT_TX_LABELS[tx.type]}`}
      description={`${formatShortDate(tx.tradeDate)} · ${formatMoney(tx.netAmount)}. تتغير الملاحظة فقط؛ لتعديل المبلغ أو التاريخ أو الكمية استخدم «تعديل».`}
      footer={<Footer onClose={onClose} busy={updateNotes.isPending} form="notes-form" label="حفظ" />}
    >
      <form id="notes-form" noValidate onSubmit={onSubmit}>
        <TextAreaField label="ملاحظات" rows={3} maxLength={500} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- prices and valuations

export function PriceModal({ detail, assetId, record, onClose }: { detail: InvestmentPortfolioDetail; assetId?: number; /** Edit this recorded price (its stock stays). */ record?: InvestmentPriceRecord; onClose: () => void }) {
  const { setPrice, updatePrice } = useInvestmentMutations();
  const { form, set, errors, submit } = useEntityForm({
    assetId: record ? String(record.assetId) : assetId ? String(assetId) : String(detail.holdings.find((h) => h.open)?.asset.id ?? ''),
    price: record ? record.price.replace(/\.?0+$/, '') : '',
    priceDate: record?.priceDate ?? today(),
    note: record?.note ?? '',
  });
  const holding = detail.holdings.find((h) => String(h.asset.id) === form.assetId);
  const busy = setPrice.isPending || updatePrice.isPending;
  const onSubmit = submit(
    investmentPriceSchema,
    (data) => (record ? updatePrice.mutateAsync({ id: record.id, body: data }) : setPrice.mutateAsync({ assetId: Number(form.assetId), body: data })),
    record ? 'تم تعديل السعر' : 'تم تحديث السعر',
    onClose,
    (f) => ({ price: f.price, priceDate: f.priceDate, note: f.note }),
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      title={record ? 'تعديل سعر مسجل' : 'تحديث السعر يدوياً'}
      description={
        record
          ? 'يتغير هذا السجل فقط (القيمة أو التاريخ أو الملاحظة) ويُحفظ القديم في سجل التعديلات. لا تتغير أي عملية أو كمية أو تكلفة أو رصيد.'
          : 'السعر اليدوي يُقيّم السهم ولا يغيّر أي عملية أو كمية أو تكلفة أو رصيد محفظة. إدخال سعر لنفس التاريخ يعدّله ويُحفظ القديم في السجل.'
      }
      footer={<Footer onClose={onClose} busy={busy} form="price-form" label="حفظ السعر" />}
    >
      <form id="price-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <SelectField label="السهم" required disabled={Boolean(record)} value={form.assetId} onChange={(e) => set('assetId', e.target.value)}>
          {detail.assets.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
              {a.symbol ? ` (${a.symbol})` : ''}
            </option>
          ))}
        </SelectField>
        {holding?.price && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-slate-500">السعر الحالي:</span> <PriceText value={holding.price.price} className="font-semibold" /> <PriceSource price={holding.price} compact />
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label="السعر (ج.م)" required inputMode="decimal" dir="ltr" value={form.price} onChange={(e) => set('price', e.target.value)} error={errors.price} hint="حتى 4 منازل عشرية" />
          <TextField label="تاريخ السعر" type="date" required max={today()} value={form.priceDate} onChange={(e) => set('priceDate', e.target.value)} error={errors.priceDate} />
        </div>
        <TextField label="ملاحظة (اختياري)" maxLength={300} value={form.note} onChange={(e) => set('note', e.target.value)} error={errors.note} placeholder="مثال: سعر الإغلاق من تطبيق السمسرة" />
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
    record ? 'تم تعديل التقييم' : 'تم تسجيل التقييم',
    onClose,
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      title={record ? 'تعديل تقييم المحفظة' : 'تسجيل قيمة المحفظة'}
      description="القيمة الكلية للمحفظة في هذا التاريخ (الأسهم + النقدية) كما في كشف حسابك. لا تُنشأ أي عملية شراء أو بيع، ولا تُفترض أسعار للأسهم."
      footer={<Footer onClose={onClose} busy={busy} form="valuation-form" label="حفظ التقييم" />}
    >
      <form id="valuation-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <MoneyField label="قيمة المحفظة" required value={form.value} onChange={(e) => set('value', e.target.value)} error={errors.value} />
          <TextField label="التاريخ" type="date" required max={today()} value={form.valuationDate} onChange={(e) => set('valuationDate', e.target.value)} error={errors.valuationDate} />
        </div>
        <TextField label="ملاحظة (اختياري)" maxLength={300} value={form.note} onChange={(e) => set('note', e.target.value)} error={errors.note} placeholder="مثال: كشف حساب شهر يونيو" />
        <p className="text-xs text-slate-500">صافي رأس المال المستثمر حتى الآن: {formatMoney(detail.figures.netInvested)}</p>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- modes

export function FundingModeModal({ detail, onClose }: { detail: InvestmentPortfolioDetail; onClose: () => void }) {
  const { setFundingMode } = useInvestmentMutations();
  const next: InvestmentFundingMode = detail.portfolio.fundingMode === 'standalone' ? 'linked' : 'standalone';
  const busy = setFundingMode.isPending;
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      size="sm"
      title={next === 'linked' ? 'ربط المحفظة بمحافظك؟' : 'جعل المحفظة مستقلة؟'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            إلغاء
          </Button>
          <Button loading={busy} onClick={() => setFundingMode.mutateAsync({ id: detail.portfolio.id, fundingMode: next }).then(onClose, () => undefined)}>
            {next === 'linked' ? 'نعم، اربطها' : 'نعم، اجعلها مستقلة'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm leading-6 text-slate-600 dark:text-slate-300">
        <FundingExplainer mode={next} />
        <p>
          {next === 'linked'
            ? 'لن يتغير أي شيء الآن ولن يُخصم أي مبلغ. الربط يسمح لك لاحقاً — عند كل إضافة أو سحب لرأس المال — باختيار محفظة بشكل صريح.'
            : 'العمليات السابقة المرتبطة بمحافظ تبقى كما هي في السجل (ويمكنك عكسها). العمليات الجديدة لن تمس أي محفظة.'}
        </p>
      </div>
    </Modal>
  );
}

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
      title={next === 'manual' ? 'التحويل إلى التقييم اليدوي؟' : 'التحويل إلى القيمة من الأسهم؟'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            إلغاء
          </Button>
          <Button loading={busy} onClick={() => setValuationMode.mutateAsync({ id: detail.portfolio.id, valuationMode: next }).then(onClose, () => undefined)}>
            تأكيد
          </Button>
        </>
      }
    >
      <p className="text-sm leading-6 text-slate-600 dark:text-slate-300">
        {next === 'manual'
          ? 'ستُحسب قيمة المحفظة من آخر تقييم تسجله بنفسك (مع ما أُضيف أو سُحب من رأس مال بعده). لا تُجمع مع قيمة الأسهم أبداً. العمليات والأسعار المسجلة تبقى كما هي.'
          : 'ستُحسب القيمة من النقدية + الأسهم × آخر سعر. التقييمات اليدوية تبقى محفوظة لكنها لا تُستخدم في هذا الوضع.'}
      </p>
    </Modal>
  );
}
