/**
 * Asset forms: add / edit (only the fields that fit the asset's kind), a new
 * estimate of the value, and recording a sale. None of them creates a
 * transaction or touches a wallet — the server enforces the same rules.
 */
import {
  AREA_UNITS,
  ASSET_CATEGORIES,
  ASSET_CATEGORY_KEYS,
  type AssetCategory,
  type AssetItem,
  type AssetValueBasis,
  assetCreateSchema,
  assetRevalueSchema,
  assetSellSchema,
  assetUpdateSchema,
  defaultValueBasis,
  t,
  today,
} from '@pfm/shared';
import { Info } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { Segmented } from '../payday/forms';
import { useMasterList } from '../settings/hooks';
import { optionLabel, selectableOptions } from '../settings/options';
import { useEntityForm } from '../settings/useEntityForm';
import { useAssetMutations } from './hooks';

const footer = (formId: string, busy: boolean, onClose: () => void, label = t('حفظ')) => (
  <>
    <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
      {t('إلغاء')}
    </Button>
    <Button type="submit" form={formId} loading={busy}>
      {label}
    </Button>
  </>
);

function Note({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-start gap-2 rounded-xl bg-sky-50 p-3 text-[13px] leading-6 text-sky-900 ring-1 ring-inset ring-sky-200 dark:bg-sky-950/40 dark:text-sky-100 dark:ring-sky-900">
      <Info className="mt-1 size-4 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

/** What could be counted twice if entered here. */
const GUIDANCE: Partial<Record<AssetCategory, string>> = {
  business: t('أسهم الشركات المقيدة في البورصة تُسجَّل في «البورصة المصرية» لا هنا، حتى لا تُحتسب مرتين.'),
  other: t('الذهب والفضة (السبائك والمشغولات) يُسجَّلان في «الذهب والفضة» بقيمة معدنهما، لا هنا، حتى لا يُحتسبا مرتين.'),
};

const DETAIL_KEYS: Record<AssetCategory, string[]> = {
  real_estate: ['location', 'area', 'areaUnit'],
  vehicle: ['make', 'model', 'year', 'mileage'],
  business: ['businessType'],
  other: ['brand', 'model', 'serialNumber', 'acquisition'],
};

type FormState = {
  category: AssetCategory;
  subtype: string;
  name: string;
  purchaseDate: string;
  purchasePrice: string;
  currentValue: string;
  valuedOn: string;
  ownershipPercent: string;
  valueBasis: AssetValueBasis;
  includeInNetWorth: boolean;
  incomeSourceId: string;
  notes: string;
  details: Record<string, string>;
};

const firstSubtype = (c: AssetCategory) => Object.keys(ASSET_CATEGORIES[c].subtypes)[0]!;

export function AssetForm({ asset, onClose }: { asset?: AssetItem; onClose: () => void }) {
  const { create, update } = useAssetMutations();
  const sources = useMasterList('income-sources');
  const initial: FormState = asset
    ? {
        category: asset.category,
        subtype: asset.subtype,
        name: asset.name,
        purchaseDate: asset.purchaseDate ?? '',
        purchasePrice: asset.purchasePrice ?? '',
        currentValue: asset.currentValue,
        valuedOn: '',
        ownershipPercent: asset.ownershipPercent,
        valueBasis: asset.valueBasis,
        includeInNetWorth: asset.includeInNetWorth,
        incomeSourceId: asset.incomeSourceId ? String(asset.incomeSourceId) : '',
        notes: asset.notes ?? '',
        details: Object.fromEntries(Object.entries(asset.details).map(([k, v]) => [k, v === null || v === undefined ? '' : String(v)])),
      }
    : { category: 'real_estate', subtype: 'apartment', name: '', purchaseDate: '', purchasePrice: '', currentValue: '', valuedOn: today(), ownershipPercent: '100', valueBasis: 'whole', includeInNetWorth: true, incomeSourceId: '', notes: '', details: {} };
  const { form, set, errors, submit } = useEntityForm(initial);
  const detail = (k: string) => form.details[k] ?? '';
  const setDetail = (k: string, v: string) => set('details', { ...form.details, [k]: v });
  const prepare = (f: FormState) => ({
    category: f.category,
    subtype: f.subtype,
    name: f.name,
    purchaseDate: f.purchaseDate || null,
    purchasePrice: f.purchasePrice || null,
    ownershipPercent: f.ownershipPercent,
    valueBasis: f.valueBasis,
    includeInNetWorth: f.includeInNetWorth,
    incomeSourceId: f.category === 'real_estate' && f.incomeSourceId ? Number(f.incomeSourceId) : null,
    notes: f.notes,
    details: Object.fromEntries(DETAIL_KEYS[f.category].map((k) => [k, f.details[k] ? f.details[k] : null])),
    ...(asset ? {} : { currentValue: f.currentValue, valuedOn: f.valuedOn || null }),
  });
  const onSubmit = asset
    ? submit(assetUpdateSchema, (d) => update.mutateAsync({ ...d, id: asset.id }), t('تم حفظ التعديلات'), onClose, prepare)
    : submit(assetCreateSchema, (d) => create.mutateAsync(d), t('تمت إضافة الأصل'), onClose, prepare);
  const busy = create.isPending || update.isPending;
  const err = (k: string) => errors[k] || undefined;

  return (
    <Modal open onClose={onClose} busy={busy} size="lg" title={asset ? t('تعديل الأصل') : t('إضافة أصل')} footer={footer('asset-form', busy, onClose)}>
      <form id="asset-form" onSubmit={onSubmit} noValidate className="flex flex-col gap-4" data-asset-form>
        <div className="grid gap-4 sm:grid-cols-2">
          <SelectField
            label={t('الفئة')}
            value={form.category}
            onChange={(e) => {
              const c = e.target.value as AssetCategory;
              set('category', c);
              set('subtype', firstSubtype(c));
              if (!asset) set('valueBasis', defaultValueBasis(c));
            }}
            error={err('category')}
          >
            {ASSET_CATEGORY_KEYS.map((c) => (
              <option key={c} value={c}>
                {t(ASSET_CATEGORIES[c].label)}
              </option>
            ))}
          </SelectField>
          <SelectField label={t('النوع')} value={form.subtype} onChange={(e) => set('subtype', e.target.value)} error={err('subtype')}>
            {Object.entries(ASSET_CATEGORIES[form.category].subtypes).map(([k, label]) => (
              <option key={k} value={k}>
                {t(label)}
              </option>
            ))}
          </SelectField>
        </div>
        {GUIDANCE[form.category] && <Note>{t(GUIDANCE[form.category]!)}</Note>}
        <TextField label={form.category === 'business' ? t('اسم المشروع أو الشركة') : t('اسم الأصل')} value={form.name} onChange={(e) => set('name', e.target.value)} error={err('name')} maxLength={120} required />

        <div className="grid gap-4 sm:grid-cols-2">
          <TextField type="date" label={t('تاريخ الشراء')} value={form.purchaseDate} onChange={(e) => set('purchaseDate', e.target.value)} error={err('purchaseDate')} max={today()} />
          <MoneyField label={form.category === 'business' ? t('مبلغ الاستثمار الأصلي') : t('سعر الشراء الأصلي')} value={form.purchasePrice} onChange={(e) => set('purchasePrice', e.target.value)} error={err('purchasePrice')} />
          {!asset && (
            <>
              <MoneyField label={t('القيمة السوقية التقديرية الحالية')} value={form.currentValue} onChange={(e) => set('currentValue', e.target.value)} error={err('currentValue')} required />
              <TextField type="date" label={t('تاريخ التقدير')} value={form.valuedOn} onChange={(e) => set('valuedOn', e.target.value)} error={err('valuedOn')} max={today()} />
            </>
          )}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label={t('نسبة ملكيتك %')} inputMode="decimal" value={form.ownershipPercent} onChange={(e) => set('ownershipPercent', e.target.value)} error={err('ownershipPercent')} />
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-slate-700 dark:text-slate-300">{t('القيم المسجلة تخص')}</span>
            <Segmented
              label={t('القيم المسجلة تخص')}
              value={form.valueBasis}
              onChange={(v) => set('valueBasis', v)}
              options={[
                { value: 'whole', label: t('الأصل كاملاً') },
                { value: 'share', label: t('حصتي فقط') },
              ]}
            />
          </div>
        </div>
        <p className="-mt-2 text-xs text-slate-500">
          {form.valueBasis === 'whole' ? t('حصتك = القيمة × نسبة ملكيتك. سعر الشراء يُعامل بالطريقة نفسها.') : t('القيمة وسعر الشراء لحصتك أنت؛ تُستنتج قيمة الأصل كاملاً من نسبة الملكية.')}
        </p>

        {form.category === 'real_estate' && <TextField label={t('الموقع أو العنوان')} value={detail('location')} onChange={(e) => setDetail('location', e.target.value)} error={err('details.location')} maxLength={200} />}
        {form.category === 'real_estate' && (
          <div className="grid gap-4 sm:grid-cols-3">
            <TextField grouped label={t('المساحة')} inputMode="decimal" value={detail('area')} onChange={(e) => setDetail('area', e.target.value)} error={err('details.area')} />
            <SelectField label={t('وحدة المساحة')} value={detail('areaUnit')} onChange={(e) => setDetail('areaUnit', e.target.value)} error={err('details.areaUnit')}>
              <option value="">—</option>
              {Object.entries(AREA_UNITS).map(([k, label]) => (
                <option key={k} value={k}>
                  {t(label)}
                </option>
              ))}
            </SelectField>
            <SelectField label={t('مصدر دخل الإيجار')} hint={t('اختياري: يعرض الإيجار المسجل دخلاً من هذا المصدر')} value={form.incomeSourceId} onChange={(e) => set('incomeSourceId', e.target.value)} error={err('incomeSourceId')}>
              <option value="">{t('بدون')}</option>
              {selectableOptions(sources.data, asset?.incomeSourceId ?? undefined).map((o) => (
                <option key={o.id} value={o.id}>
                  {optionLabel(o)}
                </option>
              ))}
            </SelectField>
          </div>
        )}
        {form.category === 'vehicle' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField label={t('الماركة')} value={detail('make')} onChange={(e) => setDetail('make', e.target.value)} error={err('details.make')} maxLength={60} />
            <TextField label={t('الموديل')} value={detail('model')} onChange={(e) => setDetail('model', e.target.value)} error={err('details.model')} maxLength={60} />
            <TextField label={t('سنة الصنع')} inputMode="numeric" value={detail('year')} onChange={(e) => setDetail('year', e.target.value)} error={err('details.year')} />
            <TextField grouped label={t('عدد الكيلومترات')} inputMode="numeric" value={detail('mileage')} onChange={(e) => setDetail('mileage', e.target.value)} error={err('details.mileage')} />
          </div>
        )}
        {form.category === 'business' && (
          <TextField label={t('نوع النشاط')} value={detail('businessType')} onChange={(e) => setDetail('businessType', e.target.value)} error={err('details.businessType')} maxLength={80} />
        )}
        {form.category === 'other' && (
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField label={t('الماركة')} value={detail('brand')} onChange={(e) => setDetail('brand', e.target.value)} error={err('details.brand')} maxLength={80} />
            <TextField label={t('الموديل')} value={detail('model')} onChange={(e) => setDetail('model', e.target.value)} error={err('details.model')} maxLength={80} />
            <TextField label={t('الرقم التسلسلي')} value={detail('serialNumber')} onChange={(e) => setDetail('serialNumber', e.target.value)} error={err('details.serialNumber')} maxLength={80} />
            <TextField label={t('تفاصيل الاقتناء')} value={detail('acquisition')} onChange={(e) => setDetail('acquisition', e.target.value)} error={err('details.acquisition')} maxLength={200} />
          </div>
        )}

        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1 size-4 accent-brand-600" checked={form.includeInNetWorth} onChange={(e) => set('includeInNetWorth', e.target.checked)} />
          <span>
            <span className="font-semibold">{t('احسبه ضمن صافي الثروة')}</span>
            <span className="block text-xs text-slate-500">{t('ألغِ التحديد إذا كانت قيمته محسوبة بالفعل في مكان آخر (محفظة أو استثمار) حتى لا تُحتسب مرتين.')}</span>
          </span>
        </label>
        <TextAreaField label={t('ملاحظات')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={err('notes')} maxLength={2000} rows={2} />
      </form>
    </Modal>
  );
}

export function RevalueForm({ asset, onClose }: { asset: AssetItem; onClose: () => void }) {
  const { revalue } = useAssetMutations();
  const { form, set, errors, submit } = useEntityForm({ value: asset.currentValue, valuedOn: today(), note: '' });
  const onSubmit = submit(assetRevalueSchema, (d) => revalue.mutateAsync({ ...d, id: asset.id }), t('تم تسجيل التقدير الجديد'), onClose);
  return (
    <Modal open onClose={onClose} busy={revalue.isPending} title={t('تحديث القيمة التقديرية')} description={asset.name} footer={footer('asset-revalue', revalue.isPending, onClose)}>
      <form id="asset-revalue" onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <Note>{t('التقدير يُضاف إلى سجل التقييمات فقط: لا يُعد دخلاً ولا يغيّر أي محفظة أو عملية.')}</Note>
        <MoneyField label={asset.valueBasis === 'whole' ? t('قيمة الأصل كاملاً') : t('قيمة حصتك')} value={form.value} onChange={(e) => set('value', e.target.value)} error={errors.value || undefined} required />
        <TextField type="date" label={t('تاريخ التقدير')} value={form.valuedOn} onChange={(e) => set('valuedOn', e.target.value)} error={errors.valuedOn || undefined} max={today()} required />
        <TextField label={t('ملاحظة (مثل مصدر التقدير)')} value={form.note} onChange={(e) => set('note', e.target.value)} error={errors.note || undefined} maxLength={500} />
      </form>
    </Modal>
  );
}

export function SellForm({ asset, onClose }: { asset: AssetItem; onClose: () => void }) {
  const { sell } = useAssetMutations();
  const { form, set, errors, submit } = useEntityForm({ soldOn: today(), salePrice: '' });
  const onSubmit = submit(assetSellSchema, (d) => sell.mutateAsync({ ...d, id: asset.id }), t('تم تسجيل البيع'), onClose, (f) => ({ soldOn: f.soldOn, salePrice: f.salePrice || null }));
  return (
    <Modal open onClose={onClose} busy={sell.isPending} title={t('تسجيل بيع الأصل')} description={asset.name} footer={footer('asset-sell', sell.isPending, onClose, t('تسجيل البيع'))}>
      <form id="asset-sell" onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <Note>{t('يخرج الأصل من ممتلكاتك الحالية ومن صافي الثروة ويبقى سجله. لا تُنشأ أي عملية في محافظك؛ سعر البيع يُحفظ لحساب الربح أو الخسارة المحققة فقط.')}</Note>
        <TextField type="date" label={t('تاريخ البيع')} value={form.soldOn} onChange={(e) => set('soldOn', e.target.value)} error={errors.soldOn || undefined} max={today()} required />
        <MoneyField label={asset.valueBasis === 'whole' && asset.ownershipPercent !== '100.00' ? t('ما حصلت عليه من البيع (حصتك)') : t('سعر البيع')} value={form.salePrice} onChange={(e) => set('salePrice', e.target.value)} error={errors.salePrice || undefined} />
      </form>
    </Modal>
  );
}
