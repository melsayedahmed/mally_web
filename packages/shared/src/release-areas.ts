/**
 * Arabic release notes without translation: the parts of the app a change
 * touched, named as the app names them (its own Arabic labels). A note
 * without a "بالعربية:" bullet gets an Arabic summary from these — the areas
 * its English text names, else the areas its commit's files belong to — so
 * readers of Arabic never get a raw English commit message. Nothing is
 * invented: no area matched means no Arabic text (the page then shows the
 * English one, marked as such).
 */
import type { AppUpdateCategory } from './updates';

interface Area {
  /** The app's own label for it (the sidebar's, where it has one). */
  ar: string;
  /** Words in an English note that name it. */
  words: RegExp;
  /** Files that belong to it. */
  files: RegExp;
  /** Named only when nothing more specific is. */
  generic?: true;
}

const AREAS: Area[] = [
  { ar: 'إدارة المستخدمين والدعم الفني', words: /\buser management\b|\bsupport tools?\b/i, files: /admin-support|admin\/users|AdminUsers|AdminSupport/i },
  { ar: 'الإعلانات', words: /\bannouncements?\b/i, files: /announcement/i },
  { ar: 'حالة النظام', words: /\bsystem status\b/i, files: /admin-system|AdminSystem/i },
  { ar: 'تحليلات المنصة', words: /\bplatform analytics\b/i, files: /analytics/i },
  { ar: 'آخر التحديثات', words: /\blatest updates\b|\brelease notes\b/i, files: /features\/updates\/|UpdatesPage|updates\.(?:service|routes)|releases?\.service|release-notes|release-areas/i },
  { ar: 'ادعُ أصدقاءك', words: /\breferrals?\b|\binvite friends?\b/i, files: /referral/i },
  { ar: 'الاشتراك', words: /\bsubscriptions?\b|\b(?:free|pro) plans?\b|\bcheckout\b|\bbilling\b/i, files: /billing|SubscriptionPage|SubscriptionApplication/i },
  { ar: 'القائمة الجانبية', words: /\bsidebar\b|\bside menu\b/i, files: /components\/layout\//i },
  { ar: 'الصفحة الرئيسية', words: /\blanding page\b|\bmarketing page\b/i, files: /landing/i },
  { ar: 'سياسة الخصوصية', words: /\bprivacy\b/i, files: /privacy/i },
  { ar: 'تسجيل الدخول والأمان', words: /\bsign[- ]?in\b|\blog[- ]?in\b|\bpasswords?\b|\bpasskeys?\b|\btwo-factor\b|\b2fa\b/i, files: /(?:^|\/)auth[./-]|features\/auth\/|pages\/auth\/|passkey/i },
  { ar: 'المساعد الذكي', words: /\bai assistant\b|\bassistant\b/i, files: /ai-assistant|AiAssistant|ai\.(?:service|routes)/i },
  { ar: 'رحلتي المالية', words: /\bchallenges?\b|\bachievements?\b|\bfinancial journey\b/i, files: /gamification|ProgressPage/i },
  { ar: 'تخطيط الدخل', words: /\bincome planning\b|\bincome plans?\b/i, files: /income-plan|IncomePlanning/i },
  { ar: 'تخطيط يوم القبض', words: /\bpayday\b/i, files: /payday/i },
  { ar: 'معاملات الشهر', words: /\bcurrent month\b/i, files: /CurrentMonth/i },
  { ar: 'المعاملات المتكررة', words: /\brecurring\b/i, files: /recurring/i },
  { ar: 'الدخل', words: /\bincome\b|\bsalar(?:y|ies)\b/i, files: /(?:^|\/)income(?!-plan)|IncomePage|salary/i },
  { ar: 'المصروفات', words: /\bexpenses?\b|\bspending\b/i, files: /expense/i },
  { ar: 'التحويلات', words: /\btransfers?\b/i, files: /transfer/i },
  { ar: 'المحافظ', words: /\bwallets?\b/i, files: /wallet/i },
  { ar: 'السلف', words: /\bloans?\b/i, files: /loan/i },
  { ar: 'الديون', words: /\bdebts?\b/i, files: /debt/i },
  { ar: 'بطاقات الائتمان', words: /\bcredit cards?\b/i, files: /credit-card|CreditCard/i },
  { ar: 'الجمعيات', words: /\bassociations?\b/i, files: /association/i },
  { ar: 'الفريلانس', words: /\bfreelanc\w*/i, files: /freelance/i },
  { ar: 'الميزانية الشهرية', words: /\bbudgets?\b/i, files: /budget/i },
  { ar: 'الذهب والفضة', words: /\bgold\b|\bsilver\b/i, files: /gold|silver/i },
  { ar: 'البورصة المصرية', words: /\bstocks?\b|\bstock market\b|\bstock exchange\b|\binvestments?\b/i, files: /investment|stock|market/i },
  { ar: 'الأصول والممتلكات', words: /\bassets?\b|\bpropert(?:y|ies)\b/i, files: /features\/assets\/|AssetsPage|assets\.(?:service|routes|ts$)|_assets\b/i },
  { ar: 'الشهادات البنكية', words: /\bcertificates?\b/i, files: /certificate/i },
  { ar: 'الزكاة', words: /\bzakat\b/i, files: /zakat/i },
  { ar: 'التقرير الشهري', words: /\bmonthly reports?\b/i, files: /monthly-report|MonthlyReport/i },
  { ar: 'التقرير السنوي', words: /\b(?:annual|yearly) reports?\b/i, files: /annual-report|AnnualReport/i },
  { ar: 'الإشعارات', words: /\bnotifications?\b|\breminders?\b/i, files: /notification|reminder|(?:^|\/)push[./-]/i },
  { ar: 'استيراد وتصدير', words: /\bimports?\b|\bexports?\b/i, files: /import-export|ImportExport/i },
  { ar: 'الإعدادات والبيانات', words: /\bsettings\b|\bpreferences\b/i, files: /features\/settings\/|SettingsPage|account-settings/i },
  { ar: 'دليل الاستخدام', words: /\buser guide\b|\bguide\b/i, files: /GuidePage|HelpPage/i },
  { ar: 'لوحة التحكم', words: /(?<!admin )\bdashboard\b/i, files: /DashboardPage|features\/dashboard\/|dashboard\.service|dashboard-overview/i },
  { ar: 'لوحة الإدارة', words: /\badmin(?:istrators?|s)?\b/i, files: /(?:pages|features)\/admin\/|routes\/admin|services\/admin/i, generic: true },
];

/** Files that say nothing about which part of the app changed. */
const NOT_AN_AREA = /(?:^|\/)(?:test|tests|docs|scripts)\/|\.test\.|guide\/(?:shots|topics|reviewed|screenshots)|\/i18n\/|migrations\/index|package(?:-lock)?\.json$|\.md$/i;

const MAX_AREAS = 3;

/** Generic areas only when nothing more specific was found. */
const specific = (found: Area[]) => (found.some((a) => !a.generic) ? found.filter((a) => !a.generic) : found);

/** The areas a note's English text names, in the order it names them. */
function areasInText(text: string): Area[] {
  return specific(
    AREAS.map((a) => ({ a, at: text.search(a.words) }))
      .filter((x) => x.at >= 0)
      .sort((x, y) => x.at - y.at)
      .map((x) => x.a),
  );
}

/** The areas a commit's files belong to, the most-changed first. */
function areasInFiles(files: readonly string[]): Area[] {
  const counts = new Map<Area, number>();
  for (const f of files) {
    if (NOT_AN_AREA.test(f)) continue;
    for (const a of AREAS) if (a.files.test(f)) counts.set(a, (counts.get(a) ?? 0) + 1);
  }
  return specific([...counts].sort((x, y) => y[1] - x[1]).map(([a]) => a));
}

/** «أ»، «ب» و«ج» */
function list(names: string[]): string {
  const q = names.map((n) => `«${n}»`);
  return q.length === 1 ? q[0]! : `${q.slice(0, -1).join('، ')} و${q[q.length - 1]}`;
}

const TITLE: Record<AppUpdateCategory, string> = {
  feature: 'جديد في {0}',
  improvement: 'تحسينات في {0}',
  fix: 'إصلاحات في {0}',
  security: 'تحسينات الأمان في {0}',
  financial: 'تحديثات مالية في {0}',
};
const BODY: Record<AppUpdateCategory, string> = {
  feature: 'يضيف هذا الإصدار جديداً في {0}.',
  improvement: 'يشمل هذا الإصدار تحسينات في {0}.',
  fix: 'يشمل هذا الإصدار إصلاحات في {0}.',
  security: 'يشمل هذا الإصدار تحسينات للأمان في {0}.',
  financial: 'يشمل هذا الإصدار تحديثات على الحسابات المالية في {0}.',
};
const ALSO = 'وتشمل التغييرات أيضاً {0}.';

/**
 * An Arabic title and description for a note that has none: what kind of
 * change it is and where — the areas its title names, else its description,
 * else its commit's files — and the other areas its files touched. Null
 * when no area is found.
 */
export function arabicSummary(note: { title: string; body: string; category: AppUpdateCategory }, files: readonly string[] = []): { titleAr: string; bodyAr: string } | null {
  const inFiles = areasInFiles(files);
  const found = [areasInText(note.title), areasInText(note.body), inFiles].find((x) => x.length);
  if (!found) return null;
  // Named by the text: those (up to three); found from the files only: the most-changed, the others "also".
  const named = found === inFiles ? found.slice(0, 1) : found.slice(0, MAX_AREAS);
  // The title names as many as fit in 80 characters (at least one); the description names them all.
  const title = (n: number) => TITLE[note.category].replace('{0}', list(named.slice(0, n).map((a) => a.ar)));
  let n = named.length;
  while (n > 1 && title(n).length > 80) n--;
  const also = inFiles.filter((a) => !named.includes(a)).slice(0, MAX_AREAS);
  const body = BODY[note.category].replace('{0}', list(named.map((a) => a.ar)));
  return { titleAr: title(n), bodyAr: also.length ? `${body} ${ALSO.replace('{0}', list(also.map((a) => a.ar)))}` : body };
}
