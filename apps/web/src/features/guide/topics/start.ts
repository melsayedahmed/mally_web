import { type GuideTopic, L } from '../types';

export const START_TOPICS: GuideTopic[] = [
  {
    id: 'account-access',
    category: 'start',
    routes: ['/register', '/login', '/forgot-password', '/reset-password', '/verify-email'],
    title: L('إنشاء الحساب وتسجيل الدخول', 'Creating an account and signing in'),
    summary: L('حساب شخصي واحد بالبريد ورقم الموبايل وكلمة مرور، مع استعادة آمنة لكلمة المرور.', 'One personal account with your email, mobile number and a password, with safe password recovery.'),
    purpose: L(
      'كل ما تسجله في مالي يعيش داخل حسابك وحده. تبدأ بإنشاء حساب، ثم تدخل به من أي جهاز. إن نسيت كلمة المرور تستعيدها برابط يصل إلى بريدك.',
      'Everything you record in Mali lives inside your own account. You start by creating one, then sign in from any device. If you forget your password, you reset it with a link sent to your email.',
    ),
    elements: [
      L('نموذج التسجيل: البريد الإلكتروني ورقم الموبايل وكلمة المرور وتأكيدها، مع قواعد كلمة المرور ظاهرة أثناء الكتابة.', 'The sign-up form: email, mobile number, password and its confirmation, with the password rules shown as you type.'),
      L('رابط «سياسة الخصوصية» أسفل كل شاشة دخول، وتنبيه بها تحت زر إنشاء الحساب.', 'A “Privacy policy” link under every sign-in screen, and a notice about it under the create-account button.'),
      L('مبدّل اللغة (العربية / English) قبل الدخول.', 'A language switch (العربية / English) before you sign in.'),
      L('عند التسجيل من رابط دعوة صديق تظهر رسالة تذكّرك بتأكيد بريدك لتُحتسب الدعوة.', 'When you sign up from a friend’s invite link, a note reminds you to confirm your email so the invite counts.'),
    ],
    workflows: [
      {
        title: L('إنشاء حساب', 'Create an account'),
        steps: [
          L('افتح «إنشاء حساب جديد» واكتب بريدك ورقم موبايلك.', 'Open “Create a new account” and enter your email and mobile number.'),
          L('اختر كلمة مرور من 8 أحرف على الأقل فيها حرف ورقم، ثم أكّدها.', 'Choose a password of at least 8 characters with a letter and a digit, then confirm it.'),
          L('اضغط «إنشاء الحساب» — ستنتقل مباشرة إلى معالج البداية.', 'Press “Create account” — you go straight to the setup wizard.'),
        ],
      },
      {
        title: L('استعادة كلمة المرور', 'Reset a forgotten password'),
        steps: [
          L('من شاشة الدخول اضغط «نسيت كلمة المرور؟» واكتب بريدك.', 'On the sign-in screen press “Forgot password?” and enter your email.'),
          L('افتح الرابط الذي يصلك خلال دقائق (صالح لمدة ساعة ولمرة واحدة).', 'Open the link you receive within minutes (valid for one hour, once).'),
          L('اختر كلمة مرور جديدة؛ يُسجَّل الخروج من كل أجهزتك الأخرى.', 'Choose a new password; every other device is signed out.'),
        ],
      },
    ],
    rules: [
      L('البريد ورقم الموبايل لا يتكرران بين حسابين.', 'An email or mobile number can belong to one account only.'),
      L('محاولات الدخول وطلبات الاستعادة المتكررة تُحدّ مؤقتاً لحماية الحساب.', 'Repeated sign-in attempts and reset requests are temporarily limited to protect the account.'),
      L('رسالة الاستعادة واحدة سواء كان البريد مسجلاً أم لا، فلا يكشف أحد حساباتك.', 'The reset answer is the same whether or not the email is registered, so nobody can probe for accounts.'),
    ],
    cautions: [
      L('لا يوجد تحقق بخطوتين حالياً: استخدم كلمة مرور قوية لا تستخدمها في مكان آخر.', 'There is no two-step verification yet: use a strong password you don’t use anywhere else.'),
    ],
    related: ['onboarding', 'account-security', 'privacy'],
    sources: ['apps/web/src/pages/auth', 'apps/web/src/features/auth'],
    shot: { path: '/register', signedOut: true },
    keywords: L('تسجيل دخول حساب جديد كلمة المرور نسيت', 'login sign up register password forgot'),
  },
  {
    id: 'onboarding',
    category: 'start',
    routes: ['/onboarding'],
    title: L('معالج البداية', 'The setup wizard'),
    summary: L('ست خطوات قصيرة تجهّز حسابك: ملفك وما تريد متابعته وأرصدتك الأولى وتفضيلات الإشعارات.', 'Six short steps that set up your account: your profile, what you want to track, your starting balances and notification preferences.'),
    purpose: L(
      'يظهر مرة واحدة بعد إنشاء الحساب حتى تبدأ بأرقام حقيقية بدل شاشات فارغة. كل خطوة تُحفظ فوراً، فلو أغلقت الصفحة تكمل من حيث توقفت ومن أي جهاز.',
      'It appears once after you create your account, so you start with real figures instead of empty screens. Each step is saved immediately, so if you close the page you continue where you stopped, on any device.',
    ),
    elements: [
      L('شريط تقدم بالخطوات: الترحيب، الملف الشخصي، ما تتابعه، الأرصدة الأولى، الإشعارات، الانتهاء.', 'A progress bar of the steps: welcome, profile, what you track, starting balances, notifications, done.'),
      L('حقول الاسم واسم العرض والدولة.', 'Fields for your name, display name and country.'),
      L('أرصدة اختيارية: النقدي (محفظة «كاش») والبنك والذهب.', 'Optional balances: cash (the «كاش» wallet), bank and gold.'),
    ],
    workflows: [
      {
        title: L('إكمال المعالج', 'Finish the wizard'),
        steps: [
          L('اكتب اسمك واسم العرض الذي يظهر في لوحة «رحلتك المالية».', 'Enter your name and the display name shown on the “Financial journey” leaderboard.'),
          L('اختر ما تريد متابعته: النقدية، الدخل والمصروفات، الذهب، الشهادات، الاستثمارات، الجمعيات.', 'Pick what you want to track: cash, income and expenses, gold, certificates, investments, associations.'),
          L('أدخل أرصدتك الحالية أو تخطَّ الخطوة؛ التخطي لا ينشئ أي سجل.', 'Enter your current balances or skip the step; skipping creates nothing.'),
          L('اختر الإشعارات التي تريدها، ثم أنهِ المعالج لتدخل إلى لوحة التحكم.', 'Choose the notifications you want, then finish the wizard to reach your dashboard.'),
        ],
      },
    ],
    rules: [
      L('رصيد النقدي يصبح الرصيد الافتتاحي لمحفظة «كاش» بتاريخ اليوم، ورصيد البنك ينشئ محفظة «البنك».', 'The cash amount becomes the opening balance of the «كاش» wallet as of today; the bank amount creates a «البنك» wallet.'),
      L('الذهب يُسجّل كحيازة بتاريخ اليوم بقيمته الحالية.', 'Gold is recorded as a holding dated today at its current value.'),
      L('تُنشأ هذه السجلات مرة واحدة فقط حتى لو أعدت إرسال الخطوة.', 'These records are created once only, even if the step is sent again.'),
      L('بعد المعالج: جولة سريعة في المزايا تظهر مرة واحدة للحساب الجديد (تخطَّها أو تنقّل بين خطواتها)، وقائمة «ابدأ هنا» في لوحة التحكم.', 'After the wizard: a quick tour of the features shows once for a new account (skip it or step through it), and a “Getting started” list on the dashboard.'),
      L('تلميحات أول استخدام: أول مرة تفتح فيها المحافظ أو الميزانية أو العمليات أو الأقساط أو السلف أو الذهب والفضة أو الاستثمارات أو تحليلات الاستثمار أو مختبر الاستراتيجيات أو التقارير يظهر سطر قصير يشرح القسم، تغلقه بـ«فهمت». يظهر كل تلميح مرة واحدة للحساب على كل أجهزتك، وبعد الجولة لا معها.', 'First-use hints: the first time you open wallets, the budget, transactions, installments, loans, gold and silver, investments, investment intelligence, the Strategy Lab or the reports, a short line explains the section; close it with “Got it”. Each hint shows once per account, across all your devices, and after the tour, never with it.'),
    ],
    cautions: [L('حتى تُكمل المعالج تعيدك كل صفحات التطبيق إليه.', 'Until you finish the wizard, every app page brings you back to it.')],
    related: ['account-access', 'wallets', 'dashboard'],
    sources: ['apps/web/src/pages/OnboardingPage.tsx', 'apps/web/src/features/getting-started'],
    shot: { path: '/onboarding', freshAccount: true },
    keywords: L('بداية إعداد أول مرة ترحيب', 'setup first run welcome start'),
  },
  {
    id: 'dashboard',
    category: 'start',
    routes: ['/app'],
    title: L('لوحة التحكم', 'The dashboard'),
    summary: L('صورة واحدة لشهرك: الدخل والمصروفات والادخار، وأرصدتك والتزاماتك واستثماراتك الآن.', 'One picture of your month: income, expenses and savings, plus your balances, obligations and investments right now.'),
    purpose: L(
      'افتحها كل يوم أو كل أسبوع لتعرف أين تقف. الأرقام الشهرية تتبع الشهر المختار من أعلى الصفحة، أما الأرصدة والالتزامات فهي وضعك الحالي.',
      'Open it daily or weekly to see where you stand. The monthly figures follow the month chosen at the top of the page; balances and obligations are your current position.',
    ),
    elements: [
      L('بطاقات الشهر: الدخل، المصروفات، الصافي، الادخار ونسبته، والمقارنة بالشهر السابق.', 'Month cards: income, expenses, net, savings and savings rate, and the comparison with the previous month.'),
      L('أكبر 5 مصروفات، وتنبيهات الميزانية، وتقويم يومي يبدأ بالسبت.', 'The top 5 expenses, budget alerts and a Saturday-first daily calendar.'),
      L('مؤشرات الوضع الحالي: أرصدة المحافظ النشطة (بدون البطاقات الائتمانية)، «إجمالي مديونية البطاقات» رقماً موجباً، المتبقي من السلف والديون والجمعيات، وقيمة الاستثمارات (ومنها بطاقة «الذهب والفضة»: قيمتهما معاً ووزن وربح كل معدن).', 'Current-position indicators: active wallet balances (credit cards excluded), the “Total credit card debt” as a positive number, what remains on loans, debts and associations, and the value of your investments (including the “Gold & silver” card: their value together and each metal’s weight and profit).'),
      L('صافي المركز المالي = المحافظ + السلف + الاستثمارات + الأصول − الديون − مديونية البطاقات الائتمانية، وإن سجّلت أصولاً تظهر بطاقة «الأصول والممتلكات» بحصتك منها لكل فئة.', 'Net financial position = wallets + loans + investments + assets − debts − credit card debt, and if you recorded assets an “Assets & properties” card shows your share of them per category.'),
      L('مُحدِّد الشهر والسنة في الشريط العلوي، وزر الإضافة السريعة (+).', 'The month and year selector in the top bar, and the quick-add button (+).'),
      L('زر البحث في الشريط العلوي (أو Ctrl+K، وفي القائمة على الهاتف): يبحث في كل سجلاتك — العمليات والمحافظ والشهادات والأقساط والجمعيات وغيرها — بالاسم أو الملاحظات أو المبلغ، ويفتح النتيجة في صفحتها. وعلى الهواتف الضيقة (أقل من 400 بكسل) يكون زر الوضع الفاتح/الداكن في القائمة بجانب البحث.', 'The search button in the top bar (or Ctrl+K, and in the menu on phones): it searches all your records — transactions, wallets, certificates, installments, associations and more — by name, notes or amount, and opens the result on its page. On narrow phones (under 400px) the light/dark switch sits in the menu next to search.'),
      L('قائمة «ابدأ هنا» للحساب الجديد: محفظة، أول دخل، أول مصروف، ميزانية، وسجل مالي — تتقدم وحدها مع ما تسجله، ويمكنك إخفاؤها.', 'The “Getting started” list for a new account: a wallet, the first income, the first expense, a budget and a financial record — it moves on by itself as you record things, and you can hide it.'),
      L('عند وجود محافظ بعملتين: «الأرقام لكل عملة» (رصيد ودخل ومصروفات كل عملة وحدها)، وشريط «عرض الأرقام بـ» لاختيار عملة اللوحة أو عرض موحد بسعر تختاره.', 'With wallets in two currencies: “Figures per currency” (each currency’s own balance, income and expenses), and a “Show figures in” bar to pick the dashboard’s currency or a consolidated view at a rate you choose.'),
    ],
    workflows: [
      {
        title: L('مراجعة شهر سابق', 'Review a previous month'),
        steps: [
          L('اختر الشهر من مُحدِّد الفترة أعلى الصفحة.', 'Pick the month in the period selector at the top.'),
          L('قارن الصافي ونسبة الادخار بالشهر السابق، ثم افتح أكبر المصروفات لتعرف السبب.', 'Compare the net and savings rate with the month before, then open the top expenses to see why.'),
        ],
      },
    ],
    rules: [
      L('الادخار = الدخل − المصروفات، ونسبته = الادخار ÷ الدخل (تظهر «-» إن لم يوجد دخل).', 'Savings = income − expenses, and the rate = savings ÷ income (shown as “-” when there is no income).'),
      L('كل رقم يُحسب من سجلاتك عند فتح الصفحة؛ لا توجد أرصدة مُدخلة يدوياً.', 'Every figure is calculated from your records when the page opens; no balance is typed in by hand.'),
      L('التحويلات بين محافظك ليست دخلاً ولا مصروفاً، ولا تغيّر صافي الشهر.', 'Transfers between your wallets are neither income nor expense and don’t change the month’s net.'),
      L('لا تُجمع مبالغ عملتين أبداً: الافتراضي عملة حسابك وحدها، والعرض الموحد يحوّل كل عملية بالسعر الذي اخترته — للعرض فقط، وتبقى كل عملية بمبلغها وعملتها.', 'Amounts in two currencies are never added: by default only your account’s currency is shown, and a consolidated view converts each entry at the rate you chose — for display only; every entry keeps its own amount and currency.'),
      L('في كل صفحات التطبيق: الأزرار التي عليها رمز فقط تُظهر اسمها عند الوقوف عليها أو التنقل إليها بلوحة المفاتيح (وبالضغط المطوّل على الهاتف)، والقيمة غير المسجلة تظهر «—»، والقوائم المنبثقة تُغلق بالضغط خارجها أو بزر Esc، وإن غادرت نموذجاً فيه تغييرات لم تُحفظ يسألك التطبيق أولاً: «البقاء» أو «تجاهل التغييرات».', 'Throughout the app: icon-only buttons show their name when you hover over them or reach them with the keyboard (or with a long press on a phone), a value that wasn’t recorded shows as “—”, pop-up menus close when you press outside them or press Esc, and leaving a form with unsaved changes asks first: “Stay” or “Discard changes”.'),
    ],
    cautions: [
      L('مؤشر المحافظ يجمع المحافظ النشطة فقط؛ المحافظ الموقوفة تظهر في صفحة المحافظ.', 'The wallets indicator adds up active wallets only; inactive wallets appear on the wallets page.'),
      L('السلف والديون والجمعيات والذهب والشهادات والاستثمارات والميزانيات بعملة حسابك؛ لا تظهر عند عرض عملة أخرى وحدها.', 'Loans, debts, associations, gold, certificates, investments and budgets are in your account’s currency; they don’t appear when another currency is shown on its own.'),
    ],
    related: ['current-month', 'monthly-report', 'budget', 'wallets', 'activity'],
    sources: ['apps/web/src/pages/DashboardPage.tsx', 'apps/web/src/features/dashboard', 'apps/web/src/features/search'],
    shot: { path: '/app' },
    keywords: L('الرئيسية ملخص نظرة عامة', 'home overview summary'),
  },
  {
    id: 'current-month',
    category: 'start',
    routes: ['/current-month'],
    title: L('معاملات الشهر', 'This month’s transactions'),
    summary: L('دخل الشهر المختار ومصروفاته في قائمتين متجاورتين.', 'The chosen month’s income and expenses in two lists side by side.'),
    purpose: L(
      'استخدمها لمراجعة كل ما سجلته في شهر واحد دون التنقل بين صفحتي الدخل والمصروفات، ولاكتشاف عملية منسية أو مكررة.',
      'Use it to review everything you recorded in one month without switching between the income and expenses pages, and to spot a forgotten or duplicated entry.',
    ),
    elements: [
      L('قائمة الدخل وقائمة المصروفات للشهر المختار مع إجمالي كل منهما.', 'The income list and the expenses list for the chosen month, each with its total.'),
      L('بحث وتصفية داخل كل قائمة.', 'Search and filters inside each list.'),
    ],
    workflows: [
      {
        title: L('مراجعة نهاية الشهر', 'An end-of-month check'),
        steps: [
          L('اختر الشهر من الشريط العلوي.', 'Choose the month in the top bar.'),
          L('راجع القائمتين وصحّح أي عملية من صفحتها (الدخل أو المصروفات).', 'Go through both lists and correct any entry on its own page (income or expenses).'),
        ],
      },
    ],
    rules: [
      L('العملية تنتمي إلى الشهر الذي يقع فيه تاريخها، وإجماليات الصفحة هي نفسها في لوحة التحكم والتقرير الشهري.', 'An entry belongs to the month of its date, and this page’s totals are the same as the dashboard’s and the monthly report’s.'),
      L('لا تُجمع مبالغ عملتين أبداً: الافتراضي عملة حسابك وحدها، والعرض الموحد يحوّل كل عملية بالسعر الذي اخترته — للعرض فقط، وتبقى كل عملية بمبلغها وعملتها.', 'Amounts in two currencies are never added: by default only your account’s currency is shown, and a consolidated view converts each entry at the rate you chose — for display only; every entry keeps its own amount and currency.'),
    ],
    cautions: [],
    related: ['income', 'expenses', 'dashboard'],
    sources: ['apps/web/src/pages/CurrentMonthPage.tsx'],
    shot: { path: '/current-month' },
  },
];
