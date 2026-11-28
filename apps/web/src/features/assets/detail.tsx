/**
 * An asset's own data: its value (whole / your share, cost, gain), its details by kind (property:
 * project, developer, unit, delivery…), the rent recorded against it and the history of estimates.
 */
import { AREA_UNITS, type AssetDetail, FINISHING_TYPES, PROPERTY_STATUSES, t } from '@pfm/shared';
import type { ReactNode } from 'react';
import { MoneyText } from '../../components/ui/Card';
import { Pager, usePaged } from '../../components/ui/Pager';
import { orDash } from '../../lib/display';
import { usageText } from './timeshare';
import { formatDate } from '../../lib/format';

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-slate-100 py-1.5 text-sm last:border-0 dark:border-slate-800/70">
      <dt className="text-slate-500">{label}</dt>
      <dd className="min-w-0 truncate text-end font-medium text-slate-900 dark:text-white">{orDash(children)}</dd>
    </div>
  );
}

export const DETAIL_LABELS: Record<string, string> = {
  description: t('الوصف'),
  customType: t('النوع المخصص'),
  location: t('الموقع'),
  area: t('المساحة'),
  project: t('المشروع'),
  developer: t('المطور العقاري'),
  district: t('المنطقة'),
  city: t('المدينة'),
  governorate: t('المحافظة'),
  building: t('رقم العمارة'),
  unit: t('رقم الوحدة'),
  floor: t('الدور'),
  rooms: t('عدد الغرف'),
  bathrooms: t('عدد الحمامات'),
  finishing: t('التشطيب'),
  propertyStatus: t('حالة العقار'),
  contractDate: t('تاريخ التعاقد'),
  expectedDelivery: t('الاستلام المتوقع'),
  actualDelivery: t('الاستلام الفعلي'),
  make: t('الماركة'),
  model: t('الموديل'),
  year: t('سنة الصنع'),
  mileage: t('عدد الكيلومترات'),
  businessType: t('نوع النشاط'),
  brand: t('الماركة'),
  serialNumber: t('الرقم التسلسلي'),
  acquisition: t('تفاصيل الاقتناء'),
  resort: t('المنتجع أو القرية السياحية'),
  unitName: t('اسم الوحدة أو الشاليه'),
  unitNumber: t('رقم الوحدة'),
  maxPersons: t('عدد الأفراد المسموح بهم'),
  usageAmount: t('مدة الاستخدام سنوياً'),
  ownershipStart: t('بداية الملكية'),
  ownershipEnd: t('نهاية الملكية'),
  maintenanceUsed: t('الصيانة عند الاستخدام'),
  maintenanceUnused: t('الصيانة بدون استخدام'),
  maintenanceDueMonth: t('موعد الصيانة'),
};
const DATE_KEYS = new Set(['contractDate', 'expectedDelivery', 'actualDelivery', 'ownershipStart', 'ownershipEnd']);
/** Shown with another key, or in their own section (Time Share's periods and beneficiaries). */
const HIDDEN_KEYS = new Set(['areaUnit', 'description', 'usageUnit', 'maintenanceDueDay', 'periods', 'beneficiaries', 'customType']);

/** One detail as shown: dates formatted, choices by their label, the area with its unit. */
function detailValue(key: string, value: unknown, details: AssetDetail['asset']['details']): ReactNode {
  if (DATE_KEYS.has(key)) return formatDate(String(value));
  if (key === 'finishing') return t(FINISHING_TYPES[value as keyof typeof FINISHING_TYPES] ?? String(value));
  if (key === 'propertyStatus') return t(PROPERTY_STATUSES[value as keyof typeof PROPERTY_STATUSES] ?? String(value));
  if (key === 'area' && details.areaUnit) return `${String(value)} ${t(AREA_UNITS[details.areaUnit as keyof typeof AREA_UNITS])}`;
  if (key === 'maintenanceUsed' || key === 'maintenanceUnused') return <MoneyText value={String(value)} />;
  if (key === 'usageAmount') return usageText(Number(value), details.usageUnit === 'weeks');
  if (key === 'maintenanceDueMonth') return details.maintenanceDueDay ? `${String(details.maintenanceDueDay)}/${String(value)}` : t('شهر {0}', [String(value)]);
  return String(value);
}

export function AssetDataPanel({ data }: { data: AssetDetail }) {
  const a = data.asset;
  const rental = data.rental;
  const date = (v: string | null) => (v ? formatDate(v) : '—');
  const { visible, pager } = usePaged(data.valuations);
  const details = Object.entries(a.details).filter(([k, v]) => v !== null && v !== '' && !HIDDEN_KEYS.has(k));
  return (
    <div className="grid gap-4 lg:grid-cols-2" data-asset-detail>
      <section className="rounded-2xl border border-slate-200/80 bg-white p-4 sm:p-5 dark:border-slate-800 dark:bg-slate-900">
        <h3 className="mb-1 font-semibold">{t('القيمة')}</h3>
        <dl>
          <Row label={a.valueBasis === 'whole' ? t('القيمة التقديرية (الأصل كاملاً)') : t('القيمة التقديرية (حصتك)')}>
            <MoneyText value={a.currentValue} />
          </Row>
          <Row label={t('تاريخ آخر تقدير')}>{date(a.valuedOn)}</Row>
          <Row label={t('نسبة ملكيتك')}>
            <span className="num">{Number(a.ownershipPercent)}%</span>
          </Row>
          <Row label={t('حصتك من القيمة')}>
            <MoneyText value={a.attributableValue} />
          </Row>
          <Row label={t('القيمة السوقية الكاملة')}>
            <MoneyText value={a.totalMarketValue} />
          </Row>
          <Row label={t('سعر الشراء الأصلي')}>{a.purchasePrice !== null ? <MoneyText value={a.purchasePrice} /> : '—'}</Row>
          <Row label={t('تكلفة حصتك')}>{a.attributableCost !== null ? <MoneyText value={a.attributableCost} /> : '—'}</Row>
          {a.status === 'sold' ? (
            <>
              <Row label={t('تاريخ البيع')}>{date(a.soldOn)}</Row>
              <Row label={t('سعر البيع')}>{a.salePrice !== null ? <MoneyText value={a.salePrice} /> : '—'}</Row>
              <Row label={t('الربح أو الخسارة المحققة')}>{a.realizedGain !== null ? <MoneyText value={a.realizedGain} signed colored /> : '—'}</Row>
            </>
          ) : (
            <Row label={t('الربح أو الخسارة غير المحققة')}>
              {a.unrealizedGain !== null ? (
                <>
                  <MoneyText value={a.unrealizedGain} signed colored />
                  {a.unrealizedGainPercent !== null && <span className="num ms-1 text-xs text-slate-500">({a.unrealizedGainPercent}%)</span>}
                </>
              ) : (
                <span className="text-xs text-slate-500">{t('لا يُحسب بدون سعر شراء')}</span>
              )}
            </Row>
          )}
          {a.plan && (
            <Row label={t('المتبقي من ثمنه (التزام)')}>
              <MoneyText value={a.plan.principalRemaining} />
            </Row>
          )}
        </dl>
      </section>

      <section className="rounded-2xl border border-slate-200/80 bg-white p-4 sm:p-5 dark:border-slate-800 dark:bg-slate-900">
        <h3 className="mb-1 font-semibold">{t('البيانات')}</h3>
        {a.details.description && <p className="mb-2 whitespace-pre-line text-sm text-slate-600 dark:text-slate-300">{String(a.details.description)}</p>}
        <dl>
          <Row label={t('تاريخ الشراء')}>{date(a.purchaseDate)}</Row>
          {details.map(([k, v]) => (
            <Row key={k} label={DETAIL_LABELS[k] ?? k}>
              {detailValue(k, v, a.details)}
            </Row>
          ))}
          <Row label={t('ضمن صافي الثروة')}>{a.status === 'owned' && a.includeInNetWorth ? t('نعم') : t('لا')}</Row>
        </dl>
        {a.notes && <p className="mt-2 whitespace-pre-line text-sm text-slate-600 dark:text-slate-300">{a.notes}</p>}
      </section>

      {rental && (
        <section className="rounded-2xl bg-slate-50 p-4 dark:bg-slate-900/60">
          <h3 className="mb-1 font-semibold">{t('الإيجار المسجل')}</h3>
          <p className="mb-1 text-xs text-slate-500">{t('من مصدر الدخل «{0}» — يُسجَّل دخلاً عادياً من صفحة الدخل.', [rental.incomeSourceName])}</p>
          <dl>
            <Row label={t('آخر 12 شهراً')}>
              <MoneyText value={rental.last12Months} />
            </Row>
            <Row label={t('الإجمالي')}>
              <MoneyText value={rental.total} />
            </Row>
            <Row label={t('عدد الدفعات')}>
              <span className="num">{rental.count}</span>
            </Row>
          </dl>
        </section>
      )}

      <section className="rounded-2xl border border-slate-200/80 bg-white p-4 sm:p-5 dark:border-slate-800 dark:bg-slate-900">
        <h3 className="mb-1 font-semibold">{t('سجل التقييمات')}</h3>
        <p className="mb-2 text-xs text-slate-500">{t('منفصل عن العمليات المالية: تغيير التقدير لا يغيّر أي محفظة أو عملية.')}</p>
        <ol className="divide-y divide-slate-100 text-sm dark:divide-slate-800/70" data-valuations>
          {visible.map((v) => (
            <li key={v.id} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="font-medium">{formatDate(v.valuedOn)}</p>
                {v.note && <p className="truncate text-xs text-slate-500">{v.note}</p>}
              </div>
              <div className="text-end">
                <MoneyText value={v.newValue} className="font-semibold" />
                <p className="text-xs text-slate-500">{v.previousValue !== null ? <>{t('كانت')} <MoneyText value={v.previousValue} /></> : t('أول تقدير')}</p>
              </div>
            </li>
          ))}
        </ol>
        <Pager {...pager} className="px-0" />
      </section>
    </div>
  );
}
