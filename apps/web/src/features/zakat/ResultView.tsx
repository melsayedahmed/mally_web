import { Money, ZAKAT_PRICE_SIDE_LABELS, ZAKAT_REFERENCES, type ZakatCondition, type ZakatResult, type ZakatStatus } from '@pfm/shared';
import { formatPrice } from '../investments/ui';
import { AlertTriangle, CheckCircle2, CircleHelp, ExternalLink, XCircle } from 'lucide-react';
import { Badge, type BadgeTone, Card, CardHeader, ExactAmountText, MoneyText } from '../../components/ui/Card';
import { StatTile } from '../transactions/charts';
import { cn } from '../../lib/cn';
import { formatDate, formatShortDate, trimDecimal } from '../../lib/format';

export const STATUS_TONE: Record<ZakatStatus, BadgeTone> = { estimate: 'info', conditions_met: 'success', needs_review: 'warning', not_due: 'neutral' };

const none = <span className="text-xs text-slate-400">—</span>;
const grams = (g: string) => <span className="num whitespace-nowrap">{trimDecimal(g)} جم</span>;

const CONDITION_ICON = {
  met: <CheckCircle2 className="size-4 shrink-0 text-emerald-600" aria-hidden />,
  not_met: <XCircle className="size-4 shrink-0 text-rose-600" aria-hidden />,
  unverified: <CircleHelp className="size-4 shrink-0 text-amber-600" aria-hidden />,
};
const CONDITION_STATE = { met: 'متحقق', not_met: 'غير متحقق', unverified: 'غير متحقق منه' };
const BASIS = { calculation: 'من الحساب', user_confirmation: 'تأكيدك', settings: 'الإعدادات' };
const PRICE_METHOD = { recorded: 'سعر مسجل', derived_from_24: 'مشتق من عيار 24', manual: 'سعر يدوي' };
const DUE = { yes: 'داخل الحساب', no: 'غير مستحق بالحساب', unknown: 'غير معروف' };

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
  const refs = ZAKAT_REFERENCES.filter((x) => r.references.includes(x.id));
  const c = r.certificates;
  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-3 p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={STATUS_TONE[r.status]}>{r.statusLabel}</Badge>
          {r.scenario.illustrative && s.includeCertificates && <Badge tone="info" dot={false}>تقدير حسابي توضيحي للشهادات</Badge>}
          <span className="text-xs text-slate-500">
            {saved ? 'حساب محفوظ' : 'حساب مباشر (غير محفوظ)'} · <span className="num">{formatDate(r.date)}</span> · {r.hijriDate}
          </span>
        </div>
        <p className="text-sm leading-6 text-slate-700 dark:text-slate-300">{r.statusReason}</p>
      </Card>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="الزكاة التقديرية حسب الإعدادات" hint={r.status === 'not_due' ? 'غير مستحق حسب الإعدادات المختارة' : 'تقدير حسابي — ليس فتوى'}>
          <MoneyText value={r.estimatedZakat} />
        </StatTile>
        <StatTile label="الناتج الحسابي (الوعاء × النسبة)" hint="بغض النظر عن النصاب والحول">
          <MoneyText value={r.calculatedAmount} />
        </StatTile>
        <StatTile label="الوعاء المقارن بالنصاب" hint={s.nisabMode === 'combined' ? 'الذهب + الشهادات معاً' : 'كل نوع منفرداً'}>
          <MoneyText value={r.combinedBase} />
        </StatTile>
        <StatTile
          label={`النصاب (${trimDecimal(r.nisab.grams)} جم عيار ${r.nisab.karat})`}
          hint={r.nisab.price ? `${PRICE_METHOD[r.nisab.price.method]} ${formatShortDate(r.nisab.price.date)} · ${formatPrice(r.nisab.price.pricePerGram)} ج.م/جم` : 'لا يوجد سعر — النصاب غير معروف'}
        >
          {r.nisab.value ? <MoneyText value={r.nisab.value} /> : <span className="text-sm text-amber-600">غير معروف</span>}
        </StatTile>
      </div>

      {r.warnings.length > 0 && (
        <Card className="border-amber-200 bg-amber-50/60 p-4 dark:border-amber-500/30 dark:bg-amber-500/5">
          <p className="mb-2 flex items-center gap-1.5 text-sm font-bold text-amber-800 dark:text-amber-300">
            <AlertTriangle className="size-4" aria-hidden />
            تنبيهات وبيانات ناقصة
          </p>
          <ul className="flex list-disc flex-col gap-1 ps-5 text-xs leading-5 text-amber-900 dark:text-amber-200">
            {r.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </Card>
      )}

      <Card>
        <CardHeader title="الشروط" subtitle="ما يُحسب من السجلات، وما تؤكده أنت، وما لم يُتحقق منه بعد" />
        <Conditions conditions={r.conditions} />
      </Card>

      <Card>
        <CardHeader
          title="الذهب الاستثماري"
          subtitle={s.includeGold ? `${DUE[r.gold.due]} · التقييم: ${ZAKAT_PRICE_SIDE_LABELS[s.priceSide]} في تاريخ الحساب أو قبله` : 'مستبعد في الإعدادات'}
        />
        {r.gold.lines.length === 0 ? (
          <p className="px-5 py-4 text-sm text-slate-500">لا يوجد ذهب محتفظ به في هذا التاريخ.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px]">
              <thead className="bg-slate-50 dark:bg-slate-800/50">
                <tr>
                  <th className={th}>تاريخ الشراء</th>
                  <th className={th}>العيار</th>
                  <th className={th}>الوزن المتبقي</th>
                  <th className={th}>ذهب خالص (عيار 24)</th>
                  <th className={th}>سعر الجرام</th>
                  <th className={th}>القيمة</th>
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
                            {l.price.stale ? ' · قديم' : ''}
                          </span>
                        </>
                      ) : (
                        <span className="text-xs text-amber-600">لا يوجد سعر</span>
                      )}
                    </td>
                    <td className={td}>{l.value ? <MoneyText value={l.value} className="font-semibold" /> : none}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-slate-50 font-semibold dark:bg-slate-800/50">
                <tr>
                  <td className={td} colSpan={2}>
                    الإجمالي
                  </td>
                  <td className={td}>{grams(r.gold.totals.grossGrams)}</td>
                  <td className={td}>
                    {grams(r.gold.totals.pureGrams)}
                    <span className="block text-[11px] font-normal text-slate-500">= {trimDecimal(r.gold.totals.nisabKaratGrams)} جم عيار {r.nisab.karat}</span>
                  </td>
                  <td className={td} />
                  <td className={td}>
                    <MoneyText value={r.gold.totals.valuedTotal} />
                    {r.gold.totals.missingPriceCount > 0 && <span className="block text-[11px] font-normal text-amber-600">{trimDecimal(r.gold.totals.unvaluedGrams)} جم بدون قيمة</span>}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
        <p className="border-t border-slate-100 px-5 py-3 text-xs leading-5 text-slate-500 dark:border-slate-800">
          الوزن المتبقي من كل قطعة بعد المبيعات المسجلة حتى تاريخ الحساب (نفس حساب صفحة الذهب). القيمة = الوزن × سعر الجرام لنفس العيار، بدون مصنعية. الذهب الخالص = الوزن × العيار ÷ 24.
        </p>
      </Card>

      <Card>
        <CardHeader
          title="الشهادات البنكية"
          subtitle={s.includeCertificates ? `${r.scenario.label} · العوائد المستلمة من ${formatShortDate(c.period.from)} إلى ${formatShortDate(c.period.to)}` : 'مستبعدة في الإعدادات'}
        />
        {c.lines.length === 0 ? (
          <p className="px-5 py-4 text-sm text-slate-500">لا توجد شهادات قائمة أو عوائد مستلمة في هذه الفترة.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px]">
              <thead className="bg-slate-50 dark:bg-slate-800/50">
                <tr>
                  <th className={th}>الشهادة</th>
                  <th className={th}>الأصل القائم</th>
                  <th className={th}>عوائد مستلمة في الفترة</th>
                  <th className={th}>مستحقة ولم يُسجل استلامها</th>
                  <th className={th}>لم تستحق بعد</th>
                  <th className={th}>المحتسب</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {c.lines.map((l) => (
                  <tr key={l.certificateId}>
                    <td className={td}>
                      <span className="font-semibold">{l.certificateNumber}</span>
                      <span className="block text-[11px] text-slate-500">
                        {l.bankName ?? 'بدون بنك'} · استحقاق <span className="num">{formatShortDate(l.maturityDate)}</span>
                      </span>
                      <span className="mt-1 flex flex-wrap gap-1">
                        {!l.held && <Badge dot={false}>مستردة</Badge>}
                        {l.restricted && (
                          <Badge tone="warning" dot={false}>
                            قبل الاستحقاق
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
                  <td className={td}>الإجمالي</td>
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
          <li>العوائد «المستحقة ولم يُسجل استلامها» و«لم تستحق بعد» لا تدخل الحساب، وتظهر للشفافية فقط.</li>
          <li>العوائد المستلمة قبل الفترة ({formatShortDate(c.period.from)}) مستبعدة: {c.totals.returnsReceivedBeforePeriod} ج.م.</li>
          <li>العائد المستلم يدخل محافظك؛ البرنامج لا يعرف إن كان ما زال في ملكك أم أُنفق.</li>
          <li>هذا الحساب لا يغير أصل الشهادات ولا عوائدها ولا تواريخها.</li>
        </ul>
      </Card>

      <Card className="p-4 sm:p-5">
        <h3 className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">طريقة الحساب</h3>
        <dl className="grid gap-x-6 gap-y-1.5 text-xs leading-5 text-slate-600 sm:grid-cols-[auto_1fr] dark:text-slate-300">
          <dt className="font-semibold">الذهب</dt>
          <dd>
            <MoneyText value={r.gold.base} /> × {trimDecimal(r.gold.ratePercent)}% = <MoneyText value={r.gold.amount} /> ({DUE[r.gold.due]})
          </dd>
          <dt className="font-semibold">الشهادات</dt>
          <dd>
            {c.tenth ? (
              <>
                عوائد الفترة <MoneyText value={c.tenth.base} /> × {trimDecimal(c.tenth.ratePercent)}% = <MoneyText value={c.tenth.amount} /> (خارج النصاب والحول حسب نص الفتوى المذكورة)
              </>
            ) : (
              <>
                <MoneyText value={c.base} /> × {trimDecimal(c.ratePercent)}% = <MoneyText value={c.amount} /> ({DUE[c.due]})
              </>
            )}
          </dd>
          <dt className="font-semibold">النصاب</dt>
          <dd>
            {trimDecimal(r.nisab.grams)} جم × سعر جرام عيار {r.nisab.karat} {r.nisab.price ? `(${formatPrice(r.nisab.price.pricePerGram)} ج.م، ${r.nisab.price.source}، ${formatShortDate(r.nisab.price.date)})` : '(غير متاح)'}
          </dd>
          <dt className="font-semibold">الحول</dt>
          <dd>
            {r.hawl.startDate ? (
              <>
                من <span className="num">{formatShortDate(r.hawl.startDate)}</span> ({r.hawl.startHijri}) حتى <span className="num">{formatShortDate(r.hawl.completesOn!)}</span> ({r.hawl.completesOnHijri}) — تقويم أم القرى
              </>
            ) : (
              'غير محدد'
            )}
          </dd>
          <dt className="font-semibold">التقريب</dt>
          <dd>كل قيمة وكل جزء يُقرّب لأقرب قرش (نصف لأعلى)، والإجمالي مجموع الأجزاء.</dd>
        </dl>
      </Card>

      {refs.length > 0 && (
        <Card className="p-4 sm:p-5">
          <h3 className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">المراجع المستخدمة في هذه الإعدادات</h3>
          <ul className="flex flex-col gap-2 text-xs leading-5 text-slate-600 dark:text-slate-300">
            {refs.map((x) => (
              <li key={x.id}>
                <a href={x.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 font-semibold text-brand-700 hover:underline dark:text-brand-400">
                  {x.publisher} — فتوى رقم {x.fatwaNumber}: {x.title}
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
