/**
 * «اختار اللي يدخل في الزكاة»: a checkbox for everything the account holds — the gold, the certificates, each
 * wallet, the stocks and funds, the silver, the money lent, the assets by category — and for each debt that can be
 * deducted, each with today's value. Ticking saves the choice in the zakat settings and recalculates; nothing else
 * changes.
 */
import { NO_ZAKAT_EXTRA, ZAKAT_EXTRA_LABELS, type ZakatExtraSelection, type ZakatOtherItem, type ZakatResult, type ZakatSettings, t } from '@pfm/shared';
import { Card, CardHeader, MoneyText } from '../../components/ui/Card';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { useZakatMutations } from './hooks';

type Part = ZakatExtraSelection['parts'][number];

function Row({ checked, onChange, label, amount, hint, nested, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; amount?: string; hint?: string; nested?: boolean; disabled?: boolean }) {
  return (
    <label className={cn('flex cursor-pointer items-start gap-2.5 rounded-lg px-2 py-1.5 text-sm hover:bg-slate-50 dark:hover:bg-slate-800/50', nested && 'ms-6', disabled && 'cursor-wait opacity-60')}>
      <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-brand-600" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="min-w-0 flex-1">
        <span className="text-slate-800 dark:text-slate-100">{label}</span>
        {hint && <span className="block text-xs leading-5 text-slate-500">{hint}</span>}
      </span>
      {amount !== undefined && (
        <span className="shrink-0 text-slate-600 dark:text-slate-300">
          <MoneyText value={amount} />
        </span>
      )}
    </label>
  );
}

export function ZakatChoices({ settings, result }: { settings: ZakatSettings; result: ZakatResult | undefined }) {
  const { saveSettings } = useZakatMutations();
  const toast = useToast();
  const extra = settings.extra ?? NO_ZAKAT_EXTRA;
  const busy = saveSettings.isPending;
  const others = result?.others;
  const items = others?.items ?? [];
  const wallets = items.filter((i) => i.part === 'wallets');
  const assets = items.filter((i) => i.kind === 'asset' && i.part !== 'wallets');
  const deductions = items.filter((i) => i.kind === 'deduction');

  const save = (patch: Partial<ZakatSettings>) =>
    saveSettings.mutate(patch, { onError: (e) => toast.error(e instanceof ApiError ? e.message : t('تعذر حفظ الاختيار')) });
  const saveExtra = (next: ZakatExtraSelection) => save({ extra: next });
  const setPart = (part: Part, on: boolean) => saveExtra({ ...extra, parts: on ? [...extra.parts, part] : extra.parts.filter((p) => p !== part) });
  const walletId = (i: ZakatOtherItem) => Number(i.key.split(':')[1]);
  const setWallet = (id: number, on: boolean) => {
    if (on && !extra.parts.includes('wallets')) {
      // Ticking one wallet alone: that wallet only.
      saveExtra({ ...extra, parts: [...extra.parts, 'wallets'], excludedWallets: wallets.map(walletId).filter((w) => w !== id) });
      return;
    }
    saveExtra({ ...extra, excludedWallets: on ? extra.excludedWallets.filter((w) => w !== id) : [...extra.excludedWallets, id] });
  };
  const setCategory = (category: string, on: boolean) =>
    saveExtra({ ...extra, assetCategories: on ? [...extra.assetCategories, category as ZakatExtraSelection['assetCategories'][number]] : extra.assetCategories.filter((c) => c !== category) });
  const toggle = (i: ZakatOtherItem, on: boolean) => (i.part === 'assets' ? setCategory(i.key.split(':')[1]!, on) : setPart(i.part as Part, on));

  return (
    <Card>
      <CardHeader title={t('اختار اللي يدخل في الزكاة')} subtitle={t('علّم على اللي عايزه يتحسب، والحساب بيتحدّث على طول. الاختيار بيتحفظ في إعداداتك، ومفيش أي حاجة تانية بتتغير.')} />
      <div className="grid gap-4 p-4 sm:p-5 lg:grid-cols-2">
        <section aria-label={t('أموالك')} className="flex flex-col">
          <h3 className="mb-1 px-2 text-xs font-bold text-slate-500">{t('أموالك')}</h3>
          <Row checked={settings.includeGold} disabled={busy} onChange={(v) => save({ includeGold: v })} label={t('الذهب الاستثماري')} amount={result?.gold.totals.valuedTotal} />
          <Row checked={settings.includeCertificates} disabled={busy} onChange={(v) => save({ includeCertificates: v })} label={t('الشهادات البنكية')} amount={result?.certificates.totals.principalHeld} />
          {others?.available === false ? (
            <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
              {t('المحافظ والأسهم وباقي أموالك معروفة بقيمتها النهارده بس، فبتظهر هنا وتتحسب لما يكون تاريخ الحساب النهارده.')}
            </p>
          ) : (
            <>
              {wallets.length > 0 && (
                <>
                  <Row
                    checked={extra.parts.includes('wallets') && wallets.some((w) => w.included)}
                    disabled={busy}
                    onChange={(v) => saveExtra({ ...extra, parts: v ? [...extra.parts.filter((p) => p !== 'wallets'), 'wallets'] : extra.parts.filter((p) => p !== 'wallets'), excludedWallets: v ? [] : extra.excludedWallets })}
                    label={ZAKAT_EXTRA_LABELS.wallets}
                    hint={t('كل المحافظ، أو علّم على اللي عايزه بس')}
                  />
                  {wallets.map((w) => (
                    <Row key={w.key} nested checked={w.included} disabled={busy} onChange={(v) => setWallet(walletId(w), v)} label={w.label} amount={w.amount} />
                  ))}
                </>
              )}
              {assets.map((i) => (
                <Row
                  key={i.key}
                  checked={i.included}
                  disabled={busy}
                  onChange={(v) => toggle(i, v)}
                  label={i.part === 'assets' ? t('{0} (أصول)', [i.label]) : i.label}
                  hint={i.part === 'assets' ? t('الأصول اللي بتستخدمها (بيتك، عربيتك) غالبًا مالهاش زكاة؛ علّم على اللي للتجارة أو الاستثمار.') : undefined}
                  amount={i.amount}
                />
              ))}
              {others && items.length === 0 && <p className="px-2 py-1 text-xs text-slate-500">{t('مفيش محافظ أو أموال تانية برصيد النهارده.')}</p>}
            </>
          )}
        </section>
        {others?.available !== false && (
          <section aria-label={t('ديون تتخصم')} className="flex flex-col">
            <h3 className="mb-1 px-2 text-xs font-bold text-slate-500">{t('ديون تتخصم من الأموال المختارة')}</h3>
            {deductions.length === 0 ? (
              <p className="px-2 py-1 text-xs text-slate-500">{t('مفيش ديون عليك مسجلة.')}</p>
            ) : (
              deductions.map((i) => <Row key={i.key} checked={i.included} disabled={busy} onChange={(v) => toggle(i, v)} label={i.label} amount={i.amount} />)
            )}
            <p className="mt-2 px-2 text-xs leading-5 text-slate-500">{t('خصم الديون رأي فقهي؛ اختاره لو ده اللي بتتبعه. بيتخصم من الأموال المختارة هنا بس، مش من الذهب والشهادات.')}</p>
          </section>
        )}
      </div>
    </Card>
  );
}
