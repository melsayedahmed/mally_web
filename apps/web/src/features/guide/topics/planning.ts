import { type GuideTopic, L } from '../types';

export const PLANNING_TOPICS: GuideTopic[] = [
  {
    id: 'budget',
    category: 'planning',
    routes: ['/budget'],
    title: L('الميزانية الشهرية', 'The monthly budget'),
    summary: L('حد شهري لكل تصنيف مصروفات، مع الصرف الفعلي والمتبقي ونسبة الاستخدام.', 'A monthly limit per expense category, with actual spending, what is left and the usage rate.'),
    purpose: L(
      'حدد كم تنوي أن تصرف على الأكل أو المواصلات أو الترفيه، ثم تابع الصرف الفعلي أثناء الشهر. تصلك إشعارات عند 25% و50% و75% و100% من الميزانية.',
      'Decide how much you mean to spend on food, transport or leisure, then follow actual spending during the month. You are notified at 25%, 50%, 75% and 100% of the budget.',
    ),
    elements: [
      L('صف لكل تصنيف: الميزانية، الفعلي، المتبقي، نسبة الاستخدام وحالتها.', 'A row per category: budget, actual, remaining, usage and its status.'),
      L('إجماليات التصنيفات ذات الميزانية، والصرف خارج الميزانية منفصلاً.', 'Totals for budgeted categories, with unbudgeted spending shown separately.'),
      L('قبل أن تضع أي ميزانية للشهر: بطاقة تشرح الميزانية مع زر يضع حداً للتصنيف الذي صرفت منه أكثر.', 'Before you set any budget for the month: a card explains budgets, with a button that sets a limit for the category you spent most on.'),
    ],
    workflows: [
      {
        title: L('تحديد ميزانية', 'Set a budget'),
        steps: [
          L('اختر الشهر، ثم أدخل مبلغاً بجانب التصنيف.', 'Choose the month, then enter an amount next to the category.'),
          L('اختر هل هو لهذا الشهر فقط أم الميزانية الافتراضية لكل شهر.', 'Choose whether it is for this month only or the default for every month.'),
        ],
      },
    ],
    rules: [
      L('الفعلي = مجموع مصروفات التصنيف في الشهر، والمتبقي = الميزانية − الفعلي.', 'Actual = the category’s expenses in the month; remaining = budget − actual.'),
      L('الاستخدام = الفعلي ÷ الميزانية: من 80% حتى 100% «قريب من الحد»، وأكثر من 100% «تجاوز الميزانية».', 'Usage = actual ÷ budget: from 80% to 100% is “near the limit”, above 100% is “over budget”.'),
      L('ميزانية الشهر المحددة تتقدم على الميزانية الافتراضية للتصنيف.', 'A month-specific budget takes priority over the category’s default budget.'),
      L('الميزانيات بعملة حسابك: مصروفات المحافظ والبطاقات بعملة أخرى تُذكر منفصلة فوق جدول الميزانيات، ولا تُحسب في أي ميزانية ولا تُحوَّل.', 'Budgets are in your account’s currency: expenses from wallets and cards in another currency are listed apart above the budgets table, never counted in a budget or converted.'),
    ],
    cautions: [L('على الخطة المجانية عدد الميزانيات النشطة في الشهر محدود؛ تجد حدودك واستخدامك في «الاشتراك»، ولا يُحذف شيء مما سجّلته عند الوصول للحد.', 'On the Free plan the number of active budgets in a month is limited; your limits and usage are on the Subscription page, and nothing you recorded is deleted when you reach one.'), L('الميزانية صفر لا تُحسب لها نسبة استخدام.', 'A zero budget has no usage rate.')],
    related: ['expenses', 'notification-settings', 'master-data', 'subscription'],
    sources: ['apps/web/src/pages/BudgetPage.tsx', 'apps/web/src/features/budget'],
    shot: { path: '/budget' },
    keywords: L('حد صرف تجاوز تخطيط', 'limit overspending plan'),
  },
  {
    id: 'income-planning',
    category: 'planning',
    routes: ['/income-planning'],
    title: L('تخطيط الدخل', 'Income planning'),
    summary: L('الدخل الذي تتوقعه كل شهر مقابل ما استلمته فعلاً.', 'The income you expect each month against what you actually received.'),
    purpose: L(
      'مفيد إن كان دخلك متغيراً: تكتب توقعك لكل شهر، ويقارنه التطبيق بالدخل المسجل فعلاً، فتعرف مبكراً إن كان الشهر أقل من المتوقع.',
      'Useful when your income varies: you enter what you expect each month and the app compares it with the income actually recorded, so you know early if a month falls short.',
    ),
    elements: [L('جدول أشهر السنة: المتوقع، الفعلي، والفرق.', 'A table of the year’s months: expected, actual and the difference.')],
    workflows: [
      {
        title: L('إدخال الدخل المتوقع', 'Enter expected income'),
        steps: [L('اختر السنة، ثم اكتب المبلغ المتوقع لكل شهر واحفظ.', 'Choose the year, then type the expected amount for each month and save.')],
      },
    ],
    rules: [L('الفعلي يُقرأ مباشرة من سجلات الدخل، فيتغير فور إضافة أو تعديل أي دخل.', 'Actual is read live from your income records, so it changes as soon as income is added or edited.')],
    cautions: [],
    related: ['income', 'payday'],
    sources: ['apps/web/src/pages/IncomePlanningPage.tsx'],
    shot: { path: '/income-planning' },
  },
  {
    id: 'payday',
    category: 'planning',
    routes: ['/payday'],
    title: L('تخطيط يوم القبض', 'Payday planning'),
    summary: L('جدول راتبك، وما سيُخصم من كل قبضة، وما يتبقى لك حتى القبض التالي.', 'Your salary schedule, what each payment must cover, and what is left until the next one.'),
    purpose: L(
      'قبل أن يصل الراتب تعرف ماذا ينتظره: الاستقطاعات، أقساط الجمعيات، الالتزامات المتكررة ومستحقات البطاقات في نفس الفترة. كل الأرقام هنا تقديرات لا تحرّك أي رصيد حتى تسجّل الاستلام أو الدفع.',
      'Before your salary arrives you know what is waiting for it: deductions, association installments, recurring commitments and card dues in the same period. Every figure here is an estimate that moves no balance until you record a receipt or a payment.',
    ),
    elements: [
      L('بطاقة القبض القادم: التاريخ والمبلغ المتوقع وما يخصه من التزامات.', 'The next-payday card: date, expected amount and the obligations that fall on it.'),
      L('جدول الراتب: شهري أو مرتين أو أسبوعي أو كل أسبوعين أو أيام مخصصة.', 'The salary schedule: monthly, twice a month, weekly, every two weeks or custom days.'),
      L('الاستقطاعات (ثابتة، نسبة، متغيرة) وحالة كل منها في كل قبضة.', 'Deductions (fixed, percentage, variable) and the status of each one for every payment.'),
    ],
    workflows: [
      {
        title: L('ضبط جدول الراتب', 'Set up your salary schedule'),
        steps: [
          L('اختر التكرار وأيام القبض، ومبلغ كل قبضة أو تقسيم دخل الشهر المخطط عليها.', 'Choose the frequency and paydays, and each payment’s amount or the month’s planned income split across them.'),
          L('اختر قاعدة عطلة نهاية الأسبوع إن كان القبض يتقدم أو يتأخر.', 'Choose a weekend rule if the payment moves earlier or later.'),
        ],
      },
      {
        title: L('استلام الراتب', 'Receive your salary'),
        steps: [
          L('عند وصول الراتب سجّله من بطاقة القبضة أو اربطه بدخل سجلته بالفعل.', 'When it arrives, record it from the payment card or link it to income you already recorded.'),
          L('ادفع كل استقطاع (مصروف أو تحويل أو سداد دين) أو علّمه كمجنَّب.', 'Pay each deduction (an expense, a transfer or a debt repayment) or mark it as set aside.'),
        ],
      },
    ],
    rules: [
      L('خطة القبضة = الراتب المتوقع − الاستقطاعات − الالتزامات المستحقة حتى القبضة التالية.', 'A payment’s plan = expected salary − deductions − obligations due until the next payment.'),
      L('اليوم الذي لا يوجد في الشهر يصبح آخر يوم فيه (31 ← 30 أبريل).', 'A day the month lacks becomes its last day (31 → 30 April).'),
      L('الدخل المسجل بنفس المصدر والمبلغ خلال 5 أيام يُطلب ربطه أو تأكيد أنه دخل آخر — حتى لا يُحتسب مرتين.', 'Income with the same source and amount within 5 days must be linked or confirmed as separate — so nothing is counted twice.'),
      L('تُختار هنا محافظ عملة حسابك فقط — المبالغ بهذه العملة ولا تُحوَّل.', 'Only wallets in your account’s currency can be chosen here — the amounts are in that currency and are never converted.'),
    ],
    cautions: [L('بدون جدول محفوظ تُستخدم الخطة الافتراضية: يوما 1 و16 بنصف دخل الشهر المتوقع لكل منهما.', 'Without a saved schedule the default plan applies: the 1st and 16th, each with half the month’s expected income.')],
    related: ['income-planning', 'associations', 'recurring', 'credit-cards'],
    sources: ['apps/web/src/pages/PaydayPage.tsx', 'apps/web/src/features/payday'],
    shot: { path: '/payday' },
    keywords: L('راتب مرتب قبض استقطاع', 'salary paycheck deduction'),
  },
];
