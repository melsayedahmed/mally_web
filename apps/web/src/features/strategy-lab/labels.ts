/** Strategy Lab texts for the codes the API returns (built at render time, in the reader's language). */
import type {
  BacktestLimitation,
  ComparisonDifference,
  ExitReason,
  IdentityCase,
  InstrumentRecord,
  PriceAdjustmentDeclaration,
  PriceBasis,
  PriceDateFormat,
  PriceImportMode,
  PriceSourceKind,
  SkipReason,
  UnavailableIndicator,
} from '@pfm/shared';
import { t } from '@pfm/shared';

export const sourceKindText = (k: PriceSourceKind) =>
  ({ exchange: t('البورصة'), broker: t('شركة وساطة'), data_vendor: t('مزود بيانات'), publication: t('نشرة أو مطبوعة'), other: t('أخرى') })[k];

export const adjustmentText = (a: PriceAdjustmentDeclaration) => (a === 'as_traded' ? t('كما تداولت (غير معدلة)') : t('معدلة من المصدر للتجزئة والأسهم المجانية'));
export const basisText = (b: PriceBasis) => (b === 'as_traded_app_adjusted' ? t('كما تداولت، يعدّلها التطبيق بإجراءاتك المسجلة') : t('معدلة من المصدر، تُستخدم كما هي'));
export const modeText = (m: PriceImportMode) => (m === 'add_missing' ? t('إضافة التواريخ الناقصة فقط') : t('تصحيح: القيم الجديدة تحل محل القديمة لتواريخها'));
export const dateFormatText = (f: PriceDateFormat | 'auto') =>
  ({ auto: t('تلقائي'), iso: 'YYYY-MM-DD', ymd_slash: 'YYYY/MM/DD', dmy: t('يوم/شهر/سنة'), mdy: t('شهر/يوم/سنة') })[f];

export const statusText = (s: InstrumentRecord['status']) => ({ listed: t('مدرج'), delisted: t('مشطوب'), unknown: t('غير معروف') })[s];
export const evidenceText = (e: InstrumentRecord['identityEvidence']) =>
  ({ isin: t('رقم ISIN'), symbol_and_period: t('الرمز وفترة الإدراج'), symbol_only_confirmed: t('الرمز فقط، بتأكيدك') })[e];
export const basisOfIdentityText = (b: InstrumentRecord['identityBasis']) => (b === 'reference_list' ? t('من قائمة البورصة الحالية') : t('عرّفته بنفسك'));

export function identityText(c: IdentityCase, name: (id: number) => string): string {
  switch (c.kind) {
    case 'isin_match':
      return t('مطابق برقم ISIN لـ {0}', [name(c.instrumentId)]);
    case 'confirm':
      return t('سهم واحد مسجل يغطي كل التواريخ: {0}. أكد أن هذه الصفوف له.', [name(c.instrumentId)]);
    case 'reference':
      return t('في قائمة البورصة الحالية باسم {0}. الرمز قد يكون لشركة أخرى قبل ذلك؛ احذف الصفوف التي لا تتأكد منها.', [c.name]);
    case 'declare':
      return t('غير معروف: عرّف سهمًا تاريخيًا (الاسم مطلوب) أو تخطَّه.');
    case 'ambiguous':
      return t('ملتبس: أكثر من سهم أو تواريخ خارج فترات الإدراج المعروفة. اختر السهم أو تخطَّ الرمز.');
    case 'conflict':
      return c.reason === 'isin_other_symbol' ? t('تعارض: رقم ISIN مسجل لسهم برمز آخر. لا يُستورد.') : c.reason === 'several_isins' ? t('تعارض: الملف يذكر أكثر من رقم ISIN لنفس الرمز. لا يُستورد.') : t('تعارض: رقم ISIN يختلف عن السهم المسجل لهذا الرمز والفترة. لا يُستورد.');
  }
}

export const exitReasonText = (r: ExitReason) =>
  ({
    stop_loss: t('وقف الخسارة'),
    take_profit: t('جني الربح'),
    exit_signal: t('شرط خروج'),
    max_holding: t('مدة الاحتفاظ'),
    delisted: t('شطب السهم'),
    data_ended: t('انتهت البيانات'),
    end_of_period: t('نهاية الفترة'),
  })[r];

export const skipReasonText = (r: SkipReason) =>
  ({ insufficient_cash: t('النقد غير كافٍ لسهم واحد'), max_positions: t('الحد الأقصى للمراكز المفتوحة'), gap_before_fill: t('فجوة في البيانات قبل التنفيذ'), no_next_bar: t('لا يوجد يوم تداول تالٍ في الفترة') })[r];

export const limitationText = (l: BacktestLimitation) =>
  ({
    close_only_signals: t('الإشارات تُقرأ من أسعار الإغلاق فقط.'),
    price_return_only: t('عائد سعري فقط: ملفات الأسعار لا تتضمن توزيعات الأرباح.'),
    next_bar_execution: t('كل أمر يُنفذ في يوم التداول التالي للإشارة، لا في نفس اليوم.'),
    fills_at_close: t('بعض الأوامر نُفذت بسعر الإغلاق لعدم وجود سعر افتتاح في البيانات.'),
    stops_on_close: t('وقف الخسارة وجني الربح يُفحصان على الإغلاق (لا توجد أسعار خلال اليوم).'),
    whole_shares: t('أسهم كاملة فقط؛ النقد المتبقي لا يُستثمر.'),
    no_liquidity_model: t('لا يوجد نموذج للسيولة: يُفترض أن كل أمر يُنفذ بالكامل.'),
    gaps_present: t('توجد فجوات في البيانات: المؤشرات تبدأ من جديد بعدها، ولا تُنفذ أوامر خلالها.'),
    delisted_present: t('سهم مشطوب ضمن التجربة: بيع بآخر إغلاق قبل الشطب.'),
    data_ended: t('بيانات سهم انتهت قبل نهاية الفترة (السبب غير معروف): بيع بآخر إغلاق متاح.'),
    past_performance: t('نتيجة تاريخية من بياناتك المستوردة، وليست توقعًا ولا نصيحة.'),
  })[l];

export const differenceText = (d: ComparisonDifference) =>
  ({ source: t('مصدر الأسعار'), period: t('الفترة'), price_basis: t('أساس التسعير'), assumptions: t('الافتراضات (رأس المال، الرسوم، التحجيم…)'), instruments: t('الأسهم'), engine: t('إصدار المحرك') })[d];

export const unavailableText = (u: UnavailableIndicator) => {
  const name = { atr: t('متوسط المدى الحقيقي ATR'), stochastic: t('المذبذب العشوائي Stochastic'), high_low_levels: t('الدعم والمقاومة من الأعلى والأدنى'), obv: t('حجم التوازن OBV'), volume_spike: t('طفرة الحجم'), liquidity_filter: t('فلتر السيولة'), mfi: t('مؤشر تدفق الأموال MFI') }[u.key];
  const needs = { high_low: t('يحتاج أسعار الأعلى والأدنى'), volume: t('يحتاج حجم التداول'), high_low_volume: t('يحتاج الأعلى والأدنى وحجم التداول') }[u.needs];
  return { name, needs };
};
