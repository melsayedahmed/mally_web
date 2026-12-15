/**
 * «عم فلوس»: a few minutes after each expense you record, a short, blunt comment on it as a notification, in the
 * tone you choose. Written by rules, not AI: the most telling thing about the expense (over the category's budget,
 * close to it, late at night, a big share of the month's income, many expenses today, the month over its income…)
 * picks a message from our own bank, filled with your real figures. Nothing leaves the server. Off until you turn
 * it on.
 */
import { z } from 'zod';
import { t } from './i18n';
import { FinanceDecimal } from './money';

export const UNCLE_MONEY_TONES = ['gentle', 'honest', 'ruthless'] as const;
export type UncleMoneyTone = (typeof UNCLE_MONEY_TONES)[number];

export const UNCLE_MONEY_TONE_LABELS: Record<UncleMoneyTone, string> = {
  gentle: t('بلطف'),
  honest: t('بصراحة'),
  ruthless: t('من غير رحمة'),
};

/** How long after the expense is recorded the comment comes. */
export const UNCLE_MONEY_DELAY_MINUTES = 3;
/** At most this many comments a day, so it never floods you. */
export const UNCLE_MONEY_DAILY_CAP = 10;

/** What a comment can look like (fixed examples for the settings; the real ones use your figures). */
export const UNCLE_MONEY_EXAMPLES: Record<UncleMoneyTone, string> = {
  gentle: t('دفعت 350 ج.م الساعة 2 بالليل. مش مشكلة مرة، بس خلّي بالك إن السهر بيغلّي الحاجات. بكرة يوم جديد.'),
  honest: t('350 ج.م الساعة 2 بالليل؟ ده مش احتياج، ده سهر. لو كنت استنيت للصبح كنت هتدفعهم؟'),
  ruthless: t('الساعة 2 بالليل والناس نايمة إلا محفظتك. 350 ج.م على حاجة مش لازمة، وآخر الشهر هتشتكي إن المرتب مش مكفّي. اقفل الموبايل ونام.'),
};

export interface UncleMoneySettings {
  enabled: boolean;
  tone: UncleMoneyTone;
  delayMinutes: number;
  dailyCap: number;
  /** Comments sent today. */
  sentToday: number;
}

export const uncleMoneyUpdateSchema = z
  .object({
    enabled: z.boolean(),
    tone: z.enum(UNCLE_MONEY_TONES, { error: t('اختار أسلوب الرد') }),
  })
  .partial();
export type UncleMoneyUpdate = z.input<typeof uncleMoneyUpdateSchema>;

// ---------------------------------------------------------------- the comment

/** One expense and its month, as the server reads them (amounts in the expense's currency). */
export interface UncleMoneyFacts {
  amount: number;
  /** "ج.م" for the pound, else the ISO code. */
  currency: string;
  /** Hour of the day it was recorded (0–23, local). */
  hour: number;
  category: string;
  monthSpent: number;
  monthIncome: number;
  categoryMonthSpent: number;
  categoryBudget: number | null;
  expensesToday: number;
  daysLeftInMonth: number;
}

/** Which thing about the expense the comment is about, most telling first. */
export type UncleMoneyAngle = 'over_budget' | 'near_budget' | 'late_night' | 'big_share' | 'many_today' | 'month_over_income' | 'plain';

export function uncleMoneyAngle(f: UncleMoneyFacts): UncleMoneyAngle {
  if (f.categoryBudget !== null && f.categoryBudget > 0 && f.categoryMonthSpent > f.categoryBudget) return 'over_budget';
  if (f.categoryBudget !== null && f.categoryBudget > 0 && f.categoryMonthSpent >= f.categoryBudget * 0.8) return 'near_budget';
  if (f.hour < 5) return 'late_night';
  if (f.monthIncome > 0 && f.amount >= f.monthIncome * 0.1) return 'big_share';
  if (f.expensesToday >= 5) return 'many_today';
  if (f.monthIncome > 0 && f.monthSpent > f.monthIncome) return 'month_over_income';
  return 'plain';
}

const whole = (v: number) => new FinanceDecimal(v).toDecimalPlaces(0, FinanceDecimal.ROUND_HALF_UP).toNumber();
const money = (v: number, currency: string) => `${whole(v).toLocaleString('en-US')} ${currency}`;
const hourText = (h: number) => (h === 0 ? '12' : String(h > 12 ? h - 12 : h));

/** {a} amount, {c} category, {h} hour, {s} category spent this month, {b} its budget, {o} over by, {r} what's left of it, {p} % of the month's income, {n} expenses today, {m} month spent, {i} month income, {d} days left. */
const BANK: Record<UncleMoneyAngle, Record<UncleMoneyTone, readonly string[]>> = {
  over_budget: {
    gentle: [
      'ميزانية «{c}» خلصت وزادت {o}. ولا يهمك، بس الأيام الجاية خفّف عليها شوية.',
      'كده «{c}» عدّت ميزانيتها بـ {o}. حاول اللي فاضل من الشهر تمشيها على الضيق.',
    ],
    honest: [
      '«{c}» عدّت ميزانيتها بـ {o}. الميزانية دي إنت اللي حاططها، فاكر؟',
      '{a} كمان على «{c}»، والميزانية ({b}) خلصت من بدري. إيه الخطة؟',
    ],
    ruthless: [
      'ميزانية «{c}» كانت {b}، وإنت عديتها بـ {o}. الميزانية دي كانت ديكور؟',
      '«{c}» عدّت ميزانيتها بـ {o} وفاضل {d} يوم. هتعمل إيه، تاكل الميزانية بتاعة الشهر الجاي؟',
    ],
  },
  near_budget: {
    gentle: [
      'صرفت {s} من ميزانية «{c}» ({b}). فاضل {r}، خلّي بالك منها.',
      'قربت تخلّص ميزانية «{c}»: فاضل {r} بس و{d} يوم في الشهر.',
    ],
    honest: [
      'فاضل {r} بس في ميزانية «{c}» و{d} يوم. الحسبة مش هتظبط بالشكل ده.',
      '{a} على «{c}» وكده فاضل {r} من ميزانيتها. استهدى بالله.',
    ],
    ruthless: [
      'ميزانية «{c}» بتطلع في الروح: فاضل {r} و{d} يوم. استمر كده وهتعدّيها قبل آخر الأسبوع.',
      'فاضل {r} في «{c}». مبروك، قرّبت تكسر الرقم القياسي بتاعك.',
    ],
  },
  late_night: {
    gentle: [
      'دفعت {a} الساعة {h} بالليل. مش مشكلة مرة، بس السهر بيغلّي الحاجات. بكرة يوم جديد.',
      '{a} الساعة {h} بالليل. يمكن كانت تستنى للصبح؟ نام كويس.',
    ],
    honest: [
      '{a} الساعة {h} بالليل؟ ده مش احتياج، ده سهر. لو كنت استنيت للصبح كنت هتدفعهم؟',
      'الساعة {h} بالليل و{a} على «{c}». قرارات الليل غالية.',
    ],
    ruthless: [
      'الساعة {h} بالليل والناس نايمة إلا محفظتك. {a} على «{c}»، وآخر الشهر هتشتكي إن المرتب مش مكفّي. اقفل الموبايل ونام.',
      '{a} الساعة {h} بالليل؟ الفلوس اللي بتطير بالليل مش بترجع الصبح.',
    ],
  },
  big_share: {
    gentle: [
      '{a} دي حوالي {p}% من دخلك الشهر ده. اتأكد إنها كانت تستاهل.',
      'مصروف كبير: {a} على «{c}». خد بالك من اللي فاضل في الشهر.',
    ],
    honest: [
      '{a} مرة واحدة، يعني {p}% من دخل الشهر. كانت محسوبة ولا جت كده؟',
      '{p}% من دخلك راحت على «{c}» في دفعة واحدة. ده رقم كبير.',
    ],
    ruthless: [
      '{a} في ضربة واحدة؟ ده {p}% من دخلك. إنت بتصرف ولا بتوزّع؟',
      '{p}% من الدخل في مصروف واحد على «{c}». الشهر لسه فيه {d} يوم، ربنا معاك.',
    ],
  },
  many_today: {
    gentle: [
      'ده المصروف رقم {n} النهارده. يمكن يوم مزحوم، بس خد بالك.',
      '{n} مصروفات النهارده لحد دلوقتي. خلّي اللي جاي على الضيق.',
    ],
    honest: [
      'المصروف رقم {n} النهارده. الحاجات الصغيرة بتعمل رقم كبير.',
      '{n} مصروفات في يوم واحد. محفظتك محتاجة إجازة.',
    ],
    ruthless: [
      'المصروف رقم {n} النهارده! إنت بتصرف ولا بتجرّب الزراير؟',
      '{n} مصروفات في يوم واحد. لو الصرف رياضة كنت خدت دهبية.',
    ],
  },
  month_over_income: {
    gentle: [
      'مصروفات الشهر ({m}) عدّت دخله ({i}). حاول توقف اللي مش ضروري.',
      'الشهر ده صرفت أكتر من اللي دخل. خلّي الأيام الجاية أهدى.',
    ],
    honest: [
      'صرفت {m} والدخل {i}. الفرق ده جاي منين؟',
      'الشهر ده المصروف عدّى الدخل، و{a} كمان على «{c}».',
    ],
    ruthless: [
      'صرفت {m} ودخلك {i}. إنت بتصرف من جيب مين بالظبط؟',
      'المصروف عدّى الدخل وإنت لسه بتدفع {a} على «{c}». جميل.',
    ],
  },
  plain: {
    gentle: [
      '{a} على «{c}». كده صرفت {s} عليها الشهر ده.',
      'اتسجل {a} على «{c}». خلّي عينك على الشهر، فاضل {d} يوم.',
    ],
    honest: [
      '{a} على «{c}» وكده بقوا {s} الشهر ده. كانت محتاجها فعلاً؟',
      '«{c}» خدت {s} لحد دلوقتي الشهر ده. فكّر قبل اللي بعدها.',
    ],
    ruthless: [
      '{a} على «{c}»، وكده {s} الشهر ده. الفلوس مش بتنزل من السما.',
      'كمان {a} على «{c}». استمر كده وآخر الشهر هتعدّ الفكة.',
    ],
  },
};

/**
 * The comment on one expense in the chosen tone: the most telling angle, one of its messages (`seed`, e.g. the
 * expense's id, picks which, so the same expense always gets the same one), filled with the figures.
 */
export function uncleMoneyComment(f: UncleMoneyFacts, tone: UncleMoneyTone, seed: number): string {
  const angle = uncleMoneyAngle(f);
  const options = BANK[angle][tone];
  const template = options[Math.abs(Math.trunc(seed)) % options.length]!;
  const c = f.currency;
  const values: Record<string, string> = {
    a: money(f.amount, c),
    c: f.category,
    h: hourText(f.hour),
    s: money(f.categoryMonthSpent, c),
    b: f.categoryBudget === null ? '' : money(f.categoryBudget, c),
    o: f.categoryBudget === null ? '' : money(f.categoryMonthSpent - f.categoryBudget, c),
    r: f.categoryBudget === null ? '' : money(Math.max(0, f.categoryBudget - f.categoryMonthSpent), c),
    p: f.monthIncome > 0 ? String(whole(new FinanceDecimal(f.amount).dividedBy(f.monthIncome).times(100).toNumber())) : '0',
    n: String(f.expensesToday),
    m: money(f.monthSpent, c),
    i: money(f.monthIncome, c),
    d: String(f.daysLeftInMonth),
  };
  return template.replace(/\{([a-z])\}/g, (_, k: string) => values[k] ?? '');
}
