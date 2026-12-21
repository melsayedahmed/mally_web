/**
 * «ملخص السنة»: the year's story the app tells (a few animated screens, like a story), from the account's own
 * records in its own currency. The figures are computed by the API (GET /api/year-review/:year); the persona and
 * «عم فلوس»'s last word are rules on those figures (no AI), here so the web and the tests read the same ones.
 */
import { t } from './i18n';

export interface YearReviewCategory {
  name: string;
  color: string;
  icon: string | null;
  amount: string;
  /** Share of the year's spending, 0–100. */
  share: number;
  count: number;
}

export interface YearReviewPersona {
  key: 'saver' | 'steady' | 'fan' | 'tracker' | 'generous' | 'balanced';
  title: string;
  description: string;
  emoji: string;
}

export interface YearReview {
  year: number;
  currency: string;
  /** Records the year counts (incomes + expenses) and how many open it. */
  transactions: number;
  required: number;
  ready: boolean;
  /** Days with a recorded income or expense, and days with any financial action (the streak's days). */
  recordDays: number;
  activeDays: number;
  /** The longest run of consecutive active days in the year. */
  bestStreak: number;
  income: string;
  expenses: string;
  saved: string;
  /** Saved ÷ income, in percent (null without income); negative when spending passed income. */
  savingsRate: number | null;
  topCategories: YearReviewCategory[];
  /** Twelve months, January first. */
  months: { month: number; income: string; expenses: string }[];
  topMonth: { month: number; expenses: string } | null;
  calmMonth: { month: number; expenses: string } | null;
  topDay: { date: string; amount: string; count: number; category: string | null } | null;
  biggestExpense: { date: string; amount: string; description: string | null; category: string } | null;
  persona: YearReviewPersona;
  /** The year's first and last net-worth snapshots (only when there are two different days). */
  netWorth: { from: { date: string; value: string }; to: { date: string; value: string }; change: string; changePercent: number | null } | null;
  /** Only when the account invested in the year. */
  investing: { goldGrams: string; silverGrams: string; stockBuys: number; dividends: string; certificateReturns: string } | null;
  progress: { xp: number; level: number; levelTitle: string; achievements: number; associationPayouts: number };
  uncle: string;
}

export interface YearPersonaFacts {
  savingsRate: number | null;
  bestStreak: number;
  transactions: number;
  topCategory: { name: string; share: number } | null;
}

/** The account's financial character in the year, the first rule that fits. */
export function yearPersona(f: YearPersonaFacts): YearReviewPersona {
  if (f.savingsRate !== null && f.savingsRate >= 30)
    return { key: 'saver', emoji: '🦉', title: t('المدخر الحكيم'), description: t('وفّرت {0}% من دخلك. ناس قليلة أوي بتعمل كده.', [f.savingsRate.toFixed(0)]) };
  if (f.bestStreak >= 30)
    return { key: 'steady', emoji: '🔥', title: t('صاحب النفس الطويل'), description: t('{0} يوم ورا بعض وانت ماسك فلوسك. ده التزام.', [f.bestStreak]) };
  if (f.topCategory && f.topCategory.share >= 35)
    return { key: 'fan', emoji: '👑', title: t('ملك {0}', [f.topCategory.name]), description: t('{0}% من مصروفك راح على {1}. انت عارف بتحب إيه.', [f.topCategory.share.toFixed(0), f.topCategory.name]) };
  if (f.transactions >= 300)
    return { key: 'tracker', emoji: '📒', title: t('المسجّل الدقيق'), description: t('{0} معاملة في سنة. ولا جنيه بيهرب منك.', [f.transactions]) };
  if (f.savingsRate !== null && f.savingsRate < 0)
    return { key: 'generous', emoji: '💸', title: t('الكريم'), description: t('صرفت أكتر من دخلك السنة دي. الكرم حلو، بس براحة على نفسك.') };
  return { key: 'balanced', emoji: '⚖️', title: t('المتوازن'), description: t('بتصرف بعقل وبتوفّر بهدوء. ماشي صح.') };
}

/** «عم فلوس»'s last word on the year (rules on the savings rate). */
export function yearUncleLine(savingsRate: number | null, year: number): string {
  const next = year + 1;
  if (savingsRate === null) return t('يا ابني سجّل دخلك كمان، علشان السنة الجاية أقولك وفّرت كام بالظبط.');
  if (savingsRate >= 30) return t('يا سلااام! ده انت معلم. كمّل كده و{0} هتبقى أحلى سنة.', [next]);
  if (savingsRate >= 10) return t('مش وحش خالص. لو زوّدت التوفير شوية صغيرين، {0} هتفرق معاك.', [next]);
  if (savingsRate >= 0) return t('عدّيتها على الحرف. في {0} حط هدف توفير من أول الشهر قبل ما تصرف.', [next]);
  return t('السنة دي الفلوس كانت بتجري منك. {0} نبدأها بميزانية ونمسك الدفة سوا.', [next]);
}
