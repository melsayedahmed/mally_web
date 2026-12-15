import { Money, ZAKAT_PRICE_SIDE_LABELS, ZAKAT_REFERENCES, type ZakatCondition, type ZakatResult, type ZakatStatus } from '@pfm/shared';
import { formatPrice } from '../investments/ui';
import { AlertTriangle, CheckCircle2, CircleHelp, ExternalLink, XCircle } from 'lucide-react';
import { Badge, type BadgeTone, Card, CardHeader, ExactAmountText, MoneyText } from '../../components/ui/Card';
import { StatTile } from '../transactions/charts';
import { cn } from '../../lib/cn';
import { CardList, Pairs } from '../../components/ui/DataTable';
import { DESKTOP_QUERY, useMediaQuery } from '../../lib/media';
import { formatDate, formatDecimal, formatShortDate } from '../../lib/format';
import { t } from '@pfm/shared';

export const STATUS_TONE: Record<ZakatStatus, BadgeTone> = { estimate: 'info', conditions_met: 'success', needs_review: 'warning', not_due: 'neutral' };

const none = <span className="text-xs text-slate-400">—</span>;
const grams = (g: string) => <span className="num whitespace-nowrap">{t('{0} جم', [formatDecimal(g)])}</span>;

const CONDITION_ICON = {
  met: <CheckCircle2 className="size-4 shrink-0 text-emerald-600" aria-hidden />,
  not_met: <XCircle className="size-4 shrink-0 text-rose-600" aria-hidden />,
  unverified: <CircleHelp className="size-4 shrink-0 text-amber-600" aria-hidden />,
};
const CONDITION_STATE = { met: t('متحقق'), not_met: t('غير متحقق'), unverified: t('غير متحقق منه') };
const BASIS = { calculation: t('من الحساب'), user_confirmation: t('تأكيدك'), settings: t('الإعدادات') };
const PRICE_METHOD = { recorded: t('سعر مسجل'), derived_from_24: t('مشتق من عيار 24'), manual: t('سعر يدوي') };
const DUE = { yes: t('داخل الحساب'), no: t('غير مستحق بالحساب'), unknown: t('غير معروف') };

function Conditions({ conditions }: { conditions: ZakatCondition[] }) {
  return (
    <ul className="divide-y divide-slate-100 dark:divide-slate-800">
      {conditions.map((c) => (
        <li key={c.key} className="flex items-start gap-2.5 px-4 py-3 sm:px-5">
          <span className="mt-0.5">{CONDITION_ICON[c.state]}</span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-slate-800 dark:text-slate-100">{c.label}</span>
              <Badge tone={c.state === 'met' ? 'success' : c.state === 'not_met' ? 'danger' : 'warning'} dot={false}>
                {CONDITION_STATE[c.state]}
              </Badge>
              <span className="text-[11px] text-slate-400">{BASIS[c.basis]}</span>
            </div>
            <p className="mt-0.5 text-xs leading-5 text-slate-600 dark:text-slate-400">{c.detail}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

const th = 'px-3 py-2 text-start text-[11px] font-semibold text-slate-500 whitespace-nowrap';
const td = 'px-3 py-2 align-top text-[13px]';

/** A calculation (live or saved): status, figures, conditions and the full breakdown. */
export function ZakatResultView({ result: r, saved = false }: { result: ZakatResult; saved?: boolean }) {
  const s = r.settings;
  // Phones and tablets: the gold and certificate lines as cards (same figures) instead of wide tables.
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const refs = ZAKAT_REFERENCES.filter((x) => r.references.includes(x.id));
  const c = r.certificates;
  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-3 p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={STATUS_TONE[r.status]}>{r.statusLabel}</Badge>
          {r.scenario.illustrative && s.includeCertificates && <Badge tone="info" dot={false}>{t('تقدير حسابي توضيحي للشهادات')}</Badge>}
          <span className="text-xs text-slate-500">
            {saved ? t('حساب محفوظ') : t('حساب مباشر (غير محفوظ)')} · <span className="num">{formatDate(r.date)}</span> · {r.hijriDate}
          </span>
        </div>
        <p className="text-sm leading-6 text-slate-700 dark:text-slate-300">{r.statusReason}</p>
      </Card>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label={t('الزكاة التقديرية حسب الإعدادات')} hint={r.status === 'not_due' ? t('غير مستحق حسب الإعدادات المختارة') : t('تقدير حسابي — ليس فتوى')}>
          <MoneyText value={r.estimatedZakat} />
        </StatTile>
        <StatTile label={t('الناتج الحسابي (الوعاء × النسبة)')} hint={t('بغض النظر عن النصاب والحول')}>
          <MoneyText value={r.calculatedAmount} />
        </StatTile>
        <StatTile label={t('الوعاء المقارن بالنصاب')} hint={s.nisabMode === 'combined' ? (r.others?.included ? t('الذهب + الشهادات + الأموال المختارة معاً') : t('الذهب + الشهادات معاً')) : t('كل نوع منفرداً')}>
          <MoneyText value={r.combinedBase} />
        </StatTile>
        <StatTile
          label={t('النصاب ({0} جم عيار {1})', [formatDecimal(r.nisab.grams), r.nisab.karat])}
          hint={r.nisab.price ? t('{0} {1} · {2} ج.م/جم', [PRICE_METHOD[r.nisab.price.method], formatShortDate(r.nisab.price.date), formatPrice(r.nisab.price.pricePerGram)]) : t('لا يوجد سعر — النصاب غير معروف')}
        >
          {r.nisab.value ? <MoneyText value={r.nisab.value} /> : <span className="text-sm text-amber-600">{t('غير معروف')}</span>}
        </StatTile>
      </div>

      {r.warnings.length > 0 && (
        <Card className="border-amber-200 bg-amber-50/60 p-4 dark:border-amber-500/30 dark:bg-amber-500/5">
          <p className="mb-2 flex items-center gap-1.5 text-sm font-bold text-amber-800 dark:text-amber-300">
            <AlertTriangle className="size-4" aria-hidden />
            {t('تنبيهات وبيانات ناقصة')}
          </p>
          <ul className="flex list-disc flex-col gap-1 ps-5 text-xs leading-5 text-amber-900 dark:text-amber-200">
            {r.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </Card>
      )}

      <Card>
        <CardHeader title={t('الشروط')} subtitle={t('ما يُحسب من السجلات، وما تؤكده أنت، وما لم يُتحقق منه بعد')} />
        <Conditions conditions={r.conditions} />
      </Card>

      <Card>
        <CardHeader
          title={t('الذهب الاستثماري')}
          subtitle={s.includeGold ? t('{0} · التقييم: {1} في تاريخ الحساب أو قبله', [DUE[r.gold.due], ZAKAT_PRICE_SIDE_LABELS[s.priceSide]]) : t('مستبعد في الإعدادات')}
        />
        {r.gold.lines.length === 0 ? (
          <p className="px-5 py-4 text-sm text-slate-500">{t('لا يوجد ذهب محتفظ به في هذا التاريخ.')}</p>
        ) : !desktop ? (
          <>
            <CardList
              label={t('الذهب الاستثماري')}
              rows={r.gold.lines}
              rowKey={(l) => l.purchaseId}
              card={{
                title: (l) => (
                  <span>
                    {t('العيار')} {l.karat} · {grams(l.grossGrams)}
                  </span>
                ),
                subtitle: (l) => (
                  <>
                    <span className="num">{formatShortDate(l.purchaseDate)}</span>
                    {l.description && <span className="block">{l.description}</span>}
                  </>
                ),
                value: (l) => (l.value ? <MoneyText value={l.value} /> : none),
                details: (l) => (
                  <Pairs
                    items={[
                      [t('ذهب خالص (عيار 24)'), grams(l.pureGrams)],
                      [
                        t('سعر الجرام'),
                        l.price ? (
                          <>
                            <ExactAmountText value={l.price.pricePerGram} />
                            <span className={cn('block text-[11px] font-normal', l.price.stale ? 'text-amber-600' : 'text-slate-500')}>
                              {PRICE_METHOD[l.price.method]} · {formatShortDate(l.price.date)}
                              {l.price.stale ? t(' · قديم') : ''}
                            </span>
                          </>
                        ) : (
                          <span className="text-amber-600">{t('لا يوجد سعر')}</span>
                        ),
                      ],
                    ]}
                  />
                ),
              }}
            />
            <div className="flex flex-col gap-1 border-t border-slate-100 bg-slate-50 px-4 py-3 dark:border-slate-800 dark:bg-slate-800/50">
              <p className="text-sm font-semibold text-slate-900 dark:text-white">{t('الإجمالي')}</p>
              <Pairs
                items={[
                  [t('الوزن المتبقي'), grams(r.gold.totals.grossGrams)],
                  [
                    t('ذهب خالص (عيار 24)'),
                    <>
                      {grams(r.gold.totals.pureGrams)}
                      <span className="block text-[11px] font-normal text-slate-500">{t('= {0} جم عيار {1}', [formatDecimal(r.gold.totals.nisabKaratGrams), r.nisab.karat])}</span>
                    </>,
                  ],
                  [
                    t('القيمة'),
                    <>
                      <MoneyText value={r.gold.totals.valuedTotal} />
                      {r.gold.totals.missingPriceCount > 0 && <span className="block text-[11px] font-normal text-amber-600">{t('{0} جم بدون قيمة', [formatDecimal(r.gold.totals.unvaluedGrams)])}</span>}
                    </>,
                  ],
                ]}
              />
            </div>
          </>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px]">
              <thead className="bg-slate-50 dark:bg-slate-800/50">
                <tr>
                  <th className={th}>{t('تاريخ الشراء')}</th>
                  <th className={th}>{t('العيار')}</th>
                  <th className={th}>{t('الوزن المتبقي')}</th>
                  <th className={th}>{t('ذهب خالص (عيار 24)')}</th>
                  <th className={th}>{t('سعر الجرام')}</th>
                  <th className={th}>{t('القيمة')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {r.gold.lines.map((l) => (
                  <tr key={l.purchaseId}>
                    <td className={td}>
                      <span className="num">{formatShortDate(l.purchaseDate)}</span>
                      {l.description && <span className="block text-[11px] text-slate-500">{l.description}</span>}
                    </td>
                    <td className={td}>{l.karat}</td>
                    <td className={td}>{grams(l.grossGrams)}</td>
                    <td className={td}>{grams(l.pureGrams)}</td>
                    <td className={td}>
                      {l.price ? (
                        <>
                          <ExactAmountText value={l.price.pricePerGram} />
                          <span className={cn('block text-[11px]', l.price.stale ? 'text-amber-600' : 'text-slate-500')}>
                            {PRICE_METHOD[l.price.method]} · {formatShortDate(l.price.date)}
                            {l.price.stale ? t(' · قديم') : ''}
                          </span>
                        </>
                      ) : (
                        <span className="text-xs text-amber-600">{t('لا يوجد سعر')}</span>
                      )}
                    </td>
                    <td className={td}>{l.value ? <MoneyText value={l.value} className="font-semibold" /> : none}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-slate-50 font-semibold dark:bg-slate-800/50">
                <tr>
                  <td className={td} colSpan={2}>
                    {t('الإجمالي')}
                  </td>
                  <td className={td}>{grams(r.gold.totals.grossGrams)}</td>
                  <td className={td}>
                    {grams(r.gold.totals.pureGrams)}
                    <span className="block text-[11px] font-normal text-slate-500">{t('= {0} جم عيار {1}', [formatDecimal(r.gold.totals.nisabKaratGrams), r.nisab.karat])}</span>
                  </td>
                  <td className={td} />
                  <td className={td}>
                    <MoneyText value={r.gold.totals.valuedTotal} />
                    {r.gold.totals.missingPriceCount > 0 && <span className="block text-[11px] font-normal text-amber-600">{t('{0} جم بدون قيمة', [formatDecimal(r.gold.totals.unvaluedGrams)])}</span>}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
        <p className="border-t border-slate-100 px-5 py-3 text-xs leading-5 text-slate-500 dark:border-slate-800">
          {t('الوزن المتبقي من كل قطعة بعد المبيعات المسجلة حتى تاريخ الحساب (نفس حساب صفحة الذهب). القيمة = الوزن × سعر الجرام لنفس العيار، بدون مصنعية. الذهب الخالص = الوزن × العيار ÷ 24.')}
        </p>
      </Card>

      <Card>
        <CardHeader
          title={t('الشهادات البنكية')}
          subtitle={s.includeCertificates ? t('{0} · العوائد المستلمة من {1} إلى {2}', [r.scenario.label, formatShortDate(c.period.from), formatShortDate(c.period.to)]) : t('مستبعدة في الإعدادات')}
        />
        {c.lines.length === 0 ? (
          <p className="px-5 py-4 text-sm text-slate-500">{t('لا توجد شهادات قائمة أو عوائد مستلمة في هذه الفترة.')}</p>
        ) : !desktop ? (
          <>
            <CardList
              label={t('الشهادات البنكية')}
              rows={c.lines}
              rowKey={(l) => l.certificateId}
              card={{
                title: (l) => l.certificateNumber,
                subtitle: (l) => (
                  <>
                    {l.bankName ?? t('بدون بنك')}{' '}{t('· استحقاق')}{' '}<span className="num">{formatShortDate(l.maturityDate)}</span>
                  </>
                ),
                value: (l) => <MoneyText value={c.tenth ? l.tenthReturns : Money.of(l.includedPrincipal).plus(l.includedReturns)} />,
                valueSub: () => t('المحتسب'),
                extra: (l) =>
                  (!l.held || l.restricted) && (
                    <span className="mt-1 flex flex-wrap gap-1">
                      {!l.held && <Badge dot={false}>{t('مستردة')}</Badge>}
                      {l.restricted && (
                        <Badge tone="warning" dot={false}>
                          {t('قبل الاستحقاق')}
                        </Badge>
                      )}
                    </span>
                  ),
                details: (l) => (
                    <Pairs
                      items={[
                        [t('الأصل القائم'), <MoneyText value={l.principalHeld} />],
                        [t('عوائد مستلمة في الفترة'), <MoneyText value={l.returnsReceivedInPeriod} />],
                        [t('مستحقة ولم يُسجل استلامها'), <MoneyText value={l.returnsDueUnconfirmed} className="text-slate-500" />],
                        [t('لم تستحق بعد'), <MoneyText value={l.returnsNotYetDue} className="text-slate-500" />],
                      ]}
                    />
                ),
              }}
            />
            <div className="flex flex-col gap-1 border-t border-slate-100 bg-slate-50 px-4 py-3 dark:border-slate-800 dark:bg-slate-800/50">
              <p className="text-sm font-semibold text-slate-900 dark:text-white">{t('الإجمالي')}</p>
              <Pairs
                items={[
                  [t('الأصل القائم'), <MoneyText value={c.totals.principalHeld} />],
                  [t('عوائد مستلمة في الفترة'), <MoneyText value={c.totals.returnsReceivedInPeriod} />],
                  [t('مستحقة ولم يُسجل استلامها'), <MoneyText value={c.totals.returnsDueUnconfirmed} />],
                  [t('لم تستحق بعد'), <MoneyText value={c.totals.returnsNotYetDue} />],
                  [t('المحتسب'), <MoneyText value={c.tenth ? c.tenth.base : c.totals.included} />],
                ]}
              />
            </div>
          </>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px]">
              <thead className="bg-slate-50 dark:bg-slate-800/50">
                <tr>
                  <th className={th}>{t('الشهادة')}</th>
                  <th className={th}>{t('الأصل القائم')}</th>
                  <th className={th}>{t('عوائد مستلمة في الفترة')}</th>
                  <th className={th}>{t('مستحقة ولم يُسجل استلامها')}</th>
                  <th className={th}>{t('لم تستحق بعد')}</th>
                  <th className={th}>{t('المحتسب')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {c.lines.map((l) => (
                  <tr key={l.certificateId}>
                    <td className={td}>
                      <span className="font-semibold">{l.certificateNumber}</span>
                      <span className="block text-[11px] text-slate-500">
                        {l.bankName ?? t('بدون بنك')}{' '}{t('· استحقاق')}{' '}<span className="num">{formatShortDate(l.maturityDate)}</span>
                      </span>
                      <span className="mt-1 flex flex-wrap gap-1">
                        {!l.held && <Badge dot={false}>{t('مستردة')}</Badge>}
                        {l.restricted && (
                          <Badge tone="warning" dot={false}>
                            {t('قبل الاستحقاق')}
                          </Badge>
                        )}
                      </span>
                    </td>
                    <td className={td}>
                      <MoneyText value={l.principalHeld} />
                    </td>
                    <td className={td}>
                      <MoneyText value={l.returnsReceivedInPeriod} />
                    </td>
                    <td className={td}>
                      <MoneyText value={l.returnsDueUnconfirmed} className="text-slate-500" />
                    </td>
                    <td className={td}>
                      <MoneyText value={l.returnsNotYetDue} className="text-slate-500" />
                    </td>
                    <td className={td}>
                      <MoneyText value={c.tenth ? l.tenthReturns : Money.of(l.includedPrincipal).plus(l.includedReturns)} className="font-semibold" />
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-slate-50 font-semibold dark:bg-slate-800/50">
                <tr>
                  <td className={td}>{t('الإجمالي')}</td>
                  <td className={td}>
                    <MoneyText value={c.totals.principalHeld} />
                  </td>
                  <td className={td}>
                    <MoneyText value={c.totals.returnsReceivedInPeriod} />
                  </td>
                  <td className={td}>
                    <MoneyText value={c.totals.returnsDueUnconfirmed} />
                  </td>
                  <td className={td}>
                    <MoneyText value={c.totals.returnsNotYetDue} />
                  </td>
                  <td className={td}>
                    <MoneyText value={c.tenth ? c.tenth.base : c.totals.included} />
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
        <ul className="flex list-disc flex-col gap-1 border-t border-slate-100 px-5 py-3 ps-9 text-xs leading-5 text-slate-500 dark:border-slate-800">
          <li>{t('العوائد «المستحقة ولم يُسجل استلامها» و«لم تستحق بعد» لا تدخل الحساب، وتظهر للشفافية فقط.')}</li>
          <li>{t('العوائد المستلمة قبل الفترة ({0}) مستبعدة: {1} ج.م.', [formatShortDate(c.period.from), c.totals.returnsReceivedBeforePeriod])}</li>
          <li>{t('العائد المستلم يدخل محافظك؛ البرنامج لا يعرف إن كان ما زال في ملكك أم أُنفق.')}</li>
          <li>{t('هذا الحساب لا يغير أصل الشهادات ولا عوائدها ولا تواريخها.')}</li>
        </ul>
      </Card>

      {r.others?.included && (
        <Card>
          <CardHeader title={t('الأموال الأخرى المختارة')} subtitle={t('{0} · بقيمتها في {1}', [DUE[r.others.due], formatShortDate(r.others.valuedOn!)])} />
          <ul className="divide-y divide-slate-100 px-5 text-sm dark:divide-slate-800">
            {r.others.items
              .filter((i) => i.included)
              .map((i) => (
                <li key={i.key} className="flex items-center justify-between gap-3 py-2">
                  <span>{i.kind === 'deduction' ? t('− {0} (دين يتخصم)', [i.label]) : i.label}</span>
                  <MoneyText value={i.amount} />
                </li>
              ))}
            <li className="flex items-center justify-between gap-3 py-2 font-bold">
              <span>{t('الوعاء')}</span>
              <MoneyText value={r.others.base} />
            </li>
          </ul>
        </Card>
      )}

      <Card className="p-4 sm:p-5">
        <h3 className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">{t('طريقة الحساب')}</h3>
        <dl className="grid gap-x-6 gap-y-1.5 text-xs leading-5 text-slate-600 sm:grid-cols-[auto_1fr] dark:text-slate-300">
          <dt className="font-semibold">{t('الذهب')}</dt>
          <dd>
            <MoneyText value={r.gold.base} /> × {formatDecimal(r.gold.ratePercent)}% = <MoneyText value={r.gold.amount} /> ({DUE[r.gold.due]})
          </dd>
          <dt className="font-semibold">{t('الشهادات')}</dt>
          <dd>
            {c.tenth ? (
              <>
                {t('عوائد الفترة')}{' '}<MoneyText value={c.tenth.base} /> × {formatDecimal(c.tenth.ratePercent)}% = <MoneyText value={c.tenth.amount} />{' '}{t('(خارج النصاب والحول حسب نص الفتوى المذكورة)')}
              </>
            ) : (
              <>
                <MoneyText value={c.base} /> × {formatDecimal(c.ratePercent)}% = <MoneyText value={c.amount} /> ({DUE[c.due]})
              </>
            )}
          </dd>
          {r.others?.included && (
            <>
              <dt className="font-semibold">{t('الأموال الأخرى')}</dt>
              <dd>
                <MoneyText value={r.others.totals.assets} /> − <MoneyText value={r.others.totals.deductions} /> = <MoneyText value={r.others.base} /> × {formatDecimal(r.others.ratePercent)}% = <MoneyText value={r.others.amount} /> ({DUE[r.others.due]})
              </dd>
            </>
          )}
          <dt className="font-semibold">{t('النصاب')}</dt>
          <dd>
            {t('{0} جم × سعر جرام عيار {1}', [formatDecimal(r.nisab.grams), r.nisab.karat])}{' '}{r.nisab.price ? t('({0} ج.م، {1}، {2})', [formatPrice(r.nisab.price.pricePerGram), r.nisab.price.source, formatShortDate(r.nisab.price.date)]) : t('(غير متاح)')}
          </dd>
          <dt className="font-semibold">{t('الحول')}</dt>
          <dd>
            {r.hawl.startDate ? (
              <>
                {t('من')}{' '}<span className="num">{formatShortDate(r.hawl.startDate)}</span>{' '}{t('({0}) حتى', [r.hawl.startHijri])}{' '}<span className="num">{formatShortDate(r.hawl.completesOn!)}</span>{' '}{t('({0}) — تقويم أم القرى', [r.hawl.completesOnHijri])}
              </>
            ) : (
              t('غير محدد')
            )}
          </dd>
          <dt className="font-semibold">{t('التقريب')}</dt>
          <dd>{t('كل قيمة وكل جزء يُقرّب لأقرب قرش (نصف لأعلى)، والإجمالي مجموع الأجزاء.')}</dd>
        </dl>
      </Card>

      {refs.length > 0 && (
        <Card className="p-4 sm:p-5">
          <h3 className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">{t('المراجع المستخدمة في هذه الإعدادات')}</h3>
          <ul className="flex flex-col gap-2 text-xs leading-5 text-slate-600 dark:text-slate-300">
            {refs.map((x) => (
              <li key={x.id}>
                <a href={x.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 font-semibold text-brand-700 hover:underline dark:text-brand-400">
                  {t('{0} — فتوى رقم {1}: {2}', [x.publisher, x.fatwaNumber, x.title])}
                  <ExternalLink className="size-3" aria-hidden />
                </a>
                <span className="block text-slate-500">{x.supports}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
