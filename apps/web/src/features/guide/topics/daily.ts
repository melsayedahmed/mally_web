import { type GuideTopic, L } from '../types';

export const DAILY_TOPICS: GuideTopic[] = [
  {
    id: 'wallets',
    category: 'daily',
    routes: ['/wallets'],
    title: L('المحافظ', 'Wallets'),
    summary: L('كل مكان تحتفظ فيه بفلوسك — نقدي، بنك، محفظة إلكترونية، بطاقة — برصيد يُحسب من حركاته.', 'Every place you keep money — cash, bank, e-wallet, card — with a balance calculated from its movements.'),
    purpose: L(
      'المحفظة هي أساس كل عملية: الدخل يدخلها، والمصروف يخرج منها، والتحويل ينقل بينها. من هنا ترى رصيد كل محفظة وكيف وصل إلى رقمه، وكشف حسابها الشهري.',
      'A wallet is the base of every entry: income goes into it, expenses come out of it, transfers move between wallets. Here you see each wallet’s balance, how it got there, and its monthly statement.',
    ),
    elements: [
      L('بطاقة لكل محفظة بنوعها ورصيدها الحالي (والافتتاحي إن لم يكن صفراً)، وإجمالي كل المحافظ.', 'A card per wallet with its type and current balance (and its opening balance when it isn’t zero), plus the total of all wallets.'),
      L('«عرض حسب»: ترتيبك المخصص، أو الاسم، أو الرصيد من الأعلى أو الأقل.', '“Sort by”: your custom order, by name, or by balance highest or lowest first.'),
      L('تفصيل الرصيد: الرصيد الافتتاحي + الدخل − المصروفات ± التحويلات ± السلف والديون والذهب والفضة والشهادات.', 'The balance breakdown: opening balance + income − expenses ± transfers ± loans, debts, gold, silver and certificates.'),
      L('كشف الحساب الشهري: الرصيد المرحّل، كل حركة برصيدها الجاري، والرصيد الختامي، مع بحث وتصفية (داخل / خارج).', 'The monthly statement: the balance carried in, every movement with its running balance, and the closing balance, with search and an in / out filter.'),
      L('لوحة الإعدادات: النوع وتاريخ الافتتاح وعلامة «محفظة ادخار» وقاعدة رسوم التحويل.', 'The settings panel: type, opening date, the “savings wallet” flag and the transfer-fee rule.'),
    ],
    workflows: [
      {
        title: L('إضافة محفظة', 'Add a wallet'),
        steps: [
          L('من «الإعدادات ← المحافظ» اضغط إضافة، واختر الاسم والنوع.', 'In “Settings → Wallets” press add, then choose a name and a type.'),
          L('أدخل الرصيد الافتتاحي وتاريخه — لا تُقبل عمليات قبل هذا التاريخ.', 'Enter the opening balance and its date — no entry can be dated before it.'),
          L('فعّل «محفظة ادخار» إن كانت للادخار، ورسوم التحويل إن كان البنك يخصمها.', 'Turn on “savings wallet” if it’s for savings, and transfer fees if your bank charges them.'),
        ],
      },
      {
        title: L('ترتيب المحافظ', 'Arrange your wallets'),
        steps: [
          L('اضغط «ترتيب المحافظ».', 'Press “Arrange wallets”.'),
          L('اسحب البطاقة من مقبضها (بالماوس أو بإصبعك) وأفلتها قبل أي محفظة أو بعدها؛ يظهر خط ملوّن حيث ستستقر. أو استخدم السهمين أسفلها، أو ركّز على المقبض واستخدم أسهم لوحة المفاتيح.', 'Drag a card by its handle (with the mouse or your finger) and drop it before or after any wallet; a coloured bar shows where it will land. Or use the two arrows under it, or focus the handle and use the arrow keys.'),
          L('اضغط «حفظ الترتيب»: يُحفظ في حسابك ويظهر بنفس الترتيب على كل أجهزتك وفي قوائم اختيار المحفظة.', 'Press “Save order”: it is saved to your account and used on all your devices and in the wallet pickers.'),
        ],
      },
      {
        title: L('مطابقة الرصيد مع البنك', 'Match a balance with your bank'),
        steps: [
          L('افتح المحفظة واختر الشهر، ثم قارن الرصيد الختامي بكشف البنك.', 'Open the wallet and pick the month, then compare the closing balance with your bank statement.'),
          L('ابحث في الكشف عن أي مبلغ مختلف وصحّح العملية من صفحتها.', 'Search the statement for any amount that differs and correct the entry on its own page.'),
        ],
      },
    ],
    rules: [
      L('الرصيد لا يُخزَّن أبداً بل يُحسب من الحركات، فيتغيّر فور تعديل أو حذف أي عملية.', 'A balance is never stored; it is calculated from the movements, so it changes as soon as any entry is edited or deleted.'),
      L('رسوم التحويل: ثابتة أو نسبة أو لكل وحدة، مع حد أدنى وأقصى، وتُسجّل مصروفاً تحت «رسوم التحويل».', 'Transfer fees: fixed, a percentage or per unit, with a minimum and maximum, recorded as an expense under «رسوم التحويل».'),
      L('المحفظة الموقوفة تحتفظ برصيدها ولا تقبل عمليات جديدة، والأرشفة تتطلب رصيداً صفراً.', 'An inactive wallet keeps its balance but accepts no new entries; archiving needs a zero balance.'),
      L('الترتيب للعرض فقط: لا يغيّر أي رصيد أو عملية. الترتيب بالاسم أو الرصيد لا يمحو ترتيبك المخصص، والمحفظة الجديدة تُضاف في آخره.', 'Order is for display only: it changes no balance or entry. Sorting by name or balance doesn’t erase your custom order, and a new wallet is added at its end.'),
    ],
    cautions: [
      L('على الخطة المجانية عدد المحافظ النشطة محدود؛ تجد حدودك واستخدامك في «الاشتراك»، ولا يُحذف شيء مما سجّلته عند الوصول للحد.', 'On the Free plan the number of active wallets is limited; your limits and usage are on the Subscription page, and nothing you recorded is deleted when you reach one.'),
      L('محفظة البطاقة الائتمانية تُدار من صفحة البطاقة؛ اسمها ونوعها مقفلان هنا.', 'A credit card’s wallet is managed on the card’s page; its name and type are locked here.'),
    ],
    related: ['transfers', 'income', 'expenses', 'master-data', 'subscription'],
    sources: ['apps/web/src/pages/WalletsPage.tsx', 'apps/web/src/features/wallets'],
    shot: { path: '/wallets' },
    keywords: L('رصيد بنك كاش كشف حساب', 'balance bank cash statement account'),
  },
  {
    id: 'income',
    category: 'daily',
    routes: ['/income'],
    title: L('الدخل', 'Income'),
    summary: L('كل فلوس تدخل لك — راتب، عمل حر، عائد — مسجلة بمصدرها والمحفظة التي استلمتها.', 'All money that comes in — salary, freelance, returns — recorded with its source and the wallet that received it.'),
    purpose: L(
      'سجّل كل دخل فور استلامه حتى تكون أرصدتك ونسبة ادخارك صحيحة. الصفحة تعرض الشهر المختار مع ملخصات حسب المصدر واليوم.',
      'Record income as soon as you receive it so your balances and savings rate stay right. The page shows the chosen month with summaries by source and by day.',
    ),
    elements: [
      L('جدول دخل الشهر: التاريخ والمبلغ والمصدر والمحفظة والوصف، مع بحث وترتيب وتصفية.', 'The month’s income table: date, amount, source, wallet and description, with search, sorting and filters.'),
      L('إجمالي الشهر، والتوزيع حسب المصدر، والإجمالي اليومي لكل أيام الشهر.', 'The month’s total, the split by source, and a daily total for every day of the month.'),
      L('زر «إضافة دخل».', 'The “Add income” button.'),
    ],
    workflows: [
      {
        title: L('تسجيل دخل', 'Record income'),
        steps: [
          L('اضغط «إضافة دخل».', 'Press “Add income”.'),
          L('اختر التاريخ والمبلغ ومصدر الدخل والمحفظة التي استلمت فيها المبلغ.', 'Choose the date, the amount, the income source and the wallet that received it.'),
          L('أضف وصفاً اختيارياً واحفظ؛ يرتفع رصيد المحفظة فوراً.', 'Add an optional description and save; the wallet’s balance rises immediately.'),
        ],
      },
    ],
    rules: [
      L('المبلغ أكبر من صفر بحد أقصى منزلتين عشريتين.', 'The amount is above zero with at most two decimals.'),
      L('المصدر والمحفظة يجب أن يكونا نشطين، والتاريخ ليس قبل تاريخ افتتاح المحفظة.', 'The source and wallet must be active, and the date can’t be before the wallet’s opening date.'),
      L('الحذف نهائي ويُعيد رصيد المحفظة فوراً.', 'Deleting is permanent and restores the wallet’s balance immediately.'),
    ],
    cautions: [
      L('على الخطة المجانية عدد العمليات التي تسجّلها في الشهر (دخل ومصروفات وتحويلات) محدود؛ تجد حدودك واستخدامك في «الاشتراك»، ولا يُحذف شيء مما سجّلته عند الوصول للحد.', 'On the Free plan the number of entries you record per month (income, expenses and transfers) is limited; your limits and usage are on the Subscription page, and nothing you recorded is deleted when you reach one.'),
      L('دخل عوائد الشهادات ينشأ من صفحة الشهادات ولا يُعدَّل أو يُحذف من هنا.', 'Certificate-return income is created from the certificates page and can’t be edited or deleted here.'),
    ],
    related: ['income-planning', 'payday', 'wallets', 'freelance-payments', 'subscription'],
    sources: ['apps/web/src/pages/IncomePage.tsx', 'apps/web/src/features/transactions'],
    shot: { path: '/income' },
    keywords: L('راتب مرتب قبض إيراد', 'salary pay earnings revenue'),
  },
  {
    id: 'expenses',
    category: 'daily',
    routes: ['/expenses'],
    title: L('المصروفات', 'Expenses'),
    summary: L('كل ما تصرفه، مصنّفاً ومرتبطاً بالمحفظة التي دفعت منها، ومقارناً بميزانيتك.', 'Everything you spend, categorised, linked to the wallet that paid, and compared with your budget.'),
    purpose: L(
      'تسجيل المصروفات أول خطوة لتعرف أين تذهب فلوسك. كل مصروف يُخصم من محفظته ويُحتسب في ميزانية تصنيفه وفي تقاريرك.',
      'Recording expenses is the first step to knowing where your money goes. Each expense comes out of its wallet and counts in its category’s budget and in your reports.',
    ),
    elements: [
      L('جدول مصروفات الشهر مع البحث والتصفية حسب المحفظة والتصنيف.', 'The month’s expenses table with search and filters by wallet and category.'),
      L('إجمالي الشهر، والتوزيع حسب التصنيف، والإجمالي اليومي، وأكبر المصروفات.', 'The month’s total, the split by category, the daily totals and the largest expenses.'),
      L('زر «إضافة مصروف» وزر الإضافة السريعة (+) في كل الصفحات.', 'The “Add an expense” button, and the quick-add (+) button on every page.'),
    ],
    workflows: [
      {
        title: L('تسجيل مصروف', 'Record an expense'),
        steps: [
          L('اضغط «إضافة مصروف» أو زر (+).', 'Press “Add an expense” or the (+) button.'),
          L('أدخل المبلغ والتاريخ واختر التصنيف والمحفظة.', 'Enter the amount and date, then choose the category and wallet.'),
          L('إن كانت للمحفظة رسوم عمليات فقرر هل تُطبَّق على هذا المصروف («تطبيق رسوم العملية»).', 'If the wallet has a fee rule, decide whether it applies to this expense (“Apply the transaction fee”).'),
          L('احفظ؛ يُخصم المبلغ من المحفظة ويظهر في ميزانية التصنيف.', 'Save; the amount leaves the wallet and appears in the category’s budget.'),
        ],
      },
    ],
    rules: [
      L('رسوم العملية تُسجَّل مصروفاً مستقلاً تحت «رسوم التحويل» ومرتبطاً بالمصروف، فتخسر المحفظة المبلغ + الرسوم.', 'A transaction fee is recorded as its own expense under «رسوم التحويل», linked to the expense, so the wallet loses amount + fee.'),
      L('المصروفات الناتجة عن الجمعيات أو رسوم التحويل أو مشتريات بطاقة على كشف مغلق مقفلة ولا تُعدّل من هنا.', 'Expenses created by associations, transfer fees or card purchases on a closed statement are locked and can’t be changed here.'),
    ],
    cautions: [
      L('على الخطة المجانية عدد العمليات التي تسجّلها في الشهر (دخل ومصروفات وتحويلات) محدود؛ تجد حدودك واستخدامك في «الاشتراك»، ولا يُحذف شيء مما سجّلته عند الوصول للحد.', 'On the Free plan the number of entries you record per month (income, expenses and transfers) is limited; your limits and usage are on the Subscription page, and nothing you recorded is deleted when you reach one.'),
      L('الحذف نهائي — إن كان المصروف على بطاقة ائتمان فاحذفه من صفحة البطاقة لتُعالَج كشوفها.', 'Deleting is permanent — if the expense is on a credit card, delete it from the card’s page so its statements are handled.'),
    ],
    related: ['budget', 'wallets', 'master-data', 'recurring', 'subscription'],
    sources: ['apps/web/src/pages/ExpensesPage.tsx', 'apps/web/src/features/transactions'],
    shot: { path: '/expenses' },
    keywords: L('صرف مشتريات فواتير تصنيف', 'spending purchases bills category'),
  },
  {
    id: 'transfers',
    category: 'daily',
    routes: ['/transfers'],
    title: L('التحويلات', 'Transfers'),
    summary: L('نقل الفلوس بين محافظك دون أن يُحتسب دخلاً أو مصروفاً.', 'Moving money between your wallets without counting it as income or expense.'),
    purpose: L(
      'استخدمها عند سحب نقدي من البنك، أو شحن محفظة إلكترونية، أو تحويل لحساب الادخار. إجمالي فلوسك لا يتغير — فقط مكانها.',
      'Use it when you withdraw cash from the bank, top up an e-wallet or move money to savings. Your total money doesn’t change — only where it is.',
    ),
    elements: [
      L('جدول تحويلات الشهر: من، إلى، المبلغ، الرسوم ومن دفعها.', 'The month’s transfers table: from, to, amount, and the fee and who paid it.'),
      L('زر «تحويل جديد» مع معاينة الرسوم قبل الحفظ.', 'The “New transfer” button, with the fee previewed before saving.'),
    ],
    workflows: [
      {
        title: L('تحويل بين محفظتين', 'Transfer between two wallets'),
        steps: [
          L('اضغط «تحويل جديد» واختر المحفظة المصدر والمحفظة الهدف.', 'Press “New transfer” and choose the source and destination wallets.'),
          L('أدخل المبلغ والتاريخ؛ تظهر رسوم المحفظة المصدر إن وُجدت.', 'Enter the amount and date; the source wallet’s fee appears if it has one.'),
          L('اترك «تطبيق رسوم التحويل» مفعّلاً أو ألغه لهذا التحويل فقط، ثم احفظ.', 'Leave “Apply the transfer fee” on, or turn it off for this transfer only, then save.'),
        ],
      },
    ],
    rules: [
      L('التحويل صف واحد: يخرج من المصدر ويدخل الهدف بنفس المبلغ في عملية واحدة.', 'A transfer is one record: it leaves the source and enters the destination by the same amount, in one operation.'),
      L('الرسوم = حسب قاعدة المحفظة المصدر بين الحد الأدنى والأقصى، وتُسجَّل مصروفاً مرتبطاً بالتحويل.', 'The fee follows the source wallet’s rule between its minimum and maximum, and is recorded as an expense linked to the transfer.'),
      L('مع الرسوم يجب أن يكفي رصيد المصدر المبلغ + الرسوم.', 'With a fee, the source must hold the amount + the fee.'),
    ],
    cautions: [L('على الخطة المجانية عدد العمليات التي تسجّلها في الشهر (دخل ومصروفات وتحويلات) محدود؛ تجد حدودك واستخدامك في «الاشتراك»، ولا يُحذف شيء مما سجّلته عند الوصول للحد.', 'On the Free plan the number of entries you record per month (income, expenses and transfers) is limited; your limits and usage are on the Subscription page, and nothing you recorded is deleted when you reach one.'), L('تعديل المبلغ أو المحفظة المصدر يعيد حساب الرسوم بالقاعدة الحالية.', 'Changing the amount or source wallet works the fee out again with the current rule.')],
    related: ['wallets', 'expenses', 'recurring', 'subscription'],
    sources: ['apps/web/src/pages/TransfersPage.tsx'],
    shot: { path: '/transfers' },
    keywords: L('سحب إيداع شحن نقل', 'withdraw deposit top up move'),
  },
  {
    id: 'recurring',
    category: 'daily',
    routes: ['/recurring-transactions'],
    title: L('المعاملات المتكررة', 'Recurring transactions'),
    summary: L('جداول تُنشئ الدخل أو المصروف أو التحويل تلقائياً في مواعيده — أو تذكّرك به.', 'Schedules that create income, expenses or transfers automatically on their dates — or remind you of them.'),
    purpose: L(
      'للالتزامات الثابتة: الإيجار، الاشتراكات، القسط الشهري، أو تحويل الادخار. تسجلها مرة، ويتولى التطبيق الباقي.',
      'For fixed commitments: rent, subscriptions, a monthly instalment, or a savings transfer. Set it up once and the app handles the rest.',
    ),
    elements: [
      L('قائمة الجداول بنوعها ومبلغها وتكرارها وموعدها القادم وحالتها (نشط / موقوف).', 'The list of schedules with their kind, amount, frequency, next date and status (active / paused).'),
      L('سجل التكرارات لكل جدول: ما أُنشئ وما فشل.', 'Each schedule’s occurrence history: what was created and what failed.'),
    ],
    workflows: [
      {
        title: L('إنشاء جدول متكرر', 'Create a recurring schedule'),
        steps: [
          L('اختر النوع (دخل / مصروف / تحويل) والاسم والمبلغ والمحفظة.', 'Choose the kind (income / expense / transfer), a name, the amount and the wallet.'),
          L('حدد التكرار وتاريخ البداية (واختيارياً النهاية).', 'Set the frequency and the start date (and optionally an end).'),
          L('اختر الإنشاء التلقائي أو التذكير فقط، ثم احفظ.', 'Choose automatic creation or a reminder only, then save.'),
        ],
      },
    ],
    rules: [
      L('الإنشاء يتم على الخادم مرة واحدة لكل موعد، بنفس قواعد الإدخال اليدوي.', 'Creation happens on the server, once per date, with the same rules as a manual entry.'),
      L('المواعيد الفائتة تُستكمل، أما فترة الإيقاف فلا تُستكمل بعد الاستئناف.', 'Missed dates are caught up; a paused period is not caught up after resuming.'),
    ],
    cautions: [
      L('إن تعذّر الإنشاء (مثلاً المحفظة مؤرشفة) يتوقف الجدول ويصلك إشعار — لا يُنشأ شيء في مكان خاطئ.', 'If an entry can’t be created (e.g. the wallet is archived), the schedule pauses and you are notified — nothing is created in the wrong place.'),
    ],
    related: ['expenses', 'income', 'transfers', 'payday'],
    sources: ['apps/web/src/pages/RecurringTransactionsPage.tsx', 'apps/web/src/features/recurring'],
    shot: { path: '/recurring-transactions' },
    keywords: L('اشتراك إيجار شهري تلقائي', 'subscription rent monthly automatic'),
  },
];
