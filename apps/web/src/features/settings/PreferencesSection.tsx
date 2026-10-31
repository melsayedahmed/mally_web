/**
 * Settings → اللغة والعملات: the interface language, the account's currency
 * and the exchange rates between its currencies (ExchangeRatesSection, at
 * #exchange-rates — where links about a missing rate land).
 *
 * Language: Arabic or English, kept with the account (and on this device);
 * the whole interface switches at once (the page reloads in the new language).
 *
 * Currency: the account's main currency — new wallets default to it, and the
 * features kept in one currency (gold, certificates, loans, budgets…) are in
 * it; a wallet or card can also be kept in a supported currency (its own
 * form). It can be chosen only while the account has no amounts (the server
 * decides and says why otherwise), from every ISO 4217 currency; circulating
 * currencies with two decimals can be chosen, the others are listed with the
 * reason. Changing it never converts or rewrites an amount.
 */
import { type AppLanguage, type CurrencyInfo, type Settings, currencies, currencyInfo, searchCurrencies, t } from '@pfm/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Check, Coins, Languages, Lock, Search } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router';
import { Badge, Card, CardHeader } from '../../components/ui/Card';
import { ErrorState, Spinner } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError, api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { applyCurrency, applyLanguage, pageLanguage } from '../../lib/locale';
import { ExchangeRatesSection } from '../currency/ExchangeRatesSection';
import { useExchangeRates } from '../currency/hooks';

const LANGUAGES: { code: AppLanguage; name: string }[] = [
  { code: 'ar', name: 'العربية' },
  { code: 'en', name: 'English' },
];

const settingsKey = ['settings'] as const;

function currencyLabel(c: CurrencyInfo, lang: AppLanguage) {
  return `${c.names[lang]} (${c.code})`;
}

export function PreferencesSection() {
  const toast = useToast();
  const lang = pageLanguage();
  const q = useQuery({ queryKey: settingsKey, queryFn: () => api.get<Settings>('/settings') });
  const [search, setSearch] = useState('');
  const { hash } = useLocation();
  const rates = useExchangeRates();
  // A link to #exchange-rates: once everything above has its height, bring the rates into view.
  const ready = !q.isPending && !rates.isPending;
  useEffect(() => {
    if (ready && hash === '#exchange-rates') document.getElementById('exchange-rates')?.scrollIntoView({ block: 'start' });
  }, [ready, hash]);

  const saveLanguage = useMutation({
    mutationFn: (language: AppLanguage) => api.patch<Settings>('/settings', { language }),
    onSuccess: (s) => applyLanguage(s.language),
    onError: (e) => toast.error(e instanceof ApiError ? e.message : t('تعذر الحفظ، حاول مرة أخرى')),
  });
  const saveCurrency = useMutation({
    mutationFn: (currencyCode: string) => api.patch<Settings>('/settings', { currencyCode }),
    onSuccess: (s) => applyCurrency(s.currencyCode),
    onError: (e) => toast.error(e instanceof ApiError ? e.message : t('تعذر الحفظ، حاول مرة أخرى')),
  });

  const list = useMemo(() => searchCurrencies(search, currencies()).slice(0, 60), [search]);
  const current = q.data ? currencyInfo(q.data.currencyCode) : undefined;
  const lock = q.data?.currencyLock ?? null;

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <Card>
        <CardHeader title={t('لغة الواجهة')} subtitle={t('تُحفظ مع حسابك وعلى هذا الجهاز، وتتغير الواجهة كلها مرة واحدة.')} icon={<Languages className="size-4" />} />
        <div role="radiogroup" aria-label={t('لغة الواجهة')} className="grid gap-2 p-5 sm:grid-cols-2">
          {LANGUAGES.map((l) => {
            const active = l.code === lang;
            return (
              <button
                key={l.code}
                type="button"
                role="radio"
                aria-checked={active}
                lang={l.code}
                dir={l.code === 'ar' ? 'rtl' : 'ltr'}
                disabled={saveLanguage.isPending}
                onClick={() => !active && saveLanguage.mutate(l.code)}
                className={cn(
                  'flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-start text-sm font-semibold transition',
                  active
                    ? 'border-brand-500 bg-brand-50 text-brand-800 dark:border-brand-400 dark:bg-brand-500/10 dark:text-brand-200'
                    : 'border-slate-200 hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800/60',
                )}
              >
                {l.name}
                {active && <Check className="size-4" aria-hidden />}
              </button>
            );
          })}
        </div>
      </Card>

      <Card>
        <CardHeader
          title={t('عملة الحساب')}
          subtitle={t('العملة الأساسية لحسابك: المحافظ الجديدة والذهب والشهادات والسلف والميزانيات بها. يمكن أن تكون لكل محفظة أو بطاقة عملتها (مثل الدولار) من نموذج المحفظة. لا تُحوَّل المبالغ أبداً.')}
          icon={<Coins className="size-4" />}
        />
        <div className="flex flex-col gap-4 p-5">
          {q.isPending ? (
            <Spinner />
          ) : q.isError ? (
            <ErrorState message={t('تعذر تحميل الإعدادات')} onRetry={() => q.refetch()} />
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-3 rounded-xl bg-slate-50 px-4 py-3 dark:bg-slate-800/50">
                <span className="text-2xl font-bold tabular-nums" aria-hidden>
                  {current?.symbols[lang] ?? q.data.currencyCode}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{current ? currencyLabel(current, lang) : q.data.currencyCode}</span>
                  <span className="block text-xs text-slate-500">{t('العملة الحالية للحساب')}</span>
                </span>
                {lock && (
                  <Badge tone="neutral" dot={false}>
                    <Lock className="size-3" aria-hidden /> {t('مقفلة')}
                  </Badge>
                )}
              </div>
              {lock ? (
                <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                  {lock === 'stocks'
                    ? t('لا يمكن تغيير عملة الحساب ولديه محافظ في البورصة المصرية (بالجنيه المصري).')
                    : t('لا يمكن تغيير عملة حساب فيه مبالغ مسجلة: كل مبلغ محفوظ بعملة الحساب الحالية، وتغييرها سيغيّر معنى كل المبالغ دون تحويل. العملة تُختار لحساب جديد قبل تسجيل أي مبلغ.')}
                </p>
              ) : (
                <>
                  <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                    {t('اختر عملة الحساب قبل تسجيل أي مبلغ. بعد تسجيل المبالغ تُقفل العملة حتى لا يتغير معنى أي رقم.')}
                  </p>
                  <label className="relative block">
                    <span className="sr-only">{t('ابحث عن عملة')}</span>
                    <Search className="pointer-events-none absolute inset-y-0 start-3 my-auto size-4 text-slate-400" aria-hidden />
                    <input
                      type="search"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder={t('ابحث بالاسم أو الرمز (EGP، USD، دولار…)')}
                      className="w-full rounded-xl border border-slate-200 bg-white py-2.5 pe-3 ps-9 text-sm dark:border-slate-700 dark:bg-slate-900"
                    />
                  </label>
                  <ul role="listbox" aria-label={t('العملات')} className="max-h-80 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-700">
                    {list.length === 0 && <li className="px-4 py-3 text-sm text-slate-500">{t('لا توجد نتائج')}</li>}
                    {list.map((c) => {
                      const selected = c.code === q.data.currencyCode;
                      const reason = c.ledgerBlock === 'digits' ? t('{0} خانات عشرية — الحساب يحفظ خانتين', [c.digits]) : c.ledgerBlock ? t('ليست عملة متداولة') : null;
                      return (
                        <li key={c.code} role="option" aria-selected={selected}>
                          <button
                            type="button"
                            disabled={!c.ledger || selected || saveCurrency.isPending}
                            onClick={() => saveCurrency.mutate(c.code)}
                            className="flex w-full items-center gap-3 px-4 py-2.5 text-start text-sm transition enabled:hover:bg-slate-50 disabled:cursor-default dark:enabled:hover:bg-slate-800/60"
                          >
                            <span className="w-12 shrink-0 font-mono text-xs font-bold text-slate-500" dir="ltr">
                              {c.code}
                            </span>
                            <span className={cn('min-w-0 flex-1', !c.ledger && 'text-slate-400')}>
                              <span className="block truncate font-semibold">{c.names[lang]}</span>
                              {reason && <span className="block text-xs text-slate-400">{reason}</span>}
                            </span>
                            <span className="shrink-0 text-slate-500">{c.symbols[lang]}</span>
                            {selected && <Check className="size-4 text-brand-600" aria-hidden />}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </>
          )}
        </div>
      </Card>

      <ExchangeRatesSection />
    </div>
  );
}
