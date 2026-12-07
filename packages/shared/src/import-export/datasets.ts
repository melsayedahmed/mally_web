/**
 * Import / export datasets: the columns of every importable dataset, mapped
 * to the application's real entities. The same definitions drive the
 * downloadable templates, the automatic column mapping, the preview and the
 * export sheets (so an exported Income/Expenses/… sheet can be imported back).
 */

export const IMPORT_DATASETS = [
  'transactions',
  'income',
  'expenses',
  'transfers',
  'gold',
  'certificates',
  'accounts',
  'categories',
  'income_sources',
] as const;
export type ImportDatasetKey = (typeof IMPORT_DATASETS)[number];

/** How a cell is read and validated. */
export type FieldKind =
  | 'date'
  | 'money'
  | 'signedMoney'
  | 'text'
  | 'wallet'
  | 'category'
  | 'incomeSource'
  | 'categoryOrSource'
  | 'txType'
  | 'karat'
  | 'grams'
  | 'rate'
  | 'years'
  | 'walletType'
  | 'payoutFrequency'
  | 'categoryKind'
  | 'sourceType'
  /** An ISO 4217 code (EGP, USD). */
  | 'currency'
  /** An exchange rate (1 BASE = rate QUOTE), up to 6 decimals. */
  | 'exchangeRate';

export interface DatasetField {
  key: string;
  /** Arabic column header used in templates and exports. */
  label: string;
  kind: FieldKind;
  required: boolean;
  /** Header spellings recognised automatically (English / Arabic). Strongest match first. */
  synonyms: string[];
  /** Weaker spellings, used only when no column matches a stronger one. */
  weak?: string[];
  /** What to write in the column. */
  hint: string;
  /** Example values for the template (one per example row). */
  examples: string[];
}

export interface ImportDataset {
  key: ImportDatasetKey;
  label: string;
  description: string;
  /** Sheet names that suggest this dataset. */
  sheetNames: string[];
  fields: DatasetField[];
}

// ---------------------------------------------------------------- reusable fields

const DATE_WORDS = ['date', 'transaction date', 'txn date', 'value date', 'posting date', 'day', 'التاريخ', 'تاريخ العملية', 'تاريخ المعامله', 'اليوم'];
const AMOUNT_WORDS = ['amount', 'value', 'sum', 'total', 'egp', 'المبلغ', 'القيمة', 'قيمه المبلغ', 'الاجمالي'];
const DESCRIPTION_WORDS = ['description', 'details', 'detail', 'desc', 'note', 'memo', 'narration', 'particulars', 'item', 'الوصف', 'البيان', 'التفاصيل', 'ملاحظة'];
const WALLET_WORDS = ['account', 'wallet', 'account name', 'wallet name', 'payment method', 'paid from', 'paid with', 'الحساب', 'المحفظة', 'طريقة الدفع', 'وسيلة الدفع'];

const date = (label = 'التاريخ', hint = 'بصيغة YYYY-MM-DD (مثل 2026-10-01) أو يوم/شهر/سنة (01/10/2026)'): DatasetField => ({
  key: 'date',
  label,
  kind: 'date',
  required: true,
  synonyms: label === 'التاريخ' ? DATE_WORDS : [label, ...DATE_WORDS],
  hint,
  examples: ['2026-10-01', '2026-10-02'],
});
const amount = (examples: string[]): DatasetField => ({
  key: 'amount',
  label: 'المبلغ',
  kind: 'money',
  required: true,
  synonyms: AMOUNT_WORDS,
  hint: 'رقم موجب بحد أقصى منزلتين عشريتين، بدون رمز العملة (مثل 1250.50)',
  examples,
});
const description = (examples: string[]): DatasetField => ({
  key: 'description',
  label: 'الوصف',
  kind: 'text',
  required: false,
  synonyms: DESCRIPTION_WORDS,
  hint: 'اختياري — حتى 200 حرف',
  examples,
});
const notes: DatasetField = {
  key: 'notes',
  label: 'ملاحظات',
  kind: 'text',
  required: false,
  synonyms: ['notes', 'remarks', 'comments', 'comment', 'ملاحظات', 'تعليق'],
  hint: 'اختياري',
  examples: ['', ''],
};
/**
 * The amount's currency: optional, and when given it must be the wallet's
 * (an amount is always in its wallet's currency — the column only guards
 * against a file of another currency).
 */
const currency = (examples: string[]): DatasetField => ({
  key: 'currency',
  label: 'العملة',
  kind: 'currency',
  required: false,
  synonyms: ['currency', 'currency code', 'ccy', 'العملة', 'عملة', 'رمز العملة'],
  hint: 'اختياري — رمز العملة (مثل EGP أو USD)، ويجب أن يطابق عملة المحفظة',
  examples,
});

const wallet = (required: boolean, examples: string[], label = 'المحفظة'): DatasetField => ({
  key: 'wallet',
  label,
  kind: 'wallet',
  required,
  synonyms: label === 'المحفظة' ? WALLET_WORDS : [label, ...WALLET_WORDS],
  hint: required ? 'اسم محفظة موجودة ونشطة في حسابك (مثل كاش)' : 'اختياري — اسم المحفظة التي دُفع منها المبلغ',
  examples,
});

// ---------------------------------------------------------------- datasets

export const DATASETS: Record<ImportDatasetKey, ImportDataset> = {
  transactions: {
    key: 'transactions',
    label: 'المعاملات (دخل ومصروفات)',
    description: 'ملف واحد يجمع الدخل والمصروفات؛ عمود النوع يحدد كل صف.',
    sheetNames: ['transactions', 'المعاملات', 'العمليات', 'الحركات'],
    fields: [
      date(),
      description(['مرتب أكتوبر', 'بقالة الأسبوع']),
      amount(['25000', '1200']),
      {
        key: 'type',
        label: 'النوع',
        kind: 'txType',
        required: false,
        synonyms: ['type', 'transaction type', 'kind', 'direction', 'النوع', 'نوع العملية', 'نوع المعامله'],
        hint: 'دخل أو مصروف (income / expense). إذا تُرك فارغاً: المبلغ السالب مصروف والموجب دخل',
        examples: ['دخل', 'مصروف'],
      },
      {
        key: 'category',
        label: 'التصنيف',
        kind: 'categoryOrSource',
        required: true,
        synonyms: ['category', 'income source', 'source', 'التصنيف', 'الفئه', 'البند', 'مصدر الدخل', 'المصدر'],
        hint: 'للمصروف: تصنيف مصروفات. للدخل: مصدر دخل (مثل مرتب)',
        examples: ['مرتب', 'أكل'],
      },
      wallet(true, ['كاش', 'كاش']),
      notes,
      currency(['EGP', 'EGP']),
    ],
  },
  income: {
    key: 'income',
    label: 'الدخل',
    description: 'عمليات الدخل حسب المصدر والمحفظة.',
    sheetNames: ['income', 'الدخل', 'الايرادات'],
    fields: [
      date(),
      amount(['25000', '3000']),
      {
        key: 'source',
        label: 'مصدر الدخل',
        kind: 'incomeSource',
        required: true,
        synonyms: ['income source', 'source', 'category', 'مصدر الدخل', 'المصدر', 'التصنيف'],
        hint: 'اسم مصدر دخل موجود (مثل مرتب، فريلانس)',
        examples: ['مرتب', 'فريلانس'],
      },
      wallet(true, ['كاش', 'إنستاباي']),
      description(['مرتب أكتوبر', 'مشروع تصميم']),
      notes,
      currency(['EGP', 'EGP']),
    ],
  },
  expenses: {
    key: 'expenses',
    label: 'المصروفات',
    description: 'المصروفات حسب التصنيف والمحفظة.',
    sheetNames: ['expenses', 'المصروفات', 'المصاريف'],
    fields: [
      date(),
      amount(['1200', '85.50']),
      {
        key: 'category',
        label: 'التصنيف',
        kind: 'category',
        required: true,
        synonyms: ['category', 'expense category', 'التصنيف', 'الفئه', 'البند', 'نوع المصروف'],
        hint: 'اسم تصنيف مصروفات موجود (مثل أكل، بنزين)',
        examples: ['أكل', 'قهوة'],
      },
      wallet(true, ['كاش', 'كاش']),
      description(['بقالة الأسبوع', 'قهوة الصباح']),
      notes,
      currency(['EGP', 'EGP']),
    ],
  },
  transfers: {
    key: 'transfers',
    label: 'التحويلات بين المحافظ',
    description: 'نقل أموال بين محفظتين (لا يُحسب دخلاً ولا مصروفاً).',
    sheetNames: ['transfers', 'التحويلات'],
    fields: [
      date(),
      amount(['2000', '500']),
      {
        key: 'from',
        label: 'من محفظة',
        kind: 'wallet',
        required: true,
        synonyms: ['from', 'from account', 'from wallet', 'source account', 'من', 'من محفظه', 'من حساب', 'المحفظه المحول منها'],
        hint: 'اسم المحفظة المحوَّل منها',
        examples: ['كاش', 'إنستاباي'],
      },
      {
        key: 'to',
        label: 'إلى محفظة',
        kind: 'wallet',
        required: true,
        synonyms: ['to', 'to account', 'to wallet', 'destination', 'destination account', 'الي', 'الي محفظه', 'الي حساب', 'المحفظه المحول اليها'],
        hint: 'اسم المحفظة المحوَّل إليها',
        examples: ['إنستاباي', 'كاش'],
      },
      notes,
      {
        key: 'exchangeRate',
        label: 'سعر الصرف',
        kind: 'exchangeRate',
        required: false,
        synonyms: ['exchange rate', 'rate', 'fx rate', 'conversion rate', 'سعر الصرف', 'سعر التحويل'],
        hint: 'للتحويل بين محفظتين بعملتين فقط (مطلوب حينها): 1 دولار = كم جنيه (مثل 48.50)؛ اتركه فارغاً لنفس العملة',
        examples: ['', ''],
      },
      {
        key: 'toAmount',
        label: 'المبلغ المستلم',
        kind: 'money',
        required: false,
        synonyms: ['received amount', 'amount received', 'to amount', 'converted amount', 'المبلغ المستلم', 'المبلغ بعد التحويل'],
        hint: 'اختياري للتحويل بين عملتين: ما وصل للمحفظة المستلمة بعملتها؛ يُحسب من السعر إذا تُرك فارغاً',
        examples: ['', ''],
      },
    ],
  },
  gold: {
    key: 'gold',
    label: 'الذهب',
    description: 'مشتريات الذهب (الوزن وسعر الشراء والعيار).',
    sheetNames: ['gold', 'الذهب', 'دهب'],
    fields: [
      date('تاريخ الشراء'),
      {
        key: 'karat',
        label: 'العيار',
        kind: 'karat',
        required: false,
        synonyms: ['karat', 'carat', 'purity', 'العيار'],
        hint: '24 أو 22 أو 21 أو 18 (الافتراضي 24)',
        examples: ['24', '21'],
      },
      {
        key: 'weightGrams',
        label: 'الوزن بالجرام',
        kind: 'grams',
        required: true,
        synonyms: ['weight', 'grams', 'weight grams', 'weight g', 'gram', 'الوزن', 'الوزن بالجرام', 'جرام', 'عدد الجرامات'],
        hint: 'رقم موجب بحد أقصى 3 منازل عشرية (مثل 5 أو 2.5)',
        examples: ['5', '2.5'],
      },
      {
        key: 'purchasePrice',
        label: 'سعر الشراء',
        kind: 'money',
        required: true,
        synonyms: ['purchase price', 'price', 'cost', 'total paid', 'paid', 'سعر الشراء', 'المبلغ المدفوع', 'التكلفه', 'الثمن'],
        weak: AMOUNT_WORDS,
        hint: 'إجمالي ما دُفع في القطعة',
        examples: ['24500', '11000'],
      },
      {
        key: 'goldPricePerGram',
        label: 'سعر الجرام وقت الشراء',
        kind: 'money',
        required: false,
        synonyms: ['gold price per gram', 'price per gram', 'gram price', 'market price', 'سعر الجرام', 'سعر الجرام وقت الشراء', 'سعر الذهب'],
        hint: 'اختياري — سعر جرام الذهب في السوق وقت الشراء (لحساب المصنعية)',
        examples: ['4700', ''],
      },
      wallet(false, ['', '']),
      description(['سبيكة 5 جرام', 'خاتم']),
      notes,
    ],
  },
  certificates: {
    key: 'certificates',
    label: 'الشهادات البنكية',
    description: 'الشهادات البنكية بعائد شهري أو ربع سنوي أو نصف سنوي أو سنوي أو في نهاية المدة؛ يُحسب جدول العوائد تلقائياً.',
    sheetNames: ['certificates', 'الشهادات', 'شهادات', 'الشهادات البنكيه'],
    fields: [
      {
        key: 'certificateNumber',
        label: 'رقم الشهادة',
        kind: 'text',
        required: true,
        synonyms: ['certificate number', 'certificate no', 'cert no', 'number', 'رقم الشهاده', 'الرقم'],
        hint: 'رقم فريد لكل شهادة',
        examples: ['100245', '100246'],
      },
      {
        key: 'bankName',
        label: 'البنك',
        kind: 'text',
        required: false,
        synonyms: ['bank', 'bank name', 'البنك', 'اسم البنك'],
        hint: 'اختياري',
        examples: ['البنك الأهلي', 'بنك مصر'],
      },
      {
        key: 'principal',
        label: 'قيمة الشهادة',
        kind: 'money',
        required: true,
        synonyms: ['principal', 'certificate amount', 'قيمه الشهاده', 'الاصل', 'مبلغ الشهاده'],
        weak: AMOUNT_WORDS,
        hint: 'المبلغ المستثمر',
        examples: ['100000', '50000'],
      },
      {
        key: 'annualRatePercent',
        label: 'العائد السنوي %',
        kind: 'rate',
        required: true,
        synonyms: ['rate', 'annual rate', 'interest rate', 'return rate', 'العائد السنوي', 'نسبه العائد', 'سعر العائد', 'الفائده', 'العائد'],
        hint: 'النسبة السنوية بدون علامة % (مثل 27 أو 23.5)',
        examples: ['27', '23.5'],
      },
      {
        key: 'maturityDate',
        label: 'تاريخ الاستحقاق',
        kind: 'date',
        required: true,
        synonyms: ['maturity date', 'maturity', 'end date', 'تاريخ الاستحقاق', 'الاستحقاق'],
        hint: 'YYYY-MM-DD',
        examples: ['2029-03-15', '2027-07-01'],
      },
      {
        key: 'durationYears',
        label: 'المدة بالسنوات',
        kind: 'years',
        required: true,
        synonyms: ['duration', 'years', 'term', 'tenor', 'duration years', 'المده', 'المده بالسنوات', 'عدد السنوات'],
        hint: 'عدد صحيح من 1 إلى 30',
        examples: ['3', '1'],
      },
      {
        key: 'payoutFrequency',
        label: 'دورية صرف العائد',
        kind: 'payoutFrequency',
        required: false,
        synonyms: ['payout frequency', 'payment frequency', 'interest frequency', 'frequency', 'payout', 'دوريه صرف العائد', 'دوريه العائد', 'صرف العائد', 'الدوريه'],
        hint: 'شهري، ربع سنوي، نصف سنوي، سنوي، أو في نهاية المدة — ربع سنوي إن تُرك فارغاً',
        examples: ['شهري', 'ربع سنوي'],
      },
      wallet(false, ['', '']),
      notes,
    ],
  },
  accounts: {
    key: 'accounts',
    label: 'المحافظ والحسابات',
    description: 'المحافظ والحسابات البنكية وأرصدتها الافتتاحية.',
    sheetNames: ['accounts', 'wallets', 'المحافظ', 'الحسابات'],
    fields: [
      {
        key: 'name',
        label: 'الاسم',
        kind: 'text',
        required: true,
        synonyms: ['name', 'account name', 'wallet name', 'account', 'wallet', 'الاسم', 'اسم الحساب', 'اسم المحفظه', 'المحفظه', 'الحساب'],
        hint: 'اسم فريد للمحفظة',
        examples: ['البنك الأهلي', 'محفظة فودافون'],
      },
      {
        key: 'type',
        label: 'النوع',
        kind: 'walletType',
        required: true,
        synonyms: ['type', 'account type', 'wallet type', 'النوع', 'نوع الحساب', 'نوع المحفظه'],
        hint: 'نقدي، حساب بنكي، محفظة إلكترونية، بطاقة، أخرى',
        examples: ['حساب بنكي', 'محفظة إلكترونية'],
      },
      {
        key: 'openingBalance',
        label: 'الرصيد الافتتاحي',
        kind: 'signedMoney',
        required: false,
        synonyms: ['opening balance', 'starting balance', 'initial balance', 'balance', 'الرصيد الافتتاحي', 'الرصيد'],
        hint: 'الرصيد في تاريخ البداية (صفر أو أكثر؛ بطاقة الائتمان تُضاف من صفحة البطاقات). الافتراضي 0',
        examples: ['15000', '0'],
      },
      date('تاريخ الرصيد الافتتاحي', 'التاريخ الذي يبدأ منه تتبع المحفظة؛ لا تُسجل عمليات قبله'),
      notes,
      {
        key: 'currency',
        label: 'العملة',
        kind: 'currency',
        required: false,
        synonyms: ['currency', 'currency code', 'ccy', 'العملة', 'عملة', 'رمز العملة'],
        hint: 'اختياري — عملة المحفظة (EGP أو USD). الافتراضي عملة حسابك',
        examples: ['EGP', 'USD'],
      },
    ],
  },
  categories: {
    key: 'categories',
    label: 'تصنيفات المصروفات',
    description: 'تصنيفات المصروفات وميزانيتها الشهرية.',
    sheetNames: ['categories', 'التصنيفات', 'تصنيفات المصروفات'],
    fields: [
      {
        key: 'name',
        label: 'الاسم',
        kind: 'text',
        required: true,
        synonyms: ['name', 'category', 'category name', 'الاسم', 'التصنيف', 'اسم التصنيف'],
        hint: 'اسم فريد للتصنيف',
        examples: ['مواصلات', 'فواتير'],
      },
      {
        key: 'kind',
        label: 'النوع',
        kind: 'categoryKind',
        required: false,
        synonyms: ['kind', 'type', 'النوع'],
        hint: 'أساسي، نمط حياة، التزامات، أخرى (الافتراضي أساسي)',
        examples: ['أساسي', 'التزامات'],
      },
      {
        key: 'monthlyBudget',
        label: 'الميزانية الشهرية',
        kind: 'money',
        required: false,
        synonyms: ['monthly budget', 'budget', 'الميزانيه الشهريه', 'الميزانيه'],
        hint: 'اختياري',
        examples: ['1500', ''],
      },
    ],
  },
  income_sources: {
    key: 'income_sources',
    label: 'مصادر الدخل',
    description: 'مصادر الدخل والدخل الشهري المتوقع منها.',
    sheetNames: ['income sources', 'sources', 'مصادر الدخل'],
    fields: [
      {
        key: 'name',
        label: 'الاسم',
        kind: 'text',
        required: true,
        synonyms: ['name', 'source', 'income source', 'الاسم', 'المصدر', 'مصدر الدخل'],
        hint: 'اسم فريد للمصدر',
        examples: ['إيجار الشقة', 'دروس خصوصية'],
      },
      {
        key: 'type',
        label: 'النوع',
        kind: 'sourceType',
        required: false,
        synonyms: ['type', 'kind', 'النوع'],
        hint: 'مرتب، عمل حر، من الأهل، نشاط تجاري، عائد استثمار، إيجار، أخرى',
        examples: ['إيجار', 'عمل حر'],
      },
      {
        key: 'expectedMonthlyAmount',
        label: 'الدخل الشهري المتوقع',
        kind: 'money',
        required: false,
        synonyms: ['expected monthly amount', 'expected', 'monthly amount', 'الدخل الشهري المتوقع', 'المتوقع'],
        hint: 'اختياري',
        examples: ['4000', ''],
      },
      notes,
    ],
  },
};

/** Datasets an import or template can be made for, in display order. */
export const DATASET_LIST: ImportDataset[] = IMPORT_DATASETS.map((k) => DATASETS[k]);

// ---------------------------------------------------------------- the template's example row

/** Kinds written as numbers in the template (and compared as numbers when the example row is recognised). */
export const NUMERIC_FIELD_KINDS: ReadonlySet<FieldKind> = new Set(['money', 'signedMoney', 'grams', 'rate', 'years', 'karat', 'exchangeRate']);

/**
 * The example row under the template's headers: the first example of every column ('' when it has none), its first
 * text column (description, notes or name) marked "مثال: …" — so the row reads as an example and can never be
 * mistaken for a real record that happens to look like it.
 */
export function templateExampleRow(dataset: ImportDatasetKey): string[] {
  const fields = DATASETS[dataset].fields;
  const marked = fields.findIndex((f) => f.kind === 'text');
  return fields.map((f, i) => {
    const v = f.examples[0] ?? '';
    return i === marked ? (v ? `مثال: ${v}` : 'مثال') : v;
  });
}

/** A template header: the column's label, with " *" when it is required. */
const headerLabel = (h: string) => h.replace(/\s*\*\s*$/, '').replace(/\s+/g, ' ').trim();

/**
 * The template's example row left exactly as it was downloaded: the sheet's headers are a template's own (every
 * column, in order, with or without the required "*") and every cell equals that column's example. Such a row is
 * not data and is never imported; a row the user wrote over (even one cell) is data like any other.
 */
export function isTemplateExampleRow(headers: readonly string[], cells: readonly string[]): boolean {
  const labels = headers.map(headerLabel);
  const dataset = IMPORT_DATASETS.find((k) => {
    const fields = DATASETS[k].fields;
    return fields.length === labels.length && fields.every((f, i) => f.label === labels[i]);
  });
  if (!dataset) return false;
  const example = templateExampleRow(dataset);
  return DATASETS[dataset].fields.every((f, i) => {
    const want = example[i]!.trim();
    const got = (cells[i] ?? '').trim();
    if (want === '' || got === '') return want === got;
    return NUMERIC_FIELD_KINDS.has(f.kind) ? Number(want) === Number(got) : want === got;
  });
}

// ---------------------------------------------------------------- limits

export const IMPORT_LIMITS = {
  /** Bytes. Vercel accepts request bodies up to 4.5 MB. */
  maxFileSize: 4 * 1024 * 1024,
  maxRows: 5000,
  maxColumns: 40,
  maxCellLength: 1000,
} as const;

export const IMPORT_FILE_TYPES = ['xlsx', 'xls', 'csv'] as const;
export type ImportFileType = (typeof IMPORT_FILE_TYPES)[number];

/** File extension → type, or null when not importable. */
export function importFileType(fileName: string): ImportFileType | null {
  const ext = /\.([a-z0-9]+)$/i.exec(fileName.trim())?.[1]?.toLowerCase();
  return (IMPORT_FILE_TYPES as readonly string[]).includes(ext ?? '') ? (ext as ImportFileType) : null;
}
