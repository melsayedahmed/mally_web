/**
 * The landing page's copy. Every claim describes behaviour the app has today
 * and points at the guide topic that documents it (checked by
 * `npm run docs:check`); nothing here promises a price, a certification or a
 * feature the public service doesn't run. Features that depend on the
 * operator's setup (the AI assistant, live market data) are not advertised —
 * the FAQ says plainly how they stand. The Android app is described as
 * "coming soon on Google Play" until its store listing is live: no download
 * link (its releases live in a private repository). Prices and the
 * Free plan's limits are set by the operator, so they are never quoted here.
 */
import type { GuideCategoryId, Localized } from '../guide/types';
import { L } from '../guide/types';

export const HERO = {
  eyebrow: L('إدارة الأموال الشخصية — بالعربي أولاً', 'Personal finance — Arabic first'),
  title: L('كل فلوسك في مكان واحد،', 'All your money in one place,'),
  highlight: L('وكل رقم تقدر تثق فيه.', 'and numbers you can trust.'),
  body: L(
    'مالي يجمع محافظك — بالجنيه أو بالدولار — ودخلك ومصروفاتك وبطاقاتك وأقساطك وذهبك وفضتك واستثماراتك وأصولك، ويحسب كل رصيد من عملياتك أنت. اعرف أين تقف اليوم، وما ينتظر راتبك قبل أن يصل.',
    'Mali brings your wallets — in pounds or dollars — your income, expenses, cards, installments, gold, silver, investments and assets together, and calculates every balance from your own entries. Know where you stand today — and what your salary has to cover before it arrives.',
  ),
  primary: L('ابدأ الآن', 'Get started'),
  secondary: L('اكتشف المميزات', 'Explore the features'),
  guide: L('استكشف دليل الاستخدام', 'Explore the user guide'),
  openApp: L('افتح التطبيق', 'Open the app'),
  notes: [
    L('بدون ربط حساباتك البنكية', 'No bank connection needed'),
    L('عربي وإنجليزي', 'Arabic and English'),
    L('على الكمبيوتر والموبايل', 'On desktop and mobile'),
    L('تطبيق أندرويد قريباً', 'Android app coming soon'),
  ],
};

/**
 * The Android app: the same account and server as the website (sign in with
 * the same email and every figure is the same), not yet on Google Play.
 * Pictures: the app's Play Store screenshots of its demo data (labelled so).
 */
export const MOBILE_APP = {
  eyebrow: L('تطبيق مالي للموبايل', 'The Mali mobile app'),
  badge: L('قريباً على Google Play', 'Coming soon on Google Play'),
  title: L('مالي في جيبك، بنفس حسابك ونفس أرقامك', 'Mali in your pocket — same account, same numbers'),
  body: L(
    'تطبيق أندرويد كامل مبني للموبايل، متصل بنفس الخادم: ادخل ببريدك وكلمة مرورك، وكل ما تسجله من التطبيق يظهر على الموقع فوراً والعكس — لا مزامنة ولا نسخة ثانية من بياناتك.',
    'A full Android app built for the phone, connected to the same server: sign in with your email and password, and everything you record in the app shows on the website at once, and the other way round — no syncing and no second copy of your data.',
  ),
  points: [
    {
      title: L('حساب واحد على الموقع والتطبيق', 'One account on the website and the app'),
      body: L('نفس المحافظ والعمليات والتقارير والخطة (مجانية أو Pro) أينما دخلت.', 'The same wallets, entries, reports and plan (Free or Pro) wherever you sign in.'),
    },
    {
      title: L('إشعارات على موبايلك', 'Notifications on your phone'),
      body: L('مواعيد السداد وعوائد الشهادات وتنبيهات الميزانية تصلك كإشعار حتى والتطبيق مغلق، ويمكنك إيقافها من الإعدادات.', 'Due dates, certificate returns and budget alerts arrive as notifications even when the app is closed, and you can turn them off in settings.'),
    },
    {
      title: L('تحليلات ذكية لأموالك', 'Smart insights into your money'),
      body: L('صافي ثروتك عبر الوقت، ودرجة صحتك المالية، وتوقع آخر الشهر، والمصروفات غير المعتادة — محسوبة من عملياتك أنت.', 'Your net worth over time, a financial health score, a month-end forecast and unusual expenses — calculated from your own entries.'),
    },
    {
      title: L('سريع وآمن', 'Fast and secure'),
      body: L('عربي وإنجليزي، فاتح وداكن، وآخر ما فتحته يبقى مقروءاً بدون إنترنت في نسخة مشفّرة على جهازك تُمسح عند الخروج.', 'Arabic and English, light and dark, and what you last opened stays readable offline in an encrypted copy on your phone, wiped when you sign out.'),
    },
  ],
  shots: [
    { file: 'home', alt: L('الصفحة الرئيسية في تطبيق مالي', 'The home screen of the Mali app') },
    { file: 'cards', alt: L('بطاقات الائتمان في تطبيق مالي', 'Credit cards in the Mali app') },
    { file: 'dark', alt: L('تطبيق مالي في الوضع الداكن', 'The Mali app in dark mode') },
  ],
  note: L('الصور من حساب تجريبي ببيانات توضيحية.', 'Pictures from a demo account with sample data.'),
};

export const MODULES: Localized[] = [
  L('المحافظ', 'Wallets'),
  L('الجنيه والدولار', 'Pounds & dollars'),
  L('الدخل والمصروفات', 'Income & expenses'),
  L('الميزانية', 'Budgets'),
  L('يوم القبض', 'Payday'),
  L('السلف والديون', 'Loans & debts'),
  L('بطاقات الائتمان والتقسيط', 'Cards & installments'),
  L('الجمعيات', 'Associations'),
  L('الذهب والفضة', 'Gold & silver'),
  L('الشهادات البنكية', 'Bank certificates'),
  L('الأصول والممتلكات', 'Assets & property'),
  L('البورصة المصرية', 'EGX stocks'),
  L('ذكاء الاستثمار', 'Investment intelligence'),
  L('سحابات الادخار', 'Savings clouds'),
  L('العمل الحر', 'Freelance'),
  L('الزكاة', 'Zakat'),
  L('التقارير', 'Reports'),
  L('التقويم والمهام', 'Calendar & tasks'),
  L('تطبيق أندرويد', 'Android app'),
];

export const BENEFITS: { title: Localized; body: Localized; topic: string }[] = [
  {
    title: L('أرقام لا تختلف بين شاشة وأخرى', 'Numbers that agree everywhere'),
    body: L(
      'لا يوجد رصيد يُكتب يدوياً: كل رقم يُحسب من عملياتك عند فتح الصفحة، فلوحة التحكم والتقرير الشهري وكشف المحفظة يقولون نفس الشيء دائماً.',
      'No balance is typed in by hand: every figure is calculated from your entries when the page opens, so the dashboard, the monthly report and each wallet statement always say the same thing.',
    ),
    topic: 'dashboard',
  },
  {
    title: L('مصمم لحياتك المالية الحقيقية', 'Built for the money life you actually have'),
    body: L(
      'جمعيات بدورك في القبض، ذهب بعياره ومصنعيته، شهادات بمواعيد عوائدها، أقساط على البطاقة، وفلوس عند الناس — كل ذلك بقواعده الصحيحة.',
      'Savings associations with your payout turn, gold by karat and making charge, certificates with their return dates, card installments, and money people owe you — each with its proper rules.',
    ),
    topic: 'associations',
  },
  {
    title: L('خطط قبل أن يصل الراتب', 'Plan before payday'),
    body: L(
      'اعرف ماذا ينتظر راتبك من أقساط والتزامات قبل وصوله، وضع ميزانية لكل تصنيف مع تنبيهات عند 25% و50% و75% و100%.',
      'See what your salary has to cover before it arrives, and set a budget per category with alerts at 25%, 50%, 75% and 100%.',
    ),
    topic: 'payday',
  },
  {
    title: L('خصوصيتك قاعدة وليست ميزة', 'Privacy as a rule, not a feature'),
    body: L(
      'كل حساب معزول داخل قاعدة البيانات نفسها، والمشرفون لا يرون مبالغك، ولا إعلانات ولا أدوات تتبّع. صدّر بياناتك أو احذف حسابك متى شئت.',
      'Each account is isolated inside the database itself, administrators can’t see your amounts, and there are no ads or trackers. Export your data or delete your account whenever you like.',
    ),
    topic: 'privacy',
  },
];

/**
 * The feature catalogue: one tab per guide category, one card per guide topic.
 * Card titles and descriptions come from the guide registry (so the two never
 * disagree); `title` overrides a topic title that reads too long on a card.
 */
export const FEATURE_CATALOG: { category: GuideCategoryId; label?: Localized; features: { topic: string; title?: Localized }[] }[] = [
  {
    category: 'start',
    label: L('نظرة عامة', 'Overview'),
    features: [{ topic: 'dashboard' }, { topic: 'current-month' }, { topic: 'onboarding' }],
  },
  {
    category: 'daily',
    features: [{ topic: 'wallets' }, { topic: 'income' }, { topic: 'expenses' }, { topic: 'transfers' }, { topic: 'recurring' }],
  },
  {
    category: 'planning',
    features: [{ topic: 'budget' }, { topic: 'income-planning' }, { topic: 'payday' }, { topic: 'calendar' }, { topic: 'life-events' }],
  },
  {
    category: 'obligations',
    features: [
      { topic: 'credit-cards' },
      { topic: 'installments', title: L('التقسيط على البطاقات', 'Card installments') },
      { topic: 'loans' },
      { topic: 'debts' },
      { topic: 'associations' },
    ],
  },
  {
    category: 'invest',
    features: [
      { topic: 'gold' },
      { topic: 'certificates' },
      { topic: 'assets' },
      { topic: 'zakat' },
      { topic: 'investments' },
      { topic: 'investment-intelligence' },
      { topic: 'intelligence-performance' },
      { topic: 'thndr-import' },
      { topic: 'market-data' },
      { topic: 'corporate-actions' },
      { topic: 'subscriptions' },
      { topic: 'clouds' },
      { topic: 'investment-goals' },
    ],
  },
  {
    category: 'freelance',
    features: [
      { topic: 'freelance-overview', title: L('لوحة العمل الحر', 'Freelance overview') },
      { topic: 'freelance-clients' },
      { topic: 'freelance-projects' },
      { topic: 'freelance-payments' },
    ],
  },
  {
    category: 'insights',
    features: [{ topic: 'monthly-report' }, { topic: 'annual-report' }, { topic: 'financial-reports' }, { topic: 'progress' }, { topic: 'notifications' }, { topic: 'activity' }],
  },
  {
    category: 'account',
    features: [
      { topic: 'language-currency' },
      { topic: 'exchange-rates' },
      { topic: 'subscription' },
      { topic: 'ai-clients' },
      { topic: 'referrals' },
      { topic: 'import-export' },
      { topic: 'account-security' },
      { topic: 'master-data', title: L('تصنيفاتك ومصادر دخلك', 'Your categories and income sources') },
    ],
  },
];

/** Who the app is for: real situations, each with the screen that handles it. */
export const USE_CASES: { title: Localized; body: Localized; topic: string; points: Localized[] }[] = [
  {
    title: L('راتب شهري والتزامات ثابتة', 'A monthly salary and fixed commitments'),
    body: L('اعرف قبل يوم القبض كم سيبقى لك بعد الأقساط والإيجار والجمعية.', 'Know before payday what is left after installments, rent and your association.'),
    topic: 'payday',
    points: [L('جدول الراتب والاستقطاعات', 'Salary schedule and deductions'), L('ميزانية لكل تصنيف', 'A budget per category'), L('معاملات متكررة في مواعيدها', 'Recurring entries on their dates')],
  },
  {
    title: L('بطاقة ائتمان ومشتريات بالتقسيط', 'A credit card and installment purchases'),
    body: L('كل بطاقة بحدّها المتاح وكشوفها ومواعيد سدادها، وكل خطة تقسيط بفوائدها وأقساطها المتبقية.', 'Each card with its available limit, statements and due dates; each installment plan with its interest and remaining payments.'),
    topic: 'credit-card-detail',
    points: [L('المستحق ومتى يُسدَّد', 'What is due and when'), L('سداد مبكر وإعادة جدولة', 'Early settlement and rescheduling'), L('لون ومظهر لكل بطاقة', 'A colour and look per card')],
  },
  {
    title: L('ادخار في الذهب والفضة والشهادات', 'Saving in gold, silver and certificates'),
    body: L('الذهب بوزنه وعياره ومصنعيته وقيمته اليوم، والفضة بوزنها وعيارها وسعرها، والشهادات بعوائدها ومواعيد صرفها — والزكاة محسوبة من الذهب والشهادات.', 'Gold by weight, karat, making charge and today’s value; silver by weight, fineness and price; certificates with their returns and payout dates — and zakat worked out from the gold and certificates.'),
    topic: 'gold',
    points: [L('ربح محقق وغير محقق', 'Realised and unrealised profit'), L('تذكير بعوائد الشهادات', 'Certificate return reminders'), L('تقدير الزكاة', 'A zakat estimate')],
  },
  {
    title: L('استثمار في البورصة المصرية', 'Investing on the Egyptian Exchange'),
    body: L('محافظ أسهم بصفقاتها وتوزيعاتها وإجراءاتها المؤسسية، ومتوسط تكلفة وعائد محسوبان بدقة.', 'Stock portfolios with their trades, dividends and corporate actions, and a precisely calculated average cost and return.'),
    topic: 'investments',
    points: [L('استيراد كشف ثاندر', 'Thndr statement import'), L('قياس الأداء مقابل EGX30 والأذون', 'Performance against EGX30 and treasury bills'), L('اكتتابات وحقوق اكتتاب', 'IPOs and subscription rights')],
  },
  {
    title: L('عمل حر وعملاء متعددون', 'Freelance work with several clients'),
    body: L('مشاريع بمراحلها ودفعاتها، والمتفق عليه منفصل عن المحصّل فعلاً، والمتأخر أمامك.', 'Projects with their stages and payments, agreed amounts kept apart from what you collected, and anything overdue in plain sight.'),
    topic: 'freelance-overview',
    points: [L('العملاء والمشاريع', 'Clients and projects'), L('التحصيل الشهري', 'Monthly collections'), L('وسوم للتصنيف', 'Tags to organise')],
  },
  {
    title: L('جمعيات وفلوس بينك وبين الناس', 'Associations and money between you and others'),
    body: L('جمعيتك بقسطها ودورك في القبض، والسلف التي أعطيتها والديون التي عليك — بما رُدّ منها وما تبقى.', 'Your association with its installment and payout turn, the loans you gave and the debts you owe — with what has been repaid and what remains.'),
    topic: 'associations',
    points: [L('ما دفعته وما يتبقى', 'Paid and remaining'), L('قروض بجدول أقساط', 'Loans with a payment schedule'), L('أثر كل سداد على محافظك', 'Each repayment reflected in your wallets')],
  },
];

export const STEPS: { title: Localized; body: Localized }[] = [
  { title: L('أنشئ حسابك', 'Create your account'), body: L('ببريدك ورقم موبايلك وكلمة مرور.', 'With your email, mobile number and a password.') },
  { title: L('جهّز البداية', 'Set up your start'), body: L('معالج من خمس خطوات قصيرة يسجل أرصدتك الحالية ويضبط إشعاراتك، ثم جولة سريعة وقائمة «ابدأ هنا» بخطواتك الأولى.', 'A five-step wizard records your current balances and sets up your notifications, then a quick tour and a “Getting started” list of your first steps.') },
  { title: L('سجّل أو استورد', 'Record or import'), body: L('سجّل عملياتك أولاً بأول، أو استورد بياناتك القديمة من Excel أو CSV.', 'Record your entries as they happen, or bring in your old data from Excel or CSV.') },
  { title: L('تابع وخطط', 'Follow and plan'), body: L('تقارير شهرية وسنوية، وتنبيهات للميزانية والمواعيد، وخطة ليوم القبض، وبحث في كل سجلاتك وسجل لكل ما تغيّر.', 'Monthly and annual reports, budget and due-date alerts, a payday plan, a search across all your records and a log of everything that changed.') },
];

/**
 * Free and Pro, as the app enforces them: Pro lifts the Free plan's limits (counts the operator sets) and adds
 * connecting AI clients through the MCP server; it is paid manually and never renews by itself.
 */
export const PLANS: { id: 'free' | 'pro'; name: Localized; body: Localized; points: Localized[]; topic: string }[] = [
  {
    id: 'free',
    name: L('المجانية', 'Free'),
    body: L('كل أقسام التطبيق، مع حدود على بعض الأعداد تراها في صفحة الاشتراك.', 'Every part of the app, with limits on some counts that you see on the subscription page.'),
    points: [
      L('المحافظ والدخل والمصروفات والتقارير', 'Wallets, income, expenses and reports'),
      L('حدود على عدد المحافظ والعمليات في الشهر والبطاقات وغيرها', 'Limits on how many wallets, entries per month, cards and more'),
      L('بياناتك قابلة للعرض والتصدير دائماً', 'Your data is always viewable and exportable'),
    ],
    topic: 'subscription',
  },
  {
    id: 'pro',
    name: L('Pro', 'Pro'),
    body: L('بلا حدود الخطة المجانية، مع ربط عملاء الذكاء الاصطناعي بحسابك.', 'None of the Free plan’s limits, plus connecting AI clients to your account.'),
    points: [
      L('بلا حد للمحافظ والعمليات والميزانيات والبطاقات والتصدير', 'No limit on wallets, entries, budgets, cards or exports'),
      L('ربط Claude أو ChatGPT أو Cursor أو VS Code بحسابك عبر خادم MCP', 'Connect Claude, ChatGPT, Cursor or VS Code to your account through the MCP server'),
      L('تجربة مجانية مرة واحدة، ودفع يدوي بلا تجديد تلقائي', 'A free trial once, and manual payment with no automatic renewal'),
      L('أو اكسب شهور Pro بدعوة أصدقائك', 'Or earn Pro months by inviting friends'),
    ],
    topic: 'ai-clients',
  },
];

/** The interactive tour on the landing page. */
export const TOUR_TOPICS = ['dashboard', 'expenses', 'budget', 'credit-card-detail', 'gold', 'investments'];

export const TRUST: Localized[] = [
  L('عزل كل حساب داخل قاعدة البيانات (Row Level Security)', 'Each account isolated inside the database (Row Level Security)'),
  L('المشرفون لا يرون مبالغك أو أرصدتك أبداً', 'Administrators never see your amounts or balances'),
  L('كلمات مرور مُجزّأة واتصال مشفّر دائماً', 'Hashed passwords and an always-encrypted connection'),
  L('لا إعلانات ولا أدوات تتبّع من أطراف خارجية', 'No ads and no third-party trackers'),
  L('لا نطلب رقم بطاقتك أو بيانات دخول بنكك', 'We never ask for your card number or online-banking login'),
  L('تصدير بياناتك وحذف حسابك نهائياً من الإعدادات', 'Export your data and permanently delete your account from settings'),
];

export interface FaqItem {
  id: string;
  q: Localized;
  a: Localized;
  /** The guide topic with the full explanation (or the privacy policy for "privacy"). */
  topic?: string;
}

export const FAQ_GROUPS: { id: string; title: Localized; items: FaqItem[] }[] = [
  {
    id: 'start',
    title: L('البداية', 'Getting started'),
    items: [
      {
        id: 'what',
        q: L('ما هو مالي؟', 'What is Mali?'),
        a: L(
          'تطبيق لإدارة أموالك الشخصية: تسجّل فيه دخلك ومصروفاتك ومحافظك والتزاماتك ومدخراتك واستثماراتك، فيحسب أرصدتك ويعرض تقاريرك ويذكّرك بمواعيدك. كل رقم يُحسب من عملياتك أنت، ولا يتصل التطبيق ببنكك.',
          'An app for managing your personal money: you record your income, expenses, wallets, commitments, savings and investments, and it calculates your balances, shows your reports and reminds you of what is due. Every figure is calculated from your own entries, and the app never connects to your bank.',
        ),
        topic: 'dashboard',
      },
      {
        id: 'start',
        q: L('كيف أبدأ؟', 'How do I get started?'),
        a: L(
          'أنشئ حسابك ببريدك ورقم موبايلك وكلمة مرور، ثم يأخذك معالج من ست خطوات: ملفك، وما تريد متابعته، وأرصدتك الحالية، وتفضيلات الإشعارات. بعدها تبدأ بتسجيل عملياتك أو استيرادها.',
          'Create your account with your email, mobile number and a password; a six-step wizard then covers your profile, what you want to track, your current balances and your notification preferences. After that you start recording or importing your entries.',
        ),
        topic: 'onboarding',
      },
      {
        id: 'bank',
        q: L('هل أحتاج إلى ربط حسابي البنكي؟', 'Do I need to connect my bank account?'),
        a: L('لا. تسجّل عملياتك بنفسك أو تستوردها من ملف Excel أو CSV، ولا يطلب التطبيق بيانات دخول بنكك أو رقم بطاقتك.', 'No. You record your entries yourself or import them from an Excel or CSV file; the app never asks for your online-banking login or card number.'),
        topic: 'import-export',
      },
      {
        id: 'price',
        q: L('هل أدفع مقابل استخدام مالي؟', 'Do I pay to use Mali?'),
        a: L(
          'الخطة المجانية تكفي لتبدأ، مع حدود على بعض الأعداد (مثل المحافظ والعمليات في الشهر). خطة Pro اختيارية بلا هذه الحدود، وتضيف ربط عملاء الذكاء الاصطناعي (MCP)، ولها تجربة مجانية مرة واحدة لكل حساب، ويمكنك كسب شهورها بدعوة أصدقائك. الاشتراك بدفع يدوي تراجعه الإدارة، بلا تجديد تلقائي ولا بيانات بطاقة، وإيصال الدفع لا يراه غيرك وغير المشرفين. وإن انتهى Pro لا يُحذف شيء: تبقى بياناتك قابلة للعرض والتصدير.',
          'The Free plan is enough to start, with limits on some counts (such as wallets and entries per month). Pro is optional, without those limits, adds connecting AI clients (MCP), has a free trial once per account, and its months can be earned by inviting friends. You subscribe with a manual payment that the team reviews — no automatic renewal and no card details — and your payment proof is seen only by you and the administrators. If Pro ends, nothing is deleted: your data stays viewable and exportable.',
        ),
        topic: 'subscription',
      },
      {
        id: 'mobile',
        q: L('هل يعمل على الموبايل؟', 'Does it work on my phone?'),
        a: L(
          'نعم. الموقع مصمم للموبايل والكمبيوتر معاً ويمكنك تثبيته على الشاشة الرئيسية من المتصفح، وتطبيق أندرويد مستقل قادم قريباً على Google Play، بنفس حسابك ونفس أرقامك، مع إشعارات على الموبايل وتحليلات ذكية.',
          'Yes. The website is designed for both phones and desktops and you can install it on your home screen from your browser, and a separate Android app is coming soon on Google Play — same account, same numbers — with phone notifications and smart insights.',
        ),
      },
      {
        id: 'language',
        q: L('هل يدعم الإنجليزية والدولار؟', 'Does it support English and the dollar?'),
        a: L(
          'نعم: العربية والإنجليزية، وتختار عملة حسابك من عملات العالم. ويمكن أن تكون كل محفظة أو بطاقة بالجنيه أو بالدولار، برصيدها وعملياتها بعملتها، ولا تُجمع مبالغ عملتين أبداً. التحويل بين عملتين يتم بسعر تختاره أنت أو تحفظه في «أسعار الصرف» — أو بسعر المحفظة ورسومها الخاصة — ويحتفظ كل تحويل بسعره. لا يجلب التطبيق أسعار الصرف من أي مزوّد.',
          'Yes: Arabic and English, and you pick your account currency from the world’s currencies. Each wallet or card can be in pounds or dollars, with its balance and entries in its own currency, and amounts in two currencies are never added together. A transfer between currencies uses a rate you choose or save in “Exchange rates” — or the wallet’s own rate and fee — and each transfer keeps its rate. The app doesn’t fetch exchange rates from any provider.',
        ),
        topic: 'language-currency',
      },
    ],
  },
  {
    id: 'daily',
    title: L('الاستخدام اليومي', 'Everyday use'),
    items: [
      {
        id: 'wallets',
        q: L('كيف تعمل المحافظ والدخل والمصروفات والتحويلات؟', 'How do wallets, income, expenses and transfers work?'),
        a: L(
          'المحفظة هي أي مكان تحتفظ فيه بفلوسك: نقدي أو بنك أو محفظة إلكترونية. كل دخل يدخل محفظة وكل مصروف يخرج من محفظة بتصنيفه، والرصيد يُحسب من هذه الحركات. التحويل ينقل الفلوس بين محافظك دون أن يُحتسب دخلاً أو مصروفاً، مع رسوم حسب قواعد بنكك، والمعاملات المتكررة تُنشأ في مواعيدها.',
          'A wallet is anywhere you keep money: cash, a bank account or an e-wallet. Income goes into a wallet and each expense leaves one with its category, and the balance is calculated from those movements. A transfer moves money between your wallets without counting as income or expense, with fees that follow your bank’s rules, and recurring entries are created on their dates.',
        ),
        topic: 'wallets',
      },
      {
        id: 'cards',
        q: L('كيف تُدار بطاقات الائتمان والتقسيط؟', 'How are credit cards and installments managed?'),
        a: L(
          'لكل بطاقة حدّها ومشترياتها وكشوفها الشهرية ومواعيد سدادها، وترى المستحق والمتاح في أي وقت. والشراء بالتقسيط تسجّله مرة واحدة بفائدته ورسومه، فيحدد التطبيق متى يستحق كل قسط، ثم تسدّد الأقساط أو تعيد جدولتها أو تسدّدها مبكراً.',
          'Each card has its limit, purchases, monthly statements and due dates, and you can see what is due and available at any time. An installment purchase is recorded once with its interest and fees, the app works out when each installment is due, and you pay, reschedule or settle it early.',
        ),
        topic: 'credit-cards',
      },
      {
        id: 'obligations',
        q: L('هل يتابع الجمعيات والسلف والديون؟', 'Does it track associations, loans and debts?'),
        a: L(
          'نعم. الجمعية بقسطها وعدد شهورها ودورك في القبض وما دفعته، والسلف التي أعطيتها والديون والقروض التي عليك — بما فيها القروض البنكية بجدول أقساط وفوائد — مع أثر كل سداد على محافظك.',
          'Yes. An association with its installment, length, your payout turn and what you have paid; the loans you gave and the debts and loans you owe — including bank loans with an installment schedule and interest — with each repayment reflected in your wallets.',
        ),
        topic: 'associations',
      },
      {
        id: 'edit',
        q: L('هل أستطيع تعديل سجلاتي أو حذفها؟', 'Can I edit or delete my records?'),
        a: L(
          'نعم، وتتحدث الأرصدة فوراً. بعض السجلات محمية حتى يبقى تاريخك صحيحاً: صفقات الأسهم وتحصيلات العمل الحر تُعكس أو تُصحَّح بدل تعديلها، والتصنيف أو المحفظة المستخدمة في عمليات تُؤرشف بدل حذفها، ويشرح لك التطبيق ما سيحدث قبل أي حذف مؤثر.',
          'Yes, and balances update immediately. Some records are protected so your history stays right: stock trades and freelance collections are reversed or corrected rather than edited, a category or wallet used by entries is archived rather than deleted, and the app explains what will happen before any deletion with knock-on effects.',
        ),
        topic: 'expenses',
      },
      {
        id: 'reports',
        q: L('هل أستطيع مراجعة تقاريري وتصدير بياناتي؟', 'Can I review my reports and export my data?'),
        a: L(
          'نعم: تقرير شهري بالدخل والمصروفات والسيولة وصافي مركزك، وتقرير سنوي لكل شهور السنة، وتقارير مالية دقيقة بالاستهلاك الفعلي والتدفق النقدي ونسبة الادخار. تصدّر بياناتك إلى Excel وCSV، وتطبع التقرير PDF من المتصفح.',
          'Yes: a monthly report with income, expenses, cash and your net position, an annual report covering every month of the year, and accurate financial reports with actual consumption, cash flow and your savings rate. Export your data to Excel and CSV, and print a report to PDF from your browser.',
        ),
        topic: 'monthly-report',
      },
      {
        id: 'alerts',
        q: L('هل يذكّرني بالمواعيد؟', 'Does it remind me of due dates?'),
        a: L(
          'نعم، داخل التطبيق وبالبريد حسب اختيارك — وكإشعار على موبايلك في تطبيق أندرويد: عوائد الشهادات، ومواعيد سداد البطاقات، وتنبيهات الميزانية عند 25% و50% و75% و100%، وتنبيهات الأمان مثل الدخول من جهاز جديد.',
          'Yes, in the app and by email as you choose — and as a notification on your phone in the Android app: certificate returns, card due dates, budget alerts at 25%, 50%, 75% and 100%, and security alerts such as a sign-in from a new device.',
        ),
        topic: 'notification-settings',
      },
    ],
  },
  {
    id: 'invest',
    title: L('الادخار والاستثمار', 'Saving and investing'),
    items: [
      {
        id: 'gold',
        q: L('كيف أتابع الذهب والفضة والشهادات البنكية؟', 'How do I track gold, silver and bank certificates?'),
        a: L(
          'سجّل كل قطعة ذهب بوزنها وعيارها وتكلفتها، وحدّث سعر اليوم بنفسك، فيحسب التطبيق قيمتها وربحك المحقق وغير المحقق؛ والفضة مثلها بعيارها وسعرها في تبويب خاص بها. والشهادة تسجلها بمبلغها وعائدها ومدتها، فيعرض مواعيد صرف العائد ويذكّرك بها، وتسجّل كل عائد تستلمه كدخل.',
          'Record each gold piece with its weight, karat and cost, and update today’s price yourself; the app calculates its value and your realised and unrealised profit; silver works the same way, by fineness and its own price, in its own tab. A certificate is recorded with its amount, return rate and term; the app shows its payout dates and reminds you, and each return you receive is recorded as income.',
        ),
        topic: 'gold',
      },
      {
        id: 'investments',
        q: L('كيف تعمل الاستثمارات والسحابات؟', 'How do investments and clouds work?'),
        a: L(
          'محافظ الأسهم تسجّل فيها رأس المال والصفقات والأسعار والتوزيعات والإجراءات المؤسسية والاكتتابات — أو تستورد كشف ثاندر كاملاً — فيحسب متوسط التكلفة والأرباح المحققة وغير المحققة، وتعرض صفحات ذكاء الاستثمار المخاطر وقياس الأداء مقابل EGX30 وأذون الخزانة وإحصائيات صفقاتك. السحابة رصيد باسم داخل إحدى محافظك ينمو بعائد سنوي تحدده أنت، مع تقدير يومي وشهري وسنوي. الأسعار تسجّلها بنفسك؛ الخدمة لا تعرض أسعار البورصة اللحظية حالياً.',
          'In a stock portfolio you record capital, trades, prices, dividends, corporate actions and IPO subscriptions — or import a whole Thndr statement — and the app calculates the average cost and realised and unrealised gains, while the Investment Intelligence pages show risk, performance against EGX30 and treasury bills, and your trading statistics. A cloud is a named balance inside one of your wallets that grows at an annual return you set, with daily, monthly and yearly estimates. You record prices yourself; the service doesn’t show live exchange prices at present.',
        ),
        topic: 'clouds',
      },
      {
        id: 'zakat',
        q: L('هل يحسب الزكاة؟', 'Does it work out zakat?'),
        a: L(
          'يقدّر زكاة الذهب الاستثماري والشهادات البنكية بإعدادات واضحة تختارها، ويتابع ما دفعته منها. التقدير للمساعدة ولا يغني عن سؤال أهل العلم.',
          'It estimates zakat on investment gold and bank certificates with clear settings you choose, and tracks what you have paid. The estimate is a help, not a religious ruling.',
        ),
        topic: 'zakat',
      },
      {
        id: 'advice',
        q: L('هل يعطيني نصائح استثمارية؟', 'Does it give investment advice?'),
        a: L(
          'لا. يحسب ويعرض أرقامك وتقديرات واضحة المصدر، لكنه لا يقدم استشارة مالية ولا يتصل بشركات السمسرة.',
          'No. It calculates and shows your figures and clearly labelled estimates, but it gives no financial advice and doesn’t connect to brokers.',
        ),
      },
      {
        id: 'ai',
        q: L('هل يوجد مساعد ذكي؟', 'Is there an AI assistant?'),
        a: L(
          'التطبيق يتضمن مساعداً تسأله عن أموالك بلغتك، لكنه غير مفعّل حالياً في الخدمة العامة. حين يُفعَّل لا يعمل إلا بعد موافقتك، ولا يُرسَل إليه بريدك أو رقمك أو ملاحظاتك، ولا يُنفّذ أي عملية قبل أن تراجعها وتؤكدها.',
          'The app includes an assistant you can ask about your money in your own words, but it isn’t currently enabled on the public service. When it is, it works only after you agree, your email, number and notes are never sent to it, and it runs no operation before you review and confirm it.',
        ),
        topic: 'ai-assistant',
      },
    ],
  },
  {
    id: 'account',
    title: L('الحساب والخصوصية', 'Account and privacy'),
    items: [
      {
        id: 'privacy',
        q: L('هل بياناتي المالية خاصة؟', 'Is my financial data private?'),
        a: L(
          'حسابك معزول عن كل الحسابات الأخرى داخل قاعدة البيانات نفسها، والمشرفون يرون بيانات حسابك، وللدعم الفني أسماء سجلاتك وحالاتها وتواريخها، دون أي مبالغ أو أرصدة، ولا إعلانات ولا أدوات تتبّع. التفاصيل الكاملة، بما فيها المزودون الذين تستخدمهم الخدمة، في سياسة الخصوصية.',
          'Your account is isolated from every other account inside the database itself; administrators see your account details and, for support, your records’ names, statuses and dates — never amounts or balances; and there are no ads or trackers. The full details, including the providers the service uses, are in the privacy policy.',
        ),
        topic: 'privacy',
      },
      {
        id: 'mcp',
        q: L('هل أستطيع استخدام مالي من Claude أو ChatGPT أو تطبيقات الذكاء الاصطناعي؟', 'Can I use Mali from Claude, ChatGPT or other AI apps?'),
        a: L(
          'نعم لمشتركي Pro: اربط Claude أو ChatGPT أو Claude Code أو Cursor أو VS Code بحسابك عبر خادم MCP، بتسجيل الدخول أو برمز وصول من «الإعدادات ← عملاء الذكاء الاصطناعي». يقرأ العميل أرقامك ويجهّز عمليات لا يُحفظ أي منها قبل أن تؤكده، والتجهيز مغلق حتى تسمح به. يصل كل اتصال إلى حسابك وحده، ويمكنك قطعه في أي وقت.',
          'Yes, on Pro: connect Claude, ChatGPT, Claude Code, Cursor or VS Code to your account through the MCP server, by signing in or with an access token from “Settings → AI clients”. The client reads your figures and prepares entries that are never saved until you confirm them, and preparing is off until you allow it. Each connection reaches your account only, and you can disconnect it at any time.',
        ),
        topic: 'ai-clients',
      },
      {
        id: 'password',
        q: L('نسيت كلمة المرور، ماذا أفعل؟', 'I forgot my password — what do I do?'),
        a: L(
          'من شاشة الدخول اضغط «نسيت كلمة المرور؟» واكتب بريدك، فيصلك رابط لتعيين كلمة مرور جديدة. ولتغييرها وأنت داخل حسابك: «الإعدادات ← الحساب».',
          'On the sign-in screen press “Forgot password?” and enter your email; you’ll receive a link to set a new password. To change it while signed in: “Settings → Account”.',
        ),
        topic: 'account-access',
      },
      {
        id: 'delete',
        q: L('كيف أحذف حسابي؟', 'How do I delete my account?'),
        a: L(
          'من «الإعدادات ← الحساب» بكلمة المرور؛ يُحذف الحساب وكل بياناته فوراً ولا يمكن التراجع. صدّر بياناتك أولاً إن أردت نسخة.',
          'From “Settings → Account” with your password; the account and all its data are deleted immediately and can’t be recovered. Export your data first if you want a copy.',
        ),
        topic: 'account-security',
      },
    ],
  },
];

export const FAQ_COUNT = FAQ_GROUPS.reduce((n, g) => n + g.items.length, 0);

/** Every guide topic the landing page links to (checked by `npm run docs:check`). */
export const LANDING_TOPIC_IDS = [
  ...new Set([
    ...BENEFITS.map((b) => b.topic),
    ...FEATURE_CATALOG.flatMap((g) => g.features.map((f) => f.topic)),
    ...USE_CASES.map((u) => u.topic),
    ...PLANS.map((p) => p.topic),
    ...TOUR_TOPICS,
    ...FAQ_GROUPS.flatMap((g) => g.items.flatMap((f) => (f.topic ? [f.topic] : []))),
  ]),
];
