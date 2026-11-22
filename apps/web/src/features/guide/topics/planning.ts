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
      'قبل أن يصل الراتب تعرف ماذا ينتظره: الاستقطاعات، أقساط الجمعيات، أقساط القروض ومواعيد الديون، الالتزامات المتكررة ومستحقات البطاقات في نفس الفترة. كل الأرقام هنا تقديرات لا تحرّك أي رصيد حتى تسجّل الاستلام أو الدفع.',
      'Before your salary arrives you know what is waiting for it: deductions, association installments, loan installments and debt due dates, recurring commitments and card dues in the same period. Every figure here is an estimate that moves no balance until you record a receipt or a payment.',
    ),
    elements: [
      L('بطاقة القبض القادم: التاريخ والمبلغ المتوقع وما يخصه من التزامات.', 'The next-payday card: date, expected amount and the obligations that fall on it.'),
      L('جدول الراتب: شهري أو مرتين أو أسبوعي أو كل أسبوعين أو أيام مخصصة.', 'The salary schedule: monthly, twice a month, weekly, every two weeks or custom days.'),
      L('الاستقطاعات (ثابتة، نسبة، متغيرة) وحالة كل منها في كل قبضة.', 'Deductions (fixed, percentage, variable) and the status of each one for every payment.'),
      L('الالتزامات: الجمعيات، الديون (قسط القرض أو موعد سداد الدين — المتبقي منه فقط)، البطاقات والمعاملات المتكررة المستحقة قبل القبض التالي.', 'Obligations: associations, debts (a loan installment or a debt’s due date — only what is left of it), cards and recurring transactions due before the next payday.'),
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
      {
        title: L('تأجيل التزام للقبض التالي', 'Postpone an obligation to the next payday'),
        steps: [
          L('اضغط «تأجيل» بجوار قسط جمعية أو دين أو سداد بطاقة: ينتقل للقبض التالي ويُحسب هناك، ويظهر في قبضته الأصلية تحت «مؤجلة لقبض لاحق».', 'Press “Postpone” next to an association installment, a debt or a card payment: it moves to the next payday and is counted there, and its own payday lists it under “Postponed to a later payday”.'),
          L('اضغط «إلغاء التأجيل» ليرجع لموعده.', 'Press “Undo postpone” to put it back on its own date.'),
        ],
      },
    ],
    rules: [
      L('خطة القبضة = الراتب المتوقع − الاستقطاعات − الالتزامات المستحقة حتى القبضة التالية.', 'A payment’s plan = expected salary − deductions − obligations due until the next payment.'),
      L('اليوم الذي لا يوجد في الشهر يصبح آخر يوم فيه (31 ← 30 أبريل).', 'A day the month lacks becomes its last day (31 → 30 April).'),
      L('الدين يدخل الخطة بتاريخه: قسط القرض بموعده، والدين العادي بتاريخ استحقاقه (الدين بلا تاريخ لا يدخل). الدين المربوط باستقطاع نشط لا يتكرر.', 'A debt enters the plan by its date: a loan installment on its due date, a simple debt on its due date (a debt with no date stays out). A debt linked to an active deduction is not counted twice.'),
      L('التأجيل يغيّر مكان حساب البند في الخطة فقط: لا يُدفع ولا يُسجَّل شيء، ولا يتغير الدين أو الجمعية أو البطاقة. حتى 62 يوماً من موعده الأصلي.', 'Postponing only changes where the plan counts the item: nothing is paid or recorded, and the debt, association or card is unchanged. Up to 62 days from its own date.'),
      L('الدخل المسجل بنفس المصدر والمبلغ خلال 5 أيام يُطلب ربطه أو تأكيد أنه دخل آخر — حتى لا يُحتسب مرتين.', 'Income with the same source and amount within 5 days must be linked or confirmed as separate — so nothing is counted twice.'),
      L('تُختار هنا محافظ عملة حسابك فقط — المبالغ بهذه العملة ولا تُحوَّل.', 'Only wallets in your account’s currency can be chosen here — the amounts are in that currency and are never converted.'),
    ],
    cautions: [L('بدون جدول محفوظ تُستخدم الخطة الافتراضية: يوما 1 و16 بنصف دخل الشهر المتوقع لكل منهما.', 'Without a saved schedule the default plan applies: the 1st and 16th, each with half the month’s expected income.')],
    related: ['income-planning', 'associations', 'debts', 'recurring', 'credit-cards'],
    sources: ['apps/web/src/pages/PaydayPage.tsx', 'apps/web/src/features/payday'],
    shot: { path: '/payday' },
    keywords: L('راتب مرتب قبض استقطاع', 'salary paycheck deduction'),
  },
  {
    id: 'life-events',
    category: 'planning',
    routes: ['/life-events'],
    title: L('مخطط المناسبات الكبرى', 'Life Events Planner'),
    summary: L(
      'المختبر المالي (Pro): خطط للزواج أو شراء أو تأثيث أو تجديد البيت أو سيارة أو سفر أو مشروع — التكلفة وبنودها، خطط التمويل ومقارنتها، والتعارض مع دخلك والتزاماتك.',
      'Financial Lab (Pro): plan a wedding, buying, furnishing or renovating a home, a car, a trip or a business — the cost and its items, funding plans compared, and clashes with your income and obligations.',
    ),
    purpose: L(
      'لتعرف كم تحتاج شهرياً لمناسبة كبرى، وأي طريقة تمويل أنسب (نقداً أو مقدم وتقسيط أو تأجيل)، وهل تكفي قدرتك الفعلية على الادخار لكل مناسباتك معاً — دون أن يتحرك أي مال إلا بعملية تؤكدها أنت.',
      'To know how much a big event needs each month, which way of funding it suits you (cash, a down payment and installments, or postponing), and whether your actual saving capacity covers all your events together — with no money moving unless you confirm a transaction.',
    ),
    elements: [
      L('ملخص لكل عملة: التكلفة المتوقعة لمناسباتك المفتوحة، والمغطى، والمتبقي، والمطلوب شهرياً.', 'A summary per currency: the projected cost of your open events, what is covered, what is left and what is needed each month.'),
      L('قدرتك الشهرية (متوسط دخلك ومصروفاتك الفعلي في آخر 6 شهور مكتملة) موزعة على المناسبات النشطة حسب الأولوية ثم الموعد، مع ما ينقص كل مناسبة.', 'Your monthly capacity (your actual average income and expenses over the last 6 complete months) shared between active events by priority, then date, with what each event is short.'),
      L('اقتراحات: عجز شهري واقتراح تأجيل، بنود تتجاوز الميزانية، مناسبات متقاربة الموعد، التزامات معروفة قبل الموعد، وشهادات تستحق في وقتها.', 'Suggestions: a monthly shortfall with a suggested postponement, items over budget, events close in time, known obligations before the date, and certificates maturing in time.'),
      L('مدفوعات قادمة خلال 60 يوماً أو متأخرة، وما تملكه الآن من محافظ وذهب وفضة وشهادات وأسهم وأصول — كل عملة وحدها.', 'Payments due within 60 days or overdue, and what you own now in wallets, gold, silver, certificates, stocks and assets — each currency on its own.'),
      L('تفاصيل المناسبة: الملخص، البنود، خطط التمويل، «ماذا لو؟»، والسجل. كل رقم موسوم: فعلي أو افتراض أو توقع.', 'Event details: summary, items, funding plans, “What if?” and history. Every figure is labelled actual, assumption or projection.'),
    ],
    workflows: [
      {
        title: L('تخطيط بسيط', 'Simple planning'),
        steps: [
          L('اضغط «مناسبة جديدة» واختر نوعها، ثم «تخطيط بسيط».', 'Press “New event”, choose its type, then “Simple planning”.'),
          L('اكتب التكلفة والعملة والموعد وما لديك بالفعل لها، واختر محفظتها إن كنت تحفظ مالها في حساب مستقل.', 'Type the cost, currency, date and what you already have for it, and pick its wallet if you keep its money in a separate account.'),
          L('ترى فوراً اقتراحاً مبدئياً لما تدخره شهرياً لتصل في موعدك.', 'You see right away a first suggestion of what to save each month to get there on time.'),
        ],
      },
      {
        title: L('تخطيط متقدم وخطط التمويل', 'Advanced planning and funding plans'),
        steps: [
          L('اختر «تخطيط متقدم» وعدّل البنود المقترحة: لكل بند مبلغ وأولوية وموعد دفع وطريقة دفع.', 'Choose “Advanced planning” and edit the suggested items: each has an amount, a priority, a payment date and a payment method.'),
          L('في «خطط التمويل» أضف خطة نقدية وخطة بمقدم وتقسيط وخطة تأجيل، ولكل منها مصادرها (جزء من الدخل، مكافأة، قبض جمعية، بيع أصل…).', 'In “Funding plans” add a cash plan, a down payment and installments plan and a postponement plan, each with its sources (part of income, a bonus, an association payout, selling an asset…).'),
          L('قارن الخطط في جدول واحد واختر واحدة؛ وجرّب في «ماذا لو؟» موعداً أو تكلفة أو تضخماً مختلفاً دون حفظ.', 'Compare the plans in one table and choose one; try another date, cost or inflation in “What if?” without saving.'),
        ],
      },
      {
        title: L('تسجيل ما حدث فعلاً', 'Record what actually happened'),
        steps: [
          L('اضغط «ادخار» أو «دفعة» أو «سحب»، واكتب المبلغ والتاريخ (والبند للدفعة).', 'Press “Saving”, “Payment” or “Withdraw” and type the amount and date (and the item for a payment).'),
          L('اترك «أنشئ عملية فعلية» غير محدد لتسجّل المبلغ فقط، أو حدده واختر المحفظة ثم أكّد في نافذة التأكيد لينشأ تحويل أو مصروف حقيقي.', 'Leave “create a real transaction” unticked to record the amount only, or tick it, pick the wallet and confirm in the confirmation window to create a real transfer or expense.'),
        ],
      },
      {
        title: L('تصحيح ما سجلته', 'Correct what you recorded'),
        steps: [
          L('في «السجل» اضغط زر التعديل بجانب الادخار أو السحب أو الدفعة، وصحّح المبلغ أو التاريخ أو البند أو الملاحظة، أو انقله إلى مناسبة أخرى لك بالعملة نفسها.', 'In “History”, press the edit button beside a saving, withdrawal or payment and correct its amount, date, item or note, or move it to another of your events in the same currency.'),
          L('يُصحَّح السجل نفسه ولا يُنشأ سجل جديد ولا تُمنح نقاط. والعملية التي أنشأت تحويلاً أو مصروفاً حقيقياً تبقى بمبلغها وتاريخها ومناسبتها (احذفها وسجّلها من جديد لتغييرها)، ويمكن تغيير بندها وملاحظتها.', 'The same record is corrected: no new record is made and no points are earned. An entry that created a real transfer or expense keeps its amount, date and event (delete it and record it again to change them); its item and note can still change.'),
        ],
      },
      {
        title: L('ترتيب البنود', 'Reorder the items'),
        steps: [
          L('في تبويب «البنود» اسحب البند من مقبضه (⠿) إلى مكانه الجديد بالفأرة أو باللمس، أو حركه بمفاتيح الأسهم وأنت على المقبض.', 'In the Items tab, drag an item by its handle (⠿) to its new place with the mouse or by touch, or move it with the arrow keys on the handle.'),
          L('يُحفظ الترتيب فوراً. يتغير الترتيب فقط: المبالغ والمواعيد والمدفوعات كما هي، والبنود الجديدة تُضاف في النهاية.', 'The order is saved at once. Only the order changes: amounts, dates and payments stay as they are, and new items are added at the end.'),
        ],
      },
    ],
    rules: [
      L('المدخر للمناسبة = ما كان لديك + الادخار − السحب − ما دُفع منه؛ والمتبقي = تكلفة ما لم يُدفع (بأسعار موعده المتوقعة) − المدخر. لا يُحسب مبلغ مرتين.', 'Saved for the event = what you had + savings − withdrawals − what was paid from it; what is left = the cost of what is unpaid (at its date’s projected prices) − saved. No amount is counted twice.'),
      L('الخطط والمصادر والتضخم و«ماذا لو؟» افتراضات: لا تنقل أي مال ولا تُحسب دخلاً أو مصروفاً، ونتائجها توقعات وليست ضماناً.', 'Plans, sources, inflation and “What if?” are assumptions: they move no money and never count as income or expenses, and their results are projections, not guarantees.'),
      L('كل مبالغ المناسبة بعملتها؛ والمصدر بعملة أخرى يحتاج سعر الصرف الذي تفترضه ويُحفظ معه — ولا تُجمع عملتان أبداً.', 'Every amount of an event is in its currency; a source in another currency needs the exchange rate you assume, kept with it — and two currencies are never added together.'),
      L('الادخار بعملية فعلية تحويل من محفظتك إلى محفظة المناسبة (ليس مصروفاً)، والدفعة بعملية فعلية مصروف حقيقي؛ وحذف أي منهما من صفحته يحذف قيده من المناسبة.', 'A saving with a real transaction is a transfer from your wallet to the event’s (not an expense), and a payment with one is a real expense; deleting either on its own page deletes its entry from the event.'),
      L('القدرة الشهرية من دخلك ومصروفاتك الفعلية بكل عملة؛ وبدون سجل كافٍ لا تُقدَّر.', 'Monthly capacity comes from your actual income and expenses in each currency; without enough history it isn’t estimated.'),
    ],
    cautions: [
      L('متاح لمشتركي Pro فقط. إن انتهى Pro تبقى خططك محفوظة كما هي وتعود عند التجديد.', 'Pro subscribers only. If Pro ends, your plans stay saved as they are and come back when you renew.'),
      L('لا يُسحب أو يُدفع من المدخر أكثر مما فيه، ولا تُسجَّل عملية بتاريخ قادم، ولا تُسجَّل العملية الواحدة مرتين حتى لو ضغطت مرتين.', 'You can’t withdraw or pay more from the savings than they hold, record an entry with a future date, or record one entry twice, even if you press twice.'),
      L('المناسبة التي لها عمليات لا تُحذف بل تُلغى، فيبقى سجلها.', 'An event with entries isn’t deleted but cancelled, so its history stays.'),
      L('«نسخ ملخص للمشاركة» ينسخ خطة هذه المناسبة فقط — لا يُرسل شيئاً ولا يكشف بيانات حسابك الأخرى.', '“Copy a summary to share” copies this event’s plan only — it sends nothing and reveals none of your account’s other data.'),
      L('حلّ المخطط محل «أهداف الادخار»: سجلات الأهداف القديمة محفوظة في قاعدة البيانات كما هي ولا تظهر في التطبيق.', 'The planner replaces “Savings goals”: old goal records are kept in the database as they were and no longer appear in the app.'),
    ],
    related: ['calendar', 'transfers', 'wallets', 'subscription'],
    sources: ['apps/web/src/pages/LifeEventsPage.tsx', 'apps/web/src/features/life-events'],
    shot: { path: '/life-events', pro: true },
    keywords: L('مناسبة زواج فرح شقة بيت تأثيث سيارة سفر مشروع تمويل تقسيط تأجيل تضخم مختبر', 'life event wedding home furnishing car travel business funding installments postpone inflation lab'),
  },
  {
    id: 'calendar',
    category: 'planning',
    routes: ['/calendar'],
    title: L('التقويم المالي', 'The financial calendar'),
    summary: L('كل مواعيدك المالية في مكان واحد: ما ستدفعه وما ستستلمه، بعرض شهري أو أسبوعي أو قائمة.', 'All your money dates in one place: what you will pay and what you will receive, by month, week or as a list.'),
    purpose: L(
      'لترى مسبقاً ما يستحق عليك وما ينتظرك: أقساط الجمعيات والقروض والبطاقات، عوائد الشهادات، المعاملات المتكررة، المرتب، مواعيد الديون والسلف، دفعات الفريلانس، ومدفوعات المناسبات الكبرى المخططة ومواعيدها (Pro) — تُقرأ كلها من سجلاتك نفسها.',
      'To see ahead what you owe and what is coming: association, loan and card installments, certificate returns, recurring transactions, salary, debt and loan dates, freelance payments, and the planned payments and dates of your life events (Pro) — all read from your own records.',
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
    related: ['payday', 'recurring', 'associations', 'certificates', 'credit-cards', 'life-events'],
    sources: ['apps/web/src/pages/CalendarPage.tsx'],
    shot: { path: '/calendar' },
    keywords: L('تقويم مواعيد أقساط استحقاق جدول', 'calendar schedule due dates installments agenda'),
  },
];
