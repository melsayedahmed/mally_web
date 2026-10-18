import {
  Activity,
  ArrowLeftRight,
  Bell,
  Bot,
  Briefcase,
  CalendarClock,
  CandlestickChart,
  CalendarDays,
  ChartColumn,
  ChartLine,
  CreditCard,
  CircleHelp,
  FileSpreadsheet,
  Coins,
  HandCoins,
  HandHeart,
  Landmark,
  LayoutDashboard,
  Megaphone,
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
  Wallet,
} from 'lucide-react';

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
    title: 'نظرة عامة',
    items: [
      { path: '/', label: 'لوحة التحكم', icon: LayoutDashboard, description: 'ملخص الشهر المحدد', usesPeriod: true, ready: true },
      { path: '/ai-assistant', label: 'المساعد الذكي', icon: Bot, description: 'اسأل عن أموالك واحصل على إجابات من أرقامك.', ready: true },
      { path: '/progress', label: 'رحلتي المالية', icon: Trophy, description: 'المستوى والتحديات والإنجازات ولوحة المتصدرين.', ready: true },
      { path: '/current-month', label: 'معاملات الشهر', icon: CalendarDays, description: 'دخل ومصروفات الشهر المحدد مباشرة من قاعدة البيانات.', usesPeriod: true, ready: true },
    ],
  },
  {
    title: 'المعاملات',
    items: [
      { path: '/income', label: 'الدخل', icon: TrendingUp, description: 'تسجيل الدخل حسب المصدر والمحفظة ومتابعته شهرياً.', usesPeriod: true, ready: true },
      { path: '/expenses', label: 'المصروفات', icon: Receipt, description: 'تسجيل المصروفات حسب التصنيف ومقارنتها بالميزانية.', usesPeriod: true, ready: true },
      { path: '/transfers', label: 'التحويلات', icon: ArrowLeftRight, description: 'نقل الأموال بين المحافظ دون احتسابها دخلاً أو مصروفاً.', usesPeriod: true, ready: true },
      { path: '/recurring-transactions', label: 'المعاملات المتكررة', icon: Repeat, description: 'الدخل والمصروفات والتحويلات التي تتكرر في مواعيد ثابتة.', ready: true },
      { path: '/wallets', label: 'المحافظ', icon: Wallet, description: 'أرصدة المحافظ وتفاصيلها وكشف الحساب الشهري.', usesPeriod: true, ready: true },
    ],
  },
  {
    title: 'الالتزامات',
    items: [
      { path: '/loans', label: 'السلف', icon: HandCoins, description: 'الأموال التي أقرضتها للآخرين ومتابعة استردادها.', usesPeriod: true, ready: true },
      { path: '/debts', label: 'الديون', icon: Landmark, description: 'الأموال المقترضة ومتابعة سدادها.', usesPeriod: true, ready: true },
      { path: '/credit-cards', label: 'بطاقات الائتمان', icon: CreditCard, description: 'حدود البطاقات ومشترياتها وكشوفها ومواعيد سدادها.', ready: true },
      { path: '/associations', label: 'الجمعيات', icon: Users, description: 'الجمعيات وأقساطها ودورك في القبض.', usesPeriod: true, ready: true },
    ],
  },
  {
    title: 'الفريلانس',
    items: [
      { path: '/freelance', label: 'الفريلانس', icon: Briefcase, description: 'العملاء والمشاريع ومراحلها والدفعات المستحقة والتحصيل الفعلي.', ready: true },
    ],
  },
  {
    title: 'التخطيط',
    items: [
      { path: '/budget', label: 'الميزانية الشهرية', icon: PiggyBank, description: 'تحديد ميزانية لكل تصنيف ومتابعة الصرف الفعلي.', usesPeriod: true, ready: true },
      { path: '/income-planning', label: 'تخطيط الدخل', icon: Target, description: 'الدخل المتوقع لكل شهر مقارنة بالفعلي.', usesPeriod: true, ready: true },
      { path: '/payday', label: 'تخطيط يوم القبض', icon: CalendarClock, description: 'يوم القبض القادم ومبلغه المتوقع بعد خصم الجمعيات.', ready: true },
    ],
  },
  {
    title: 'الاستثمار',
    items: [
      { path: '/gold', label: 'الذهب', icon: Coins, description: 'شراء وبيع الذهب وقيمته الحالية والربح المحقق وغير المحقق.', ready: true },
      { path: '/investments', label: 'البورصة المصرية', icon: CandlestickChart, description: 'محافظ الأسهم ورأس المال والأرباح المحققة وغير المحققة والتوزيعات — مستقلة عن محافظك افتراضياً.', ready: true },
      { path: '/certificates', label: 'الشهادات البنكية', icon: ScrollText, description: 'الشهادات وعوائدها (شهرية أو ربع سنوية أو نصف سنوية أو سنوية أو في نهاية المدة) ومواعيد استحقاقها.', ready: true },
      { path: '/zakat', label: 'الزكاة', icon: HandHeart, description: 'تقدير زكاة الذهب الاستثماري والشهادات البنكية بشروط وإعدادات واضحة، ومتابعة ما دفعته.', ready: true },
    ],
  },
  {
    title: 'التقارير',
    items: [
      { path: '/reports/monthly', label: 'التقرير الشهري', icon: ChartColumn, description: 'تقرير تفصيلي للشهر المحدد.', usesPeriod: true, ready: true },
      { path: '/reports/annual', label: 'التقرير السنوي', icon: ChartLine, description: 'الدخل والمصروفات لكل شهر خلال السنة.', usesPeriod: true, periodMode: 'year', ready: true },
    ],
  },
];

/** Secondary navigation, pinned to the bottom of the sidebar. */
export const SECONDARY_NAVIGATION: NavGroup = {
  title: 'النظام',
  items: [
    { path: '/notifications', label: 'الإشعارات', icon: Bell, description: 'التذكيرات والتنبيهات الأمنية وإعلانات المنصة.', ready: true },
    { path: '/import-export', label: 'استيراد وتصدير', icon: FileSpreadsheet, description: 'استيراد البيانات من Excel وCSV وتصديرها إلى Excel وCSV وPDF.', ready: true },
    { path: '/settings', label: 'الإعدادات والبيانات', icon: Settings, description: 'التصنيفات والمحافظ ومصادر الدخل والحالات المالية.', ready: true },
    { path: '/help', label: 'دليل الاستخدام', icon: CircleHelp, description: 'شرح كل شاشة وطريقة حساب الأرقام.', ready: true },
  ],
};

/**
 * Platform administration — shown only to accounts whose role is admin. Hiding
 * it is cosmetic: every admin API route checks the role on the server.
 * More specific paths first (the shell matches by prefix).
 */
export const ADMIN_NAVIGATION: NavGroup = {
  title: 'إدارة المنصة',
  items: [
    { path: '/admin/users', label: 'المستخدمون', icon: UserCog, description: 'حسابات المنصة وحالتها ونشاطها.', ready: true },
    { path: '/admin/gamification', label: 'تحليلات التحفيز', icon: Sparkles, description: 'النقاط والتحديات والإنجازات والدوريات ومؤشرات إساءة الاستخدام.', ready: true },
    { path: '/admin/market', label: 'البورصة', icon: CandlestickChart, description: 'البورصات وقائمة الأوراق المالية ومزود الأسعار والمزامنة.', ready: true },
    { path: '/admin/system', label: 'حالة النظام', icon: ServerCog, description: 'المهام المجدولة وقوائم البريد والإشعارات والإعدادات وإصدار قاعدة البيانات.', ready: true },
    { path: '/admin/announcements', label: 'الإعلانات', icon: Megaphone, description: 'إرسال إعلان أو تنبيه صيانة لكل الحسابات النشطة وسجل ما أُرسل.', ready: true },
    { path: '/admin/security', label: 'سجل الأمان', icon: ShieldAlert, description: 'عمليات الدخول والجلسات والطلبات المرفوضة (بدون بيانات حساسة).', ready: true },
    { path: '/admin/analytics', label: 'تحليلات المنصة', icon: Activity, description: 'النشاط الشهري وأموال المستخدمين المسجلة عبر الوقت واستخدام الميزات وسجل النشاط.', ready: true },
    { path: '/admin', label: 'لوحة الإدارة', icon: ShieldCheck, description: 'ما يحتاج انتباهاً والحسابات والأرقام المجمعة وآخر الإجراءات الإدارية.', ready: true },
  ],
};

export const ALL_NAV_ITEMS = [...NAVIGATION, SECONDARY_NAVIGATION, ADMIN_NAVIGATION].flatMap((g) => g.items);

/** The group a page belongs to (breadcrumb in the top bar). */
export function navGroupOf(path: string): string | undefined {
  return [...NAVIGATION, SECONDARY_NAVIGATION, ADMIN_NAVIGATION].find((g) => g.items.some((i) => i.path === path))?.title;
}
