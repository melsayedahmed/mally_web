import { type GuideTopic, L } from '../types';

export const OBLIGATION_TOPICS: GuideTopic[] = [
  {
    id: 'loans',
    category: 'obligations',
    routes: ['/loans'],
    title: L('السلف', 'Loans you gave'),
    summary: L('الفلوس التي أقرضتها لغيرك، وما رُدّ منها وما يتبقى.', 'Money you lent to others, what has come back and what remains.'),
    purpose: L(
      'لا تنسَ مَن عليه لك ماذا. سجّل السلفة عند إعطائها، ثم كل جزء يُرد، فيعرف التطبيق المتبقي ويُغلق السلفة تلقائياً عند اكتمالها.',
      'Never forget who owes you what. Record the loan when you give it, then each part paid back; the app knows what remains and closes the loan when it is fully repaid.',
    ),
    elements: [
      L('قائمة السلف: الشخص، التاريخ، الأصل، المردود، المتبقي، الحالة («لم تُرد» / «تم ردها»).', 'The loans list: person, date, principal, repaid, remaining, status (“not repaid” / “repaid”).'),
      L('إجمالي المتبقي على كل السلف المفتوحة، وتصفية حسب الحالة والمحفظة.', 'The total outstanding on all open loans, with filters by status and wallet.'),
    ],
    workflows: [
      {
        title: L('تسجيل سلفة ثم استرداد جزء منها', 'Record a loan, then a partial repayment'),
        steps: [
          L('أضف سلفة: اسم الشخص والمبلغ والتاريخ والمحفظة التي خرج منها المبلغ.', 'Add a loan: the person’s name, amount, date and the wallet the money left.'),
          L('إن كان المبلغ قد خرج قبل بدء استخدامك للتطبيق فاختر «تسجيل فقط — بدون التأثير على المحافظ».', 'If the money left before you started using the app, choose “record only — no wallet impact”.'),
          L('عند الاسترداد افتح السلفة واضغط تسجيل رد، واختر المحفظة التي دخل فيها المبلغ.', 'When money comes back, open the loan, record a repayment and choose the wallet it entered.'),
        ],
      },
    ],
    rules: [
      L('السلفة ليست مصروفاً والمردود ليس دخلاً — الفلوس تنتقل بين محفظتك وما لك عند الآخرين.', 'A loan isn’t an expense and a repayment isn’t income — the money moves between your wallet and what others owe you.'),
      L('تُغلق السلفة عندما يساوي المردود الأصل تماماً، والرد الجزئي يبقيها مفتوحة.', 'A loan closes exactly when repayments equal the principal; a partial repayment keeps it open.'),
      L('لا يتجاوز المردود الأصل، ولا يسبق تاريخ الرد تاريخ السلفة.', 'Repayments can’t exceed the principal, nor be dated before the loan.'),
      L('تُختار هنا محافظ عملة حسابك فقط — المبالغ بهذه العملة ولا تُحوَّل.', 'Only wallets in your account’s currency can be chosen here — the amounts are in that currency and are never converted.'),
    ],
    cautions: [L('حذف السلفة يحذف ردودها ويعكس أثرها على المحافظ.', 'Deleting a loan deletes its repayments and reverses their wallet effects.')],
    related: ['debts', 'wallets'],
    sources: ['apps/web/src/features/settlements'],
    shot: { path: '/loans' },
    keywords: L('إقراض سلفة رد استرداد', 'lend loan repay'),
  },
  {
    id: 'debts',
    category: 'obligations',
    routes: ['/debts'],
    title: L('الديون والقروض بالتقسيط', 'Debts and installment loans'),
    summary: L('ما اقترضته وما سددته وما يتبقى، بما فيها القروض البنكية بجدول أقساط وفوائد.', 'What you borrowed, what you repaid and what remains — including bank loans with an installment and interest schedule.'),
    purpose: L(
      'تابع كل التزام عليك: دين لشخص، أو قرض بالتقسيط له جدول أقساط وفوائد ورسوم. يعرض التطبيق المتبقي والقسط القادم، ويفصل الفائدة عن أصل الدين.',
      'Track every obligation you owe: a debt to someone, or an installment loan with its schedule of installments, interest and fees. The app shows what remains and the next installment, and keeps interest apart from the principal.',
    ),
    elements: [
      L('قائمة الديون: الدائن، الأصل، المسدد، المتبقي، الحالة («لسه عليا» / «اتسددت»).', 'The debts list: lender, principal, repaid, remaining, status (“still owed” / “settled”).'),
      L('للقرض بالتقسيط: جدول الأقساط بمواعيدها وأصلها وفوائدها ورسومها، وما دُفع من كل قسط.', 'For an installment loan: the schedule with each installment’s date, principal, interest and fees, and what was paid of each.'),
    ],
    workflows: [
      {
        title: L('تسجيل قرض بالتقسيط', 'Record an installment loan'),
        steps: [
          L('أضف ديناً واختر أنه قرض بالتقسيط، ثم أدخل الأصل والمدة والفائدة والرسوم وموعد القسط الأول.', 'Add a debt, choose installment loan, then enter the principal, term, interest, fees and the first due date.'),
          L('اختر المحفظة التي استلمت مبلغ القرض (أو «تسجيل فقط» إن استلمته قبل ذلك).', 'Choose the wallet that received the loan (or “record only” if it arrived earlier).'),
          L('عند الدفع سجّل السداد؛ يُوزَّع على الأقساط الأقدم أولاً (الرسوم ثم الفائدة ثم الأصل).', 'When you pay, record a repayment; it covers the oldest installments first (fees, then interest, then principal).'),
        ],
      },
    ],
    rules: [
      L('استلام القرض ليس دخلاً، وسداد الأصل ليس مصروفاً؛ أما الفوائد والرسوم فمصروف حقيقي تحت «فوائد ورسوم التقسيط».', 'Receiving a loan isn’t income and repaying principal isn’t an expense; interest and fees are a real expense under «فوائد ورسوم التقسيط».'),
      L('شروط القرض تتغير فقط قبل أي سداد؛ بعدها تُعدَّل الأقساط التي لم يمسها سداد فقط.', 'A loan’s terms change only before any payment; afterwards only installments no payment touched can be edited.'),
      L('تُختار هنا محافظ عملة حسابك فقط — المبالغ بهذه العملة ولا تُحوَّل.', 'Only wallets in your account’s currency can be chosen here — the amounts are in that currency and are never converted.'),
    ],
    cautions: [L('الحذف يحذف كل السدادات ويعكس أثرها على المحافظ.', 'Deleting removes every repayment and reverses its wallet effect.')],
    related: ['loans', 'payday', 'wallets'],
    sources: ['apps/web/src/features/settlements'],
    shot: { path: '/debts' },
    keywords: L('قرض تقسيط فائدة اقتراض دين', 'loan borrow interest installment debt'),
  },
  {
    id: 'credit-cards',
    category: 'obligations',
    routes: ['/credit-cards'],
    title: L('بطاقات الائتمان', 'Credit cards'),
    summary: L('كل بطاقة بحدّها ومشترياتها وكشوفها ومواعيد سدادها، بمظهرها ولونها الخاص.', 'Each card with its limit, purchases, statements and due dates, in its own colour and look.'),
    purpose: L(
      'أضف بطاقاتك لترى المستحق والمتاح ونسبة الاستخدام لكل بطاقة، ومواعيد السداد القادمة لكلها معاً. الشراء بالبطاقة مصروف، والسداد تحويل من محفظتك إلى البطاقة.',
      'Add your cards to see what is owed, what is available and the utilisation of each one, plus all upcoming due dates together. A card purchase is an expense; paying the card is a transfer from your wallet to the card.',
    ),
    elements: [
      L('وجه البطاقة بلونها واسمها وآخر 4 أرقام (اختيارية) وشبكتها.', 'The card face with its colour, name, last 4 digits (optional) and network.'),
      L('المستحق، المتاح، نسبة الاستخدام، وحالة السداد لكل بطاقة.', 'Owed, available, utilisation and payment status for each card.'),
      L('إجماليات البطاقات لكل عملة وحدها، وتقويم مواعيد السداد للستين يوماً القادمة.', 'Card totals for each currency on its own, and a calendar of payments due in the next 60 days.'),
      L('قسم «البطاقات المحذوفة»: سجل كل بطاقة حذفتها وما بقي عليها، مع السداد والاستعادة.', 'The “Deleted cards” section: each card you deleted with what it still owes, to pay or restore it.'),
    ],
    workflows: [
      {
        title: L('إضافة بطاقة', 'Add a card'),
        steps: [
          L('اضغط «إضافة بطاقة» واكتب الاسم والحد الائتماني واختر عملة البطاقة (واختيارياً البنك وآخر 4 أرقام).', 'Press “Add card”, enter the name and credit limit and choose the card’s currency (optionally the bank and last 4 digits).'),
          L('اختر طريقة حساب موعد السداد: بعد عدد أيام من كل شراء، أو كشف شهري بيوم إغلاق وموعد سداد.', 'Choose how due dates work: a number of days after each purchase, or a monthly statement with a closing day and a due date.'),
          L('اختر لون البطاقة من «مظهر البطاقة» — المعاينة تتغير مباشرة — ثم احفظ.', 'Pick the card’s colour under “Card appearance” — the preview updates live — then save.'),
        ],
      },
    ],
    rules: [
      L('المتاح = الحد − المستحق، ولا يُحسب أبداً كفلوس تملكها.', 'Available = limit − owed, and it is never counted as money you own.'),
      L('المستحق التزام وليس رصيداً: لا يُخصم من «إجمالي أرصدة المحافظ»، ويظهر في لوحة التحكم «إجمالي مديونية البطاقات» رقماً موجباً، ويُطرح من صافي المركز المالي.', 'What a card owes is a liability, not a balance: it is not taken off the “Wallet balances” total; the dashboard shows it as “Total credit card debt”, a positive number, and it is subtracted from the net financial position.'),
      L('الشراء فوق الحد يُرفض أو يُسمح به مع تحذير، حسب إعداد البطاقة.', 'A purchase above the limit is refused or allowed with a warning, per the card’s setting.'),
      L('لا يُطلب ولا يُخزَّن رقم البطاقة كاملاً أو CVV أو الرقم السري.', 'A full card number, CVV or PIN is never asked for or stored.'),
      L('الحد والمستحق والمشتريات والسداد والرسوم والكشوف كلها بعملة البطاقة (الجنيه أو الدولار)، ولا تتغير العملة بعد تسجيل أي عملية.', 'The limit, amount owed, purchases, payments, fees and statements are all in the card’s currency (pound or dollar), which can’t change once any entry is recorded.'),
      L('لكل بطاقة إعدادات تحويل بين العملات اختيارية: سعر شراء وبيع خاص ونسبة رسوم ومبلغ ثابت بعملتها؛ رسومها تُسجل على البطاقة عند سدادها من عملة أخرى.', 'Each card can have optional currency conversion settings: its own buy and sell rates and a fee percentage and fixed amount in its currency; its fee is charged on the card when it is paid from another currency.'),
      L('مستحق البطاقة المحذوفة يبقى في إجمالي المستحق ومواعيد السداد حتى يُسدَّد؛ حدّها لا يُحسب في الحد المتاح.', 'A deleted card’s debt stays in the total owed and the payment calendar until it is paid; its limit no longer counts as available credit.'),
    ],
    cautions: [L('على الخطة المجانية عدد بطاقات الائتمان محدود؛ تجد حدودك واستخدامك في «الاشتراك»، ولا يُحذف شيء مما سجّلته عند الوصول للحد.', 'On the Free plan the number of credit cards is limited; your limits and usage are on the Subscription page, and nothing you recorded is deleted when you reach one.'), L('موعد السداد قاعدة تحددها أنت للبطاقة — راجع اتفاقية بنكك.', 'The due-date rule is one you set for the card — check your bank’s agreement.')],
    related: ['credit-card-detail', 'installments', 'payday', 'subscription'],
    sources: ['apps/web/src/pages/CreditCardsPage.tsx', 'apps/web/src/features/credit-cards/ui.tsx', 'apps/web/src/features/credit-cards/forms.tsx', 'apps/web/src/features/credit-cards/appearance.tsx'],
    shot: { path: '/credit-cards' },
    keywords: L('فيزا ماستركارد بطاقة حد ائتمان', 'visa mastercard card credit limit'),
  },
  {
    id: 'credit-card-detail',
    category: 'obligations',
    routes: ['/credit-cards/:id'],
    title: L('صفحة البطاقة: المشتريات والكشوف والسداد', 'A card’s page: purchases, statements and payments'),
    summary: L('كل ما يخص بطاقة واحدة: المشتريات، الكشوف المغلقة، المستحقات، والسدادات.', 'Everything about one card: purchases, closed statements, dues and payments.'),
    purpose: L(
      'من هنا تسجّل الشراء والسداد، وتعرف بالضبط ماذا تدفع ومتى. الكشف المغلق يبقى كما صدر، وأي إلغاء لاحق يُسجَّل رصيداً دائناً عليه.',
      'Here you record purchases and payments and know exactly what to pay and when. A closed statement stays as it was issued; any later cancellation is recorded as a credit on it.',
    ),
    elements: [
      L('وجه البطاقة وأزرار: شراء، شراء بالتقسيط، سداد، الإعدادات.', 'The card face and its buttons: purchase, installment purchase, repay, settings.'),
      L('جدول السداد: المستحقات حسب موعدها وحالتها (قادم، مستحق اليوم، متأخر، مدفوع).', 'The payment schedule: dues by date and status (upcoming, due today, overdue, paid).'),
      L('كشوف الحساب، وفي كل كشف رصيده كما طُبع والأرصدة الدائنة بعد إغلاقه.', 'Statements, each with its printed balance and the credits added after it closed.'),
      L('المشتريات والسدادات، مع التراجع عن السداد عند الخطأ.', 'Purchases and repayments, with undo for a mistaken repayment.'),
    ],
    workflows: [
      {
        title: L('سداد البطاقة', 'Pay the card'),
        steps: [
          L('اضغط «سداد» واختر المحفظة التي تدفع منها والمبلغ.', 'Press “Repay”, choose the wallet you pay from and the amount.'),
          L('يُوزَّع السداد على أقدم مستحق أولاً؛ الكشف يُعتبر مدفوعاً عندما يُغطّى كاملاً.', 'The payment goes to the oldest due amount first; a statement is paid when fully covered.'),
          L('الدفع من محفظة بعملة أخرى: المبلغ بعملة البطاقة، ويُطبق سعر البطاقة الخاص ورسومها (وإلا سعر المحفظة أو أحدث سعر محفوظ)، ويُراجع ما سيُخصم من المحفظة بعملتها والسعر والرسوم قبل التأكيد.', 'Paying from a wallet in another currency: the amount is in the card’s currency, the card’s own rate and fee apply (otherwise the wallet’s rate or the latest saved one), and what will leave the wallet, in its currency, the rate and the fee are reviewed before confirming.'),
        ],
      },
      {
        title: L('حذف شراء على كشف مغلق', 'Delete a purchase on a closed statement'),
        steps: [
          L('اضغط حذف بجانب الشراء واقرأ التوضيح.', 'Press delete next to the purchase and read the explanation.'),
          L('يبقى الكشف كما صدر، ويُسجَّل عليه رصيد دائن بقيمة الشراء فيقل المستحق بنفس المبلغ.', 'The statement stays as issued and receives a credit for the purchase, so the amount owed drops by the same amount.'),
        ],
      },
      {
        title: L('حذف البطاقة', 'Delete the card'),
        steps: [
          L('اضغط «حذف البطاقة» واقرأ ما سيحدث وما يبقى كما هو.', 'Press “Delete card” and read what will happen and what stays as it is.'),
          L('بطاقة بلا أي عملية تُحذف نهائياً؛ وبطاقة لها سجل تختفي من القائمة ويبقى كل شراء وسداد وكشف وقسط كما هو.', 'A card with no entries is deleted permanently; a card with history leaves the list and every purchase, payment, statement and installment stays as it is.'),
          L('إن كان عليها مستحق فأكّد أنك فهمت أنه لا يُلغى: تبقى موقوفة وتسدّده من صفحتها، ويمكنك استعادتها في أي وقت.', 'If it still owes, confirm you understand that this isn’t cancelled: it stays disabled, you pay it from its page, and you can restore it at any time.'),
        ],
      },
    ],
    rules: [
      L('السداد تحويل من محفظتك إلى البطاقة — ليس مصروفاً ثانياً.', 'A repayment is a transfer from your wallet to the card — not a second expense.'),
      L('الدفع الزائد عن المستحق مرفوض.', 'Paying more than is owed is refused.'),
      L('السداد من عملة أخرى يحتفظ بالمبلغين والسعر، والتراجع عنه يعيد للمحفظة ما خرج منها بعملتها بالضبط.', 'A payment from another currency keeps both amounts and the rate, and undoing it gives the wallet back exactly what left it, in its currency.'),
      L('تغيير الإعدادات يسري على المشتريات والدورات الجديدة فقط.', 'Changing settings applies to new purchases and cycles only.'),
      L('حذف البطاقة لا يحذف أي مصروف أو سداد، فلا تتغير الأرصدة ولا الميزانية ولا التقارير.', 'Deleting a card deletes no expense or payment, so balances, budgets and reports don’t change.'),
    ],
    cautions: [
      L('طريقة السداد (أيام أو كشف) لا تتغير والبطاقة عليها مستحق.', 'The repayment mode (days or statement) can’t change while the card owes anything.'),
      L('البطاقة المحذوفة لا تقبل مشتريات أو مصروفات جديدة من أي شاشة، لكنها تقبل السداد ودفع الأقساط حتى تُسوّى.', 'A deleted card takes no new purchases or expenses from any screen, but still takes payments and installment payments until it is settled.'),
    ],
    related: ['credit-cards', 'installments', 'installment-plan'],
    sources: ['apps/web/src/pages/CreditCardDetailPage.tsx', 'apps/web/src/features/credit-cards'],
    shot: { path: '/credit-cards/{card}' },
    keywords: L('كشف حساب سداد بطاقة مشتريات', 'statement repay purchases card'),
  },
  {
    id: 'installments',
    category: 'obligations',
    routes: ['/credit-cards/installments'],
    title: L('خطط التقسيط على البطاقات', 'Card installment plans'),
    summary: L('كل مشترياتك المقسطة: المتبقي، القسط القادم، والفوائد والرسوم.', 'All your installment purchases: what remains, the next installment, interest and fees.'),
    purpose: L(
      'عند شراء جهاز بالتقسيط على البطاقة تُسجّل الشراء مرة واحدة، ويحدد التطبيق متى يستحق كل جزء. الصفحة تجمع كل الخطط النشطة والمنتهية.',
      'When you buy something in installments on a card, the purchase is recorded once and the app works out when each part is due. This page gathers every active and finished plan.',
    ),
    elements: [L('قائمة الخطط: البطاقة، الوصف، المبلغ، المتبقي، القسط القادم، الحالة.', 'The plans list: card, description, amount, remaining, next installment, status.')],
    workflows: [
      {
        title: L('شراء بالتقسيط', 'Buy in installments'),
        steps: [
          L('من صفحة البطاقة اضغط «شراء بالتقسيط».', 'On the card’s page press “Installment purchase”.'),
          L('أدخل المبلغ وعدد الأقساط وموعد أول قسط والمقدم وطريقة الفائدة (بدون فوائد، مبلغ ثابت، نسبة ثابتة، أو متناقصة).', 'Enter the amount, number of installments, first due date, down payment and the interest method (interest-free, fixed charge, flat rate or reducing balance).'),
          L('راجع المعاينة (جدول الأقساط والمتاح قبل وبعد) ثم أكّد.', 'Check the preview (the schedule and available credit before and after), then confirm.'),
        ],
      },
    ],
    rules: [
      L('الشراء مصروف واحد على البطاقة، والفوائد والرسوم مصروف مستقل — فلا يُحتسب شيء مرتين.', 'The purchase is one expense on the card and interest and fees are a separate expense — nothing is counted twice.'),
      L('أصل الشراء فقط يستهلك الحد الائتماني؛ الفوائد والرسوم مستحقة لكنها لا تستهلكه.', 'Only the purchase’s principal uses the credit limit; interest and fees are owed but don’t use it.'),
      L('الكسور تُقرّب لأقرب قرش وتُضاف القروش المتبقية للأقساط الأخيرة، فيطابق المجموع تماماً.', 'Each part rounds down to the piastre and the leftover piastres go to the last installments, so the total matches exactly.'),
      L('الخطة بعملة بطاقتها، والإجماليات لكل عملة وحدها؛ تُدفع الأقساط من محفظة بعملة البطاقة، أو تسدَّد البطاقة من صفحتها بسعر صرف.', 'A plan is in its card’s currency and totals are per currency; installments are paid from a wallet in the card’s currency, or the card is paid from its page at an exchange rate.'),
    ],
    cautions: [],
    related: ['installment-plan', 'credit-card-detail'],
    sources: ['apps/web/src/pages/CreditCardInstallmentsPage.tsx', 'apps/web/src/features/credit-cards/installments.tsx'],
    shot: { path: '/credit-cards/installments' },
    keywords: L('تقسيط أقساط فائدة جهاز', 'installments interest finance'),
  },
  {
    id: 'installment-plan',
    category: 'obligations',
    routes: ['/credit-cards/installments/:id'],
    title: L('إدارة خطة تقسيط', 'Managing an installment plan'),
    summary: L('جدول الأقساط بالكامل، والسداد، وإعادة الجدولة، والسداد المبكر، والإلغاء والحذف.', 'The full schedule, payments, rescheduling, early settlement, cancellation and deletion.'),
    purpose: L(
      'كل ما يحدث بعد الشراء يُدار من هنا، مع حفظ التاريخ: الأقساط المفوترة والكشوف المغلقة لا تُعاد كتابتها أبداً.',
      'Everything after the purchase is managed here, with history kept: billed installments and closed statements are never rewritten.',
    ),
    elements: [
      L('ملخص الخطة: الأصل، الفوائد، المدفوع، المتبقي، طريقة الحساب.', 'The plan summary: principal, interest, paid, remaining, method.'),
      L('جدول الأقساط: الموعد، المبلغ، الحالة، وما دُفع من كل قسط.', 'The schedule: due date, amount, status and what was paid of each installment.'),
      L('سجل الأحداث: الإنشاء والسداد وتغيير المواعيد والتراجع عن المقدم.', 'The event history: creation, payments, date changes and undoing the down payment.'),
    ],
    workflows: [
      {
        title: L('تغيير موعد قسط واحد', 'Move one installment’s date'),
        steps: [
          L('افتح «إدارة القسط» لقسط غير مدفوع ولم يُفوتر بعد.', 'Open “Manage installment” for an unpaid installment that hasn’t been billed.'),
          L('اختر الموعد الجديد واضغط «حفظ الموعد».', 'Pick the new date and press “Save date”.'),
        ],
      },
      {
        title: L('حذف عملية الشراء نهائياً', 'Delete the purchase permanently'),
        steps: [
          L('اضغط «حذف عملية الشراء نهائياً» واقرأ ما سيحدث بالضبط.', 'Press “Delete purchase permanently” and read exactly what will happen.'),
          L('اكتب السبب وأكّد: يُعكس كل سداد مرة واحدة، وتُسجَّل أرصدة دائنة على الكشوف المغلقة، وتُحذف الخطة.', 'Enter a reason and confirm: every payment is reversed once, closed statements receive credits, and the plan is removed.'),
        ],
      },
    ],
    rules: [
      L('إعادة الجدولة تعيد تخطيط أصل الأقساط غير المفوترة فقط.', 'Rescheduling re-plans the principal of unbilled installments only.'),
      L('السداد المبكر يجمع الأقساط المتبقية في قسط تسوية واحد بحسب اتفاقك مع البنك.', 'Early settlement folds the remaining installments into one settlement line, per your agreement with the bank.'),
      L('التراجع عن المقدم يعيد مبلغه إلى الأقساط غير المفوترة بنفس شروط الخطة.', 'Undoing the down payment adds it back to the unbilled installments on the plan’s terms.'),
      L('كل المبالغ بعملة البطاقة، ودفع القسط من محفظة بنفس العملة فقط.', 'Every amount is in the card’s currency, and an installment is paid from a wallet in that currency only.'),
    ],
    cautions: [L('الحذف النهائي لا يمكن التراجع عنه.', 'Permanent deletion can’t be undone.')],
    related: ['installments', 'credit-card-detail'],
    sources: ['apps/web/src/pages/InstallmentPlanPage.tsx', 'apps/web/src/features/credit-cards/installment-line.tsx', 'apps/web/src/features/credit-cards/delete-purchase.tsx'],
    shot: { path: '/credit-cards/installments/{plan}' },
  },
  {
    id: 'associations',
    category: 'obligations',
    routes: ['/associations'],
    title: L('الجمعيات', 'Savings associations (gameya)'),
    summary: L('جمعياتك: القسط، دورك في القبض، ما دفعته وما يتبقى.', 'Your savings associations: the installment, your payout turn, what you paid and what remains.'),
    purpose: L(
      'الجمعية ادخار جماعي شائع. سجّلها لتعرف القسط المستحق كل شهر ومتى يحين دورك، ولتدخل أقساطها في خطة يوم القبض.',
      'A gameya is a common group savings scheme. Record yours to know each month’s installment and when your turn comes, and to include its installments in your payday plan.',
    ),
    elements: [L('بطاقة لكل جمعية: القسط، عدد الأقساط، المدفوع، المتبقي، القسط الحالي، تاريخ الانتهاء، الحالة.', 'A card per association: installment, number of installments, paid, remaining, current installment, end date, status.')],
    workflows: [
      {
        title: L('دفع قسط (كاملاً أو على دفعات)', 'Pay an installment (in full or in parts)'),
        steps: [
          L('افتح الجمعية واضغط تسجيل دفعة، واختر المحفظة.', 'Open the association, record a payment and choose the wallet.'),
          L('يقترح النموذج ما تبقى من القسط الحالي؛ يمكنك دفع جزء منه.', 'The form suggests what is left of the current installment; you can pay part of it.'),
        ],
      },
      {
        title: L('استلام دورك (كاملاً أو على دفعات)', 'Receive your turn (in full or in parts)'),
        steps: [
          L('عندما يحين دورك يظهر زر «استلام الجمعية» بالمبلغ المتبقي؛ أو اضغط «استلام» بجانب الدور في «أدوار الاستلام».', 'When your turn comes, a “Receive” button shows the amount left; or press “Receive” next to the turn under “Collection turns”.'),
          L('راجع المتوقع والمستلم والمتبقي، وأدخل المبلغ الذي استلمته فعلاً (حتى المتبقي) والمحفظة.', 'Check the expected, received and remaining amounts, then enter the amount you actually received (up to what remains) and the wallet.'),
          L('إن استلمت جزءاً يصبح الدور «استُلم جزئياً» ويبقى زر «استلام المتبقي» حتى يكتمل.', 'If you received part of it, the turn becomes “Partly received” and “Receive the rest” stays until it is complete.'),
        ],
      },
    ],
    rules: [
      L('الإجمالي = القسط × عدد الأقساط، والمتبقي = الإجمالي − المدفوع.', 'Total = installment × number of installments; remaining = total − paid.'),
      L('كل دفعة مصروف تحت تصنيف «جمعيات» بالمبلغ المدفوع فعلاً.', 'Each payment is an expense under the «جمعيات» category, for the amount actually paid.'),
      L('كل استلام دخل واحد تحت «استلام جمعيات» بالمبلغ المستلم فعلاً — لا بالمبلغ المتوقع — باسم الجمعية وتاريخ الاستلام، ويزيد رصيد المحفظة مرة واحدة. يُدار من شاشة الجمعيات: حذف الاستلام يحذف دخله.', 'Each collection is one income record under «استلام جمعيات» for the amount actually received — not the expected amount — with the association’s name and the collection date, and raises the wallet once. It is managed from the Associations screen: deleting the collection deletes its income.'),
      L('في التقارير المالية الدقيقة يُستبعد استلام الجمعيات من نسبة الادخار المصححة، كما تُستبعد أقساطها.', 'In the accurate financial reports, association collections are left out of the corrected savings rate, as their installments are.'),
      L('القسط المدفوع جزئياً يبقى «غير مدفوع» حتى يكتمل، والأقساط تُدفع بالترتيب.', 'A partly paid installment stays unpaid until complete, and installments are paid in order.'),
      L('تُختار هنا محافظ عملة حسابك فقط — المبالغ بهذه العملة ولا تُحوَّل.', 'Only wallets in your account’s currency can be chosen here — the amounts are in that currency and are never converted.'),
    ],
    cautions: [L('على الخطة المجانية عدد الجمعيات النشطة محدود؛ تجد حدودك واستخدامك في «الاشتراك»، ولا يُحذف شيء مما سجّلته عند الوصول للحد.', 'On the Free plan the number of active associations is limited; your limits and usage are on the Subscription page, and nothing you recorded is deleted when you reach one.'), L('الدفعة تُرفض إن لم يكفِها رصيد المحفظة.', 'A payment is refused if the wallet doesn’t hold it.')],
    related: ['payday', 'expenses', 'income', 'subscription'],
    sources: ['apps/web/src/pages/AssociationsPage.tsx', 'apps/web/src/features/associations'],
    shot: { path: '/associations' },
    keywords: L('جمعية قبض دور ادخار جماعي', 'gameya rosca savings group turn'),
  },
];
