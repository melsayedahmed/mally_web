import {
  Calculator,
  MessageSquareText,
  TicketPercent,
  Activity,
  ArrowLeftRight,
  Bell,
  Bot,
  Building2,
  Briefcase,
  CalendarClock,
  CandlestickChart,
  CalendarDays,
  CalendarRange,
  ChartColumn,
  ChartLine,
  CreditCard,
  CircleHelp,
  FileSpreadsheet,
  FlaskConical,
  Coins,
  HandCoins,
  HandHeart,
  History,
  Landmark,
  LayoutDashboard,
  Megaphone,
  Rocket,
  type LucideIcon,
  PiggyBank,
  Receipt,
  Repeat,
  ScrollText,
  ServerCog,
  Settings,
  Sparkles,
  ShieldAlert,
  ShieldCheck,
  Target,
  TrendingUp,
  Trophy,
  UserCog,
  Users,
  Scale,
  Wallet,
  Crown,
  Gift,
} from 'lucide-react';
import { t } from '@pfm/shared';

/** The signed-in app's home (the dashboard); "/" is the public landing page. Every other page keeps its own path. */
export const APP_HOME = '/app';

export interface NavItem {
  path: string;
  label: string;
  icon: LucideIcon;
  /** What the screen will do — shown on placeholder pages until it is built. */
  description: string;
  /** Screen depends on the shared month/year selector. */
  usesPeriod?: boolean;
  /** `year` shows a year-only selector (annual screens). Defaults to month. */
  periodMode?: 'month' | 'year';
  ready?: boolean;
}

export interface NavGroup {
  title: string;
  items: NavItem[];
}

export const NAVIGATION: NavGroup[] = [
  {
    title: t('نظرة عامة'),
    items: [
      { path: APP_HOME, label: t('لوحة التحكم'), icon: LayoutDashboard, description: t('ملخص الشهر المحدد'), usesPeriod: true, ready: true },
      { path: '/ai-assistant', label: t('المساعد الذكي'), icon: Bot, description: t('اسأل عن أموالك واحصل على إجابات من أرقامك.'), ready: true },
      { path: '/progress', label: t('رحلتي المالية'), icon: Trophy, description: t('المستوى والتحديات والإنجازات ولوحة المتصدرين.'), ready: true },
      { path: '/current-month', label: t('معاملات الشهر'), icon: CalendarDays, description: t('دخل ومصروفات الشهر المحدد مباشرة من قاعدة البيانات.'), usesPeriod: true, ready: true },
    ],
  },
  {
    title: t('المعاملات'),
    items: [
      { path: '/income', label: t('الدخل'), icon: TrendingUp, description: t('تسجيل الدخل حسب المصدر والمحفظة ومتابعته شهرياً.'), usesPeriod: true, ready: true },
      { path: '/expenses', label: t('المصروفات'), icon: Receipt, description: t('تسجيل المصروفات حسب التصنيف ومقارنتها بالميزانية.'), usesPeriod: true, ready: true },
      { path: '/transfers', label: t('التحويلات'), icon: ArrowLeftRight, description: t('نقل الأموال بين المحافظ دون احتسابها دخلاً أو مصروفاً.'), usesPeriod: true, ready: true },
      { path: '/recurring-transactions', label: t('المعاملات المتكررة'), icon: Repeat, description: t('الدخل والمصروفات والتحويلات التي تتكرر في مواعيد ثابتة.'), ready: true },
      { path: '/wallets', label: t('المحافظ'), icon: Wallet, description: t('أرصدة المحافظ وتفاصيلها وكشف الحساب الشهري.'), usesPeriod: true, ready: true },
    ],
  },
  {
    title: t('الالتزامات'),
    items: [
      { path: '/loans', label: t('السلف'), icon: HandCoins, description: t('الأموال التي أقرضتها للآخرين ومتابعة استردادها.'), usesPeriod: true, ready: true },
      { path: '/debts', label: t('الديون'), icon: Landmark, description: t('الأموال المقترضة ومتابعة سدادها.'), usesPeriod: true, ready: true },
      { path: '/credit-cards', label: t('بطاقات الائتمان'), icon: CreditCard, description: t('حدود البطاقات ومشترياتها وكشوفها ومواعيد سدادها.'), ready: true },
      { path: '/associations', label: t('الجمعيات'), icon: Users, description: t('الجمعيات وأقساطها ودورك في القبض.'), usesPeriod: true, ready: true },
    ],
  },
  {
    title: t('الفريلانس'),
    items: [
      { path: '/freelance', label: t('الفريلانس'), icon: Briefcase, description: t('العملاء والمشاريع ومراحلها والدفعات المستحقة والتحصيل الفعلي.'), ready: true },
    ],
  },
  {
    title: t('التخطيط'),
    items: [
      { path: '/budget', label: t('الميزانية الشهرية'), icon: PiggyBank, description: t('تحديد ميزانية لكل تصنيف ومتابعة الصرف الفعلي.'), usesPeriod: true, ready: true },
      { path: '/income-planning', label: t('تخطيط الدخل'), icon: Target, description: t('الدخل المتوقع لكل شهر مقارنة بالفعلي.'), usesPeriod: true, ready: true },
      { path: '/payday', label: t('تخطيط يوم القبض'), icon: CalendarClock, description: t('يوم القبض القادم ومبلغه المتوقع بعد خصم الجمعيات.'), ready: true },
      { path: '/calendar', label: t('التقويم المالي'), icon: CalendarRange, description: t('كل مواعيدك المالية في مكان واحد: الأقساط والجمعيات وعوائد الشهادات والمعاملات المتكررة والمرتب.'), ready: true },
    ],
  },
  {
    title: t('المختبر المالي'),
    items: [
      {
        path: '/life-events',
        label: t('مخطط المناسبات الكبرى'),
        icon: FlaskConical,
        description: t('خطط للزواج أو شقة أو سيارة أو سفر أو مشروع: بنود التكلفة، خطط التمويل ومقارنتها، والتعارض مع دخلك والتزاماتك (Pro).'),
        ready: true,
      },
    ],
  },
  {
    title: t('الاستثمار'),
    items: [
      { path: '/gold', label: t('الذهب والفضة'), icon: Coins, description: t('شراء وبيع الذهب والفضة، كل معدن بأسعاره وقيمته الحالية والربح المحقق وغير المحقق.'), ready: true },
      { path: '/investments', label: t('البورصة المصرية'), icon: CandlestickChart, description: t('محافظ الأسهم ورأس المال والأرباح المحققة وغير المحققة والتوزيعات — مستقلة عن محافظك افتراضياً.'), ready: true },
      { path: '/assets', label: t('الأصول والممتلكات'), icon: Building2, description: t('العقارات والسيارات والمشروعات والممتلكات الثمينة بقيمها التقديرية ونسبة ملكيتك.'), ready: true },
      { path: '/certificates', label: t('الشهادات البنكية'), icon: ScrollText, description: t('الشهادات وعوائدها (شهرية أو ربع سنوية أو نصف سنوية أو سنوية أو في نهاية المدة) ومواعيد استحقاقها.'), ready: true },
      { path: '/zakat', label: t('الزكاة'), icon: HandHeart, description: t('تقدير زكاة الذهب الاستثماري والشهادات البنكية بشروط وإعدادات واضحة، ومتابعة ما دفعته.'), ready: true },
    ],
  },
  {
    title: t('التقارير'),
    items: [
      { path: '/reports/monthly', label: t('التقرير الشهري'), icon: ChartColumn, description: t('تقرير تفصيلي للشهر المحدد.'), usesPeriod: true, ready: true },
      { path: '/reports/annual', label: t('التقرير السنوي'), icon: ChartLine, description: t('الدخل والمصروفات لكل شهر خلال السنة.'), usesPeriod: true, periodMode: 'year', ready: true },
      { path: '/reports/financial', label: t('التقارير المالية الدقيقة'), icon: Scale, description: t('الاستهلاك الفعلي والتدفق النقدي الحقيقي ونسبة الادخار المصححة وتكلفة التمويل.'), usesPeriod: true, ready: true },
      { path: '/reports/liquidity', label: t('صافي السيولة'), icon: Calculator, description: t('المحافظ − (الكريدت + الديون)، والسلف لو عايز تزودها.'), ready: true },
    ],
  },
];

/** Secondary navigation, pinned to the bottom of the sidebar. */
export const SECONDARY_NAVIGATION: NavGroup = {
  title: t('النظام'),
  items: [
    { path: '/notifications', label: t('الإشعارات'), icon: Bell, description: t('التذكيرات والتنبيهات الأمنية وإعلانات المنصة.'), ready: true },
    { path: '/activity', label: t('سجل النشاط'), icon: History, description: t('ما أضفته وعدّلته وحذفته، وتسجيلات الدخول وتغييرات الأمان، الأحدث أولاً.'), ready: true },
    { path: '/subscription', label: t('الاشتراك'), icon: Crown, description: t('خطتك المجانية أو Pro، وحدودها، والاشتراك بالدفع اليدوي.'), ready: true },
    { path: '/referrals', label: t('ادعُ أصدقاءك'), icon: Gift, description: t('رابط إحالتك، ومكافآت شهور Pro، ولوحة المتصدرين.'), ready: true },
    { path: '/updates', label: t('آخر التحديثات'), icon: Rocket, description: t('ما الجديد في التطبيق: الميزات والتحسينات والإصلاحات، الأحدث أولاً.'), ready: true },
    { path: '/import-export', label: t('استيراد وتصدير'), icon: FileSpreadsheet, description: t('استيراد البيانات من Excel وCSV وتصديرها إلى Excel وCSV وPDF.'), ready: true },
    { path: '/settings', label: t('الإعدادات والبيانات'), icon: Settings, description: t('التصنيفات والمحافظ ومصادر الدخل والحالات المالية.'), ready: true },
    { path: '/help', label: t('دليل الاستخدام'), icon: CircleHelp, description: t('شرح كل شاشة وطريقة حساب الأرقام.'), ready: true },
  ],
};

/**
 * Platform administration — shown only to accounts whose role is admin. Hiding
 * it is cosmetic: every admin API route checks the role on the server.
 * More specific paths first (the shell matches by prefix).
 */
export const ADMIN_NAVIGATION: NavGroup = {
  title: t('إدارة المنصة'),
  items: [
    { path: '/admin/users', label: t('إدارة المستخدمين والدعم الفني'), icon: UserCog, description: t('حسابات المنصة وحالتها ونشاطها، وأدوات الدعم الفني لبيانات كل مستخدم.'), ready: true },
    { path: '/admin/gamification', label: t('تحليلات التحفيز'), icon: Sparkles, description: t('النقاط والتحديات والإنجازات والدوريات ومؤشرات إساءة الاستخدام.'), ready: true },
    { path: '/admin/market', label: t('البورصة'), icon: CandlestickChart, description: t('البورصات وقائمة الأوراق المالية ومزود الأسعار والمزامنة.'), ready: true },
    { path: '/admin/sms-templates', label: t('قوالب رسائل البنك'), icon: MessageSquareText, description: t('تعليم التطبيق صيغة رسائل كل بنك عشان يقرأها على الموبايل.'), ready: true },
    { path: '/admin/app-banners', label: t('بانر الأبلكيشن'), icon: TicketPercent, description: t('الإعلان اللي بيظهر في رئيسية الأبلكيشن فوق «أحدث العمليات»: الكلام والألوان ومدة الظهور.'), ready: true },
    { path: '/admin/system', label: t('حالة النظام'), icon: ServerCog, description: t('المهام المجدولة وقوائم البريد والإشعارات والإعدادات وإصدار قاعدة البيانات.'), ready: true },
    { path: '/admin/billing', label: t('الاشتراكات'), icon: Crown, description: t('طلبات الدفع والكوبونات والمشتركون وأسعار الخطط وحدودها.'), ready: true },
    { path: '/admin/updates', label: t('التحديثات'), icon: Rocket, description: t('تُنشر تلقائياً مع كل نشر للتطبيق؛ تعديلها أو إخفاؤها أو كتابة تحديث يدوياً.'), ready: true },
    { path: '/admin/announcements', label: t('الإعلانات'), icon: Megaphone, description: t('إرسال إعلان أو تنبيه صيانة لكل الحسابات النشطة وسجل ما أُرسل.'), ready: true },
    { path: '/admin/security', label: t('سجل الأمان'), icon: ShieldAlert, description: t('عمليات الدخول والجلسات والطلبات المرفوضة (بدون بيانات حساسة).'), ready: true },
    { path: '/admin/analytics', label: t('تحليلات المنصة'), icon: Activity, description: t('النشاط الشهري وأموال المستخدمين المسجلة عبر الوقت واستخدام الميزات وسجل النشاط.'), ready: true },
    { path: '/admin', label: t('لوحة الإدارة'), icon: ShieldCheck, description: t('ما يحتاج انتباهاً والحسابات والأرقام المجمعة وآخر الإجراءات الإدارية.'), ready: true },
  ],
};

export const ALL_NAV_ITEMS = [...NAVIGATION, SECONDARY_NAVIGATION, ADMIN_NAVIGATION].flatMap((g) => g.items);

/** The group a page belongs to (breadcrumb in the top bar). */
export function navGroupOf(path: string): string | undefined {
  return [...NAVIGATION, SECONDARY_NAVIGATION, ADMIN_NAVIGATION].find((g) => g.items.some((i) => i.path === path))?.title;
}
