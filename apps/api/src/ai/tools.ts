/**
 * The functions the model may call, and the reading of what it sends.
 *
 * Every declaration takes the user's own words — amounts, dates and names —
 * never an id, a balance, a fee or a user. Whatever the model sends is
 * untrusted: unknown keys are ignored, each value is read and checked here,
 * names are resolved later against the signed-in user's own records, and the
 * final operation is validated again with the app's own Zod schemas.
 */
import { AI_ACTION_TOOLS, AI_QUERY_TOOLS, type AiActionTool, type AiQueryTool, Money, isValidIsoDate } from '@pfm/shared';
import type { AiToolDeclaration } from './provider';

const str = (description: string) => ({ type: 'string', description });
const bool = (description: string) => ({ type: 'boolean', description });
const AMOUNT = str('المبلغ بالأرقام كما ذكره المستخدم بالجنيه المصري، مثل "350" أو "1500.50". لا تخمّن مبلغاً لم يذكره.');
const DATE = str('تاريخ العملية بصيغة YYYY-MM-DD (احسب "امبارح" ونحوها من تاريخ اليوم). اتركه فارغاً لليوم.');
const CURRENCY = str('العملة إن ذكرها المستخدم (التطبيق يدعم الجنيه المصري فقط).');
const WALLET = (role: string) => str(`اسم ${role} كما في قائمة المحافظ. اتركه فارغاً إن لم يذكره المستخدم.`);

const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required });

/** The declarations sent to the model (operations + read-only lookups). */
export const TOOL_DECLARATIONS: AiToolDeclaration[] = [
  {
    name: 'record_expense',
    description: 'جهّز تسجيل مصروف دفعه المستخدم من إحدى محافظه (ليس ببطاقة ائتمان). لا يُنفَّذ إلا بعد تحقق التطبيق.',
    parameters: object(
      {
        amount: AMOUNT,
        currency: CURRENCY,
        category: str('اسم تصنيف المصروف كما في قائمة التصنيفات (مثل أكل، مواصلات).'),
        wallet: WALLET('المحفظة التي دُفع منها'),
        date: DATE,
        description: str('وصف قصير للمصروف إن ذكره المستخدم.'),
        apply_fee: bool('false فقط إن طلب المستخدم صراحةً تسجيله بدون رسوم المحفظة.'),
      },
      ['amount'],
    ),
  },
  {
    name: 'record_income',
    description: 'جهّز تسجيل دخل استلمه المستخدم في إحدى محافظه.',
    parameters: object(
      {
        amount: AMOUNT,
        currency: CURRENCY,
        source: str('مصدر الدخل كما في قائمة مصادر الدخل (مثل مرتب).'),
        wallet: WALLET('المحفظة التي استلم فيها'),
        date: DATE,
        description: str('وصف قصير إن ذكره المستخدم.'),
      },
      ['amount'],
    ),
  },
  {
    name: 'transfer_money',
    description: 'جهّز تحويل مال بين محفظتين للمستخدم (ليس مصروفاً). يتطلب تأكيد المستخدم دائماً.',
    parameters: object(
      {
        amount: AMOUNT,
        currency: CURRENCY,
        from_wallet: WALLET('المحفظة المحوَّل منها'),
        to_wallet: WALLET('المحفظة المحوَّل إليها'),
        date: DATE,
        notes: str('ملاحظة قصيرة إن ذكرها المستخدم.'),
        apply_fee: bool('false فقط إن طلب المستخدم صراحةً التحويل بدون رسوم.'),
      },
      ['amount'],
    ),
  },
  {
    name: 'record_debt',
    description: 'جهّز تسجيل دين جديد على المستخدم (اقترض مالاً من شخص).',
    parameters: object(
      {
        amount: AMOUNT,
        currency: CURRENCY,
        person: str('اسم الشخص أو الجهة التي اقترض منها.'),
        wallet: WALLET('المحفظة التي استلم فيها المبلغ'),
        no_wallet: bool('true إن قال المستخدم إن المال لم يدخل أي محفظة الآن (تسجيل فقط).'),
        date: DATE,
        due_date: str('تاريخ الاستحقاق YYYY-MM-DD إن ذكره.'),
      },
      ['amount'],
    ),
  },
  {
    name: 'record_loan',
    description: 'جهّز تسجيل سلفة أعطاها المستخدم لشخص (أقرضه مالاً).',
    parameters: object(
      {
        amount: AMOUNT,
        currency: CURRENCY,
        person: str('اسم الشخص الذي أخذ السلفة.'),
        wallet: WALLET('المحفظة التي خرج منها المبلغ'),
        no_wallet: bool('true إن قال المستخدم إن المال لم يخرج من أي محفظة الآن (تسجيل فقط).'),
        date: DATE,
        due_date: str('تاريخ الاستحقاق YYYY-MM-DD إن ذكره.'),
      },
      ['amount'],
    ),
  },
  {
    name: 'record_debt_repayment',
    description: 'جهّز تسجيل دفعة سدّدها المستخدم من دين عليه (قسط دين). يتطلب تأكيداً دائماً.',
    parameters: object({ amount: AMOUNT, currency: CURRENCY, person: str('اسم صاحب الدين إن ذكره.'), wallet: WALLET('المحفظة التي دفع منها'), date: DATE }, ['amount']),
  },
  {
    name: 'record_loan_repayment',
    description: 'جهّز تسجيل مبلغ ردّه شخص للمستخدم من سلفة أعطاها له. يتطلب تأكيداً دائماً.',
    parameters: object({ amount: AMOUNT, currency: CURRENCY, person: str('اسم الشخص إن ذكره.'), wallet: WALLET('المحفظة التي استلم فيها'), date: DATE }, ['amount']),
  },
  {
    name: 'record_card_purchase',
    description: 'جهّز تسجيل شراء ببطاقة ائتمان للمستخدم (يُسجَّل على البطاقة، لا يُخصم من محفظة).',
    parameters: object(
      {
        amount: AMOUNT,
        currency: CURRENCY,
        card: str('اسم البطاقة كما في قائمة البطاقات.'),
        category: str('اسم تصنيف المصروف.'),
        date: DATE,
        description: str('وصف قصير إن ذكره.'),
      },
      ['amount'],
    ),
  },
  {
    name: 'record_card_repayment',
    description: 'جهّز سداد مبلغ على بطاقة ائتمان من إحدى محافظ المستخدم. يتطلب تأكيداً دائماً.',
    parameters: object({ amount: AMOUNT, currency: CURRENCY, card: str('اسم البطاقة.'), wallet: WALLET('المحفظة التي يُدفع منها'), date: DATE }, ['amount']),
  },
  {
    name: 'get_wallet_balances',
    description: 'أرصدة محافظ المستخدم الحالية وإجماليها.',
    parameters: object({}),
  },
  {
    name: 'get_spending',
    description: 'إجمالي مصروفات شهر حسب التصنيف (أو تصنيف واحد).',
    parameters: object({ month: str('الشهر بصيغة YYYY-MM؛ اتركه للشهر الحالي.'), category: str('اسم تصنيف واحد إن سأل عنه.') }),
  },
  {
    name: 'get_budget_status',
    description: 'ميزانية شهر: المخطط والمصروف والمتبقي لكل تصنيف له ميزانية.',
    parameters: object({ month: str('الشهر بصيغة YYYY-MM؛ اتركه للشهر الحالي.') }),
  },
  {
    name: 'get_debts_and_loans',
    description: 'الديون المفتوحة على المستخدم والسلف المفتوحة له: المتبقي وتواريخ الاستحقاق (بدون أسماء).',
    parameters: object({}),
  },
  {
    name: 'get_upcoming_obligations',
    description: 'ما يستحق قريباً: مدفوعات بطاقات الائتمان والديون ذات تاريخ استحقاق.',
    parameters: object({ days: str('عدد الأيام القادمة (1 إلى 90)، الافتراضي 30.') }),
  },
];

export const isActionTool = (name: string): name is AiActionTool => (AI_ACTION_TOOLS as readonly string[]).includes(name);
export const isQueryTool = (name: string): name is AiQueryTool => (AI_QUERY_TOOLS as readonly string[]).includes(name);

// ---------------------------------------------------------------- reading untrusted arguments

/** The arguments as a plain object (anything else counts as no arguments). */
export function argsOf(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

const ARABIC_DIGITS = /[٠-٩۰-۹]/g;
export const latinDigits = (s: string) => s.replace(ARABIC_DIGITS, (d) => String((d.charCodeAt(0) & 0xf) % 10));

/** A short text field: trimmed, without control characters; undefined when absent or empty. */
export function text(args: Record<string, unknown>, key: string, max = 200): string | undefined {
  const v = args[key];
  if (typeof v !== 'string') return undefined;
  // eslint-disable-next-line no-control-regex
  const t = v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, max) : undefined;
}

export function flag(args: Record<string, unknown>, key: string): boolean | undefined {
  const v = args[key];
  if (typeof v === 'boolean') return v;
  if (v === 'true') return true;
  if (v === 'false') return false;
  return undefined;
}

export type Read<T> = { ok: true; value: T | undefined } | { ok: false; message: string };

/**
 * An amount: a number or digits (Arabic-Indic digits, thousands separators
 * and currency words are accepted), positive, at most two decimals.
 */
export function amount(args: Record<string, unknown>, key = 'amount'): Read<string> {
  const v = args[key];
  if (v === undefined || v === null || v === '') return { ok: true, value: undefined };
  let s: string;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return { ok: false, message: 'المبلغ غير صالح' };
    s = String(v);
  } else if (typeof v === 'string') {
    s = latinDigits(v)
      .toLowerCase()
      .replace(/[٫]/g, '.')
      .replace(/[٬,،\s]/g, '')
      .replace(/(جنيهات|جنيها|جنيه|جنية|ج\.م|ج|egp|le|pounds?)/g, '');
  } else {
    return { ok: false, message: 'المبلغ غير صالح' };
  }
  if (!/^\d+(\.\d{1,2})?$/.test(s) || !Money.isValid(s) || !Money.of(s).isPositive()) {
    return { ok: false, message: 'اكتب المبلغ بالأرقام (أكبر من صفر، وبحد أقصى قرشين بعد العلامة العشرية)' };
  }
  if (Money.of(s).gt('999999999999')) return { ok: false, message: 'المبلغ كبير جداً' };
  return { ok: true, value: Money.of(s).toString() };
}

/** A date YYYY-MM-DD (Arabic-Indic digits accepted); undefined when absent. */
export function date(args: Record<string, unknown>, key = 'date'): Read<string> {
  const v = args[key];
  if (v === undefined || v === null || v === '') return { ok: true, value: undefined };
  const s = typeof v === 'string' ? latinDigits(v).trim() : '';
  if (!isValidIsoDate(s)) return { ok: false, message: 'التاريخ غير مفهوم — اكتبه بصيغة سنة-شهر-يوم' };
  return { ok: true, value: s };
}

/** Only Egyptian pounds are supported; null when another currency was named. */
export function currencyOk(args: Record<string, unknown>): boolean {
  const c = text(args, 'currency', 40);
  if (!c) return true;
  return /^(egp|le|l\.e|pounds?|جنيه|جنية|جنيهات|ج\.?م|جنيه مصري|مصري)$/i.test(c.trim());
}
