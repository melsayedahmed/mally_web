/**
 * The guide registry: every documented topic, in reading order, and the app
 * routes deliberately left out (with the reason). `npm run docs:check` (and
 * the guide test) compare it with the routes declared in App.tsx and the
 * settings tabs, so a new page without a topic is reported before deployment.
 */
import { type GuideCategory, type GuideCategoryId, type GuideTopic, L, loc } from './types';
import { ACCOUNT_TOPICS } from './topics/account';
import { DAILY_TOPICS } from './topics/daily';
import { FREELANCE_TOPICS } from './topics/freelance';
import { INSIGHT_TOPICS } from './topics/insights';
import { INVEST_TOPICS } from './topics/invest';
import { OBLIGATION_TOPICS } from './topics/obligations';
import { PLANNING_TOPICS } from './topics/planning';
import { START_TOPICS } from './topics/start';

export const GUIDE_CATEGORIES: GuideCategory[] = [
  { id: 'start', title: L('البداية', 'Getting started'), summary: L('الحساب، معالج البداية، ولوحة التحكم.', 'Your account, the setup wizard and the dashboard.') },
  { id: 'daily', title: L('فلوسك اليومية', 'Everyday money'), summary: L('المحافظ والدخل والمصروفات والتحويلات والمعاملات المتكررة.', 'Wallets, income, expenses, transfers and recurring transactions.') },
  { id: 'planning', title: L('التخطيط', 'Planning'), summary: L('الميزانية وتخطيط الدخل ويوم القبض.', 'Budgets, income planning and payday.') },
  { id: 'obligations', title: L('الالتزامات', 'Obligations'), summary: L('السلف والديون والقروض وبطاقات الائتمان والتقسيط والجمعيات.', 'Loans, debts, credit cards, installments and savings associations.') },
  { id: 'invest', title: L('الادخار والاستثمار', 'Saving and investing'), summary: L('الذهب والشهادات والبورصة والسحابات والزكاة.', 'Gold, certificates, stocks, savings clouds and zakat.') },
  { id: 'freelance', title: L('العمل الحر', 'Freelance work'), summary: L('العملاء والمشاريع والمراحل والتحصيل.', 'Clients, projects, stages and collections.') },
  { id: 'insights', title: L('التقارير والمتابعة', 'Reports and follow-up'), summary: L('التقارير الشهرية والسنوية، ورحلتك المالية، والإشعارات.', 'Monthly and annual reports, your financial journey and notifications.') },
  { id: 'account', title: L('الحساب والبيانات', 'Account and data'), summary: L('الإعدادات والأمان والاستيراد والتصدير والخصوصية.', 'Settings, security, import and export, and privacy.') },
];

export const GUIDE_TOPICS: GuideTopic[] = [
  ...START_TOPICS,
  ...DAILY_TOPICS,
  ...PLANNING_TOPICS,
  ...OBLIGATION_TOPICS,
  ...INVEST_TOPICS,
  ...FREELANCE_TOPICS,
  ...INSIGHT_TOPICS,
  ...ACCOUNT_TOPICS,
];

/** App routes the guide does not document, and why. Prefix match when the pattern ends with "/*". */
export const UNDOCUMENTED_ROUTES: { pattern: string; reason: string }[] = [
  { pattern: '/', reason: 'The public landing page (marketing); it links into the guide rather than being a guide topic.' },
  { pattern: '/app/*', reason: 'Alias: /app/<page> forwards to /<page>, which is documented under its own path.' },
  { pattern: '/admin', reason: 'Platform administration — visible to administrator accounts only, not part of the product for users.' },
  { pattern: '/admin/*', reason: 'Platform administration — visible to administrator accounts only, not part of the product for users.' },
  { pattern: '/settings/*', reason: 'The settings shell; each settings tab is covered by its own route (/settings/<tab>).' },
  { pattern: '*', reason: 'The "page not found" fallback.' },
  { pattern: '/guide', reason: 'The guide itself.' },
  { pattern: '/guide/:topicId', reason: 'The guide itself.' },
  { pattern: '/goals', reason: 'Retired savings goals: forwards to the Life Events Planner (/life-events), which is documented.' },
];

const BY_ID = new Map(GUIDE_TOPICS.map((t) => [t.id, t]));
export const topicById = (id: string): GuideTopic | undefined => BY_ID.get(id);
export const topicsIn = (category: GuideCategoryId): GuideTopic[] => GUIDE_TOPICS.filter((t) => t.category === category);
export const categoryById = (id: GuideCategoryId): GuideCategory => GUIDE_CATEGORIES.find((c) => c.id === id)!;

/** Reading order neighbours (for previous / next links). */
export function neighbours(id: string): { prev?: GuideTopic; next?: GuideTopic } {
  const i = GUIDE_TOPICS.findIndex((t) => t.id === id);
  return { prev: GUIDE_TOPICS[i - 1], next: GUIDE_TOPICS[i + 1] };
}

/** Letters that Arabic spells several ways, and diacritics, don't affect a match. */
export function normalizeSearch(s: string): string {
  return s
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Topics matching every word of the query, in the current language, best matches (title hits) first. */
export function searchTopics(query: string): GuideTopic[] {
  const words = normalizeSearch(query).split(' ').filter(Boolean);
  if (!words.length) return [];
  const scored = GUIDE_TOPICS.map((t) => {
    const title = normalizeSearch(loc(t.title));
    const body = normalizeSearch(
      [loc(t.summary), loc(t.purpose), t.keywords ? `${t.keywords.ar} ${t.keywords.en}` : '', ...t.elements.map(loc), ...t.workflows.flatMap((w) => [loc(w.title), ...w.steps.map(loc)])].join(' '),
    );
    if (!words.every((w) => title.includes(w) || body.includes(w))) return null;
    return { t, score: words.filter((w) => title.includes(w)).length };
  }).filter((x): x is { t: GuideTopic; score: number } => x !== null);
  return scored.sort((a, b) => b.score - a.score).map((x) => x.t);
}
