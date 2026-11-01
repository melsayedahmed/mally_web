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
  {
    id: 'goals',
    category: 'planning',
    routes: ['/goals'],
    title: L('أهداف الادخار', 'Savings goals'),
    summary: L('أهداف تدخر لها — سيارة أو هاتف أو صندوق طوارئ — بمبلغها وموعدها وتقدمك نحوها.', 'Things you save for — a car, a phone, an emergency fund — with their amount, date and your progress.'),
    purpose: L(
      'حدد ما تدخر له ومبلغه وموعده، وسجّل كل إيداع وسحب: يحسب التطبيق ما ادخرته والمتبقي ونسبة التقدم، وما تحتاجه يومياً وشهرياً لتصل في موعدك، ومتى تصل بمعدلك الحالي.',
      'Set what you are saving for, how much and by when, and record every contribution and withdrawal: the app works out what you saved, what is left and your progress, what you need daily and monthly to make your date, and when you get there at your current pace.',
    ),
    elements: [
      L('بطاقة لكل هدف: المدخر من المستهدف، شريط التقدم ونسبته، المتبقي، والموعد والمبلغ الشهري المطلوب.', 'A card per goal: saved out of the target, the progress bar and percentage, what is left, and the date and monthly amount needed.'),
      L('إجماليات أهدافك الجارية لكل عملة على حدة.', 'Totals of your open goals, one per currency.'),
      L('تفاصيل الهدف: المطلوب يومياً وشهرياً، تقدير موعد الوصول بمعدلك، مراحل 25% و50% و75% و100% بتاريخ بلوغها، وسجل الإيداعات والسحوبات.', 'Goal details: the daily and monthly amounts needed, an estimate of when you arrive at your pace, the 25%, 50%, 75% and 100% milestones with when each was reached, and the history of contributions and withdrawals.'),
      L('أزرار: إيداع، سحب، تعديل، إيقاف مؤقت أو استئناف، تحديد كمكتمل، إلغاء أو إعادة فتح.', 'Buttons: contribute, withdraw, edit, pause or resume, mark as completed, cancel or reopen.'),
    ],
    workflows: [
      {
        title: L('إنشاء هدف', 'Create a goal'),
        steps: [
          L('اضغط «هدف جديد» واكتب الاسم والمبلغ المستهدف والعملة.', 'Press “New goal” and type the name, the target amount and the currency.'),
          L('اختر موعداً مستهدفاً (اختياري) ليحسب لك المطلوب يومياً وشهرياً.', 'Pick a target date (optional) so it works out what you need daily and monthly.'),
          L('اختر محفظة الهدف إن كنت تحفظ ماله في حساب مستقل: تظهر كل محافظك وبطاقاتك بنوعها وعملتها (مع بحث إن كثرت)، واختيار محفظة بالدولار يجعل الهدف بالدولار.', 'Pick the goal’s wallet if you keep its money in a separate account: all your wallets and cards are listed with their type and currency (searchable when there are many), and picking a dollar wallet makes the goal a dollar goal.'),
        ],
      },
      {
        title: L('إيداع أو سحب', 'Contribute or withdraw'),
        steps: [
          L('اضغط «إيداع» أو «سحب» على بطاقة الهدف، واكتب المبلغ والتاريخ.', 'Press “Contribute” or “Withdraw” on the goal’s card and type the amount and date.'),
          L('لهدف مرتبط بمحفظة: اختر المحفظة التي يأتي منها المال أو يذهب إليها لينتقل فعلاً بتحويل، أو «تسجيل فقط».', 'For a goal linked to a wallet: pick the wallet the money comes from or goes to so it really moves as a transfer, or “Record only”.'),
        ],
      },
    ],
    rules: [
      L('المدخر = مجموع الإيداعات − مجموع السحوبات، ولا يُكتب يدوياً؛ والمتبقي = المستهدف − المدخر.', 'Saved = all contributions − all withdrawals, never typed in; what is left = the target − saved.'),
      L('المطلوب يومياً وشهرياً = المتبقي ÷ الأيام (أو متوسط الشهور) حتى الموعد، مقرّباً لأعلى حتى تصل.', 'Needed daily and monthly = what is left ÷ the days (or average months) to the date, rounded up so you get there.'),
      L('الإيداع بمحفظة يُسجَّل تحويلاً من محفظتك إلى محفظة الهدف، والسحب تحويلاً منها — لا يُحسب أي منهما مصروفاً أو دخلاً. بدون محفظة لا يتغير أي رصيد.', 'A contribution with a wallet is recorded as a transfer from your wallet to the goal’s, a withdrawal as a transfer out of it — neither counts as an expense or income. Without a wallet no balance changes.'),
      L('كل مبالغ الهدف بعملته: لا يُنقل مال من محفظة بعملة أخرى دون سعر صرف (حوّله أولاً من «التحويلات»)، والإجماليات لكل عملة على حدة.', 'Every amount of a goal is in its currency: no money moves from a wallet in another currency without an exchange rate (convert it first in “Transfers”), and totals are per currency.'),
      L('حذف التحويل من صفحة التحويلات يحذف الإيداع المرتبط به، وحذف إيداع يحذف تحويله فتعود الأرصدة كما كانت.', 'Deleting the transfer on the Transfers page deletes its contribution, and deleting a contribution deletes its transfer so the balances go back.'),
    ],
    cautions: [
      L('لا يُسحب أكثر مما ادخرته، ولا يُنقل مال لا تكفيه المحفظة؛ والإيداع الواحد لا يُسجَّل مرتين حتى لو ضغطت مرتين.', 'You can’t withdraw more than you saved or move money a wallet doesn’t hold; and one contribution is never recorded twice, even if you press twice.'),
      L('الهدف الذي له إيداعات لا يُحذف بل يُلغى، فيبقى سجله.', 'A goal with contributions isn’t deleted but cancelled, so its history stays.'),
      L('بطاقة الائتمان لا تكون محفظة الهدف (رصيدها دين لا ادخار)، والمحفظة المؤرشفة أو الموقوفة لا تُربط بهدف جديد — تظهران في القائمة غير قابلتين للاختيار مع السبب.', 'A credit card can’t be the goal’s wallet (its balance is a debt, not savings), and an archived or inactive wallet can’t be linked to a goal — both are listed but can’t be chosen, with the reason.'),
    ],
    related: ['calendar', 'transfers', 'wallets', 'budget'],
    sources: ['apps/web/src/pages/GoalsPage.tsx', 'apps/web/src/features/goals'],
    shot: { path: '/goals' },
    keywords: L('هدف ادخار توفير صندوق طوارئ سيارة', 'goal saving savings emergency fund target'),
  },
  {
    id: 'calendar',
    category: 'planning',
    routes: ['/calendar'],
    title: L('التقويم المالي', 'The financial calendar'),
    summary: L('كل مواعيدك المالية في مكان واحد: ما ستدفعه وما ستستلمه، بعرض شهري أو أسبوعي أو قائمة.', 'All your money dates in one place: what you will pay and what you will receive, by month, week or as a list.'),
    purpose: L(
      'لترى مسبقاً ما يستحق عليك وما ينتظرك: أقساط الجمعيات والقروض والبطاقات، عوائد الشهادات، المعاملات المتكررة، المرتب، مواعيد الديون والسلف، دفعات الفريلانس، ومواعيد أهداف الادخار — تُقرأ كلها من سجلاتك نفسها.',
      'To see ahead what you owe and what is coming: association, loan and card installments, certificate returns, recurring transactions, salary, debt and loan dates, freelance payments and savings goal dates — all read from your own records.',
    ),
    elements: [
      L('ملخص الفترة لكل عملة: الدخل المتوقع، والمصروفات والالتزامات المتوقعة، وما لم يصل أو لم يُدفع بعد، وعدد المتأخر.', 'The period summary per currency: expected income, expected expenses and obligations, what hasn’t arrived or been paid yet, and how many are overdue.'),
      L('عرض الشهر: كل يوم بمواعيده ملوّنة (أخضر دخل، كهرماني مصروف، أزرق نقل بين أموالك، أحمر متأخر، رمادي تم)؛ اضغط يوماً لترى تفاصيله.', 'The month view: each day with its events in colour (green income, amber expense, blue moving your own money, red overdue, grey done); press a day to see its details.'),
      L('عرض الأسبوع وعرض القائمة (30 يوماً)، وأزرار السابق والتالي واليوم.', 'The week view and the list view (30 days), with previous, next and today.'),
      L('فلاتر: نوع الموعد، المحفظة، والحالة (القادمة، المتأخرة، المنتهية).', 'Filters: the kind of event, the wallet and the status (upcoming, overdue, done).'),
      L('بطاقة بالمواعيد المتأخرة قبل الفترة المعروضة حتى لا يفوتك شيء.', 'A card with the overdue events before the period shown, so nothing slips by.'),
    ],
    workflows: [
      {
        title: L('معرفة ما يستحق هذا الأسبوع', 'See what is due this week'),
        steps: [
          L('اختر «أسبوع» ثم «القادمة».', 'Choose “Week”, then “Upcoming”.'),
          L('اضغط أي موعد لتفتح سجله (الجمعية، الشهادة، البطاقة…) وتسجّل دفعه أو استلامه هناك.', 'Press any event to open its record (the association, certificate, card…) and record its payment or receipt there.'),
        ],
      },
    ],
    rules: [
      L('التقويم للعرض فقط: لا يُنشئ ولا يغيّر أي عملية؛ كل موعد يأتي من صفحته فيطابقها دائماً.', 'The calendar is read only: it never creates or changes a transaction; each event comes from its own page, so they always agree.'),
      L('كل سجل يظهر مرة واحدة في تاريخه: قسط البطاقة ضمن سداد البطاقة، والقرض بالتقسيط بأقساطه لا بموعد نهايته، والمعاملة المتكررة المسجلة لا تتكرر كمجدولة.', 'Each record appears once on its date: a card installment within the card payment, an installment loan by its installments rather than its end date, and a recorded recurring transaction never again as scheduled.'),
      L('المبالغ بعملة كل موعد، والإجماليات لكل عملة على حدة دون تحويل؛ ونقل المال بين محافظك، وعودة أصل الشهادة، واسترداد السلفة لا تُحسب دخلاً ولا مصروفاً.', 'Amounts are in each event’s currency and totals are per currency, never converted; moving money between your wallets, a certificate’s principal coming back and a loan being repaid count as neither income nor expense.'),
      L('الموعد الذي دُفع جزء منه يظهر بالمتبقي منه مع المبلغ الكامل.', 'An event partly paid shows what is left of it, with the full amount.'),
    ],
    cautions: [L('المرتب يظهر بعد ضبط جدوله في «تخطيط يوم القبض».', 'Salary appears once its schedule is set in “Payday planning”.')],
    related: ['payday', 'recurring', 'associations', 'certificates', 'credit-cards', 'goals'],
    sources: ['apps/web/src/pages/CalendarPage.tsx'],
    shot: { path: '/calendar' },
    keywords: L('تقويم مواعيد أقساط استحقاق جدول', 'calendar schedule due dates installments agenda'),
  },
];
