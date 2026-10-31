import { type GuideTopic, L } from '../types';

const SOURCES = ['apps/web/src/features/freelance'];

export const FREELANCE_TOPICS: GuideTopic[] = [
  {
    id: 'freelance-overview',
    category: 'freelance',
    routes: ['/freelance'],
    title: L('الفريلانس: نظرة عامة', 'Freelance: overview'),
    summary: L('مشاريعك النشطة، قيمة التعاقدات، المحصّل فعلاً، والمتبقي للتحصيل والدفعات المتأخرة.', 'Your active projects, contract value, what you actually collected, what remains to collect and overdue payments.'),
    purpose: L(
      'للعمل الحر صورة مختلفة: الاتفاق ليس فلوساً بعد. هنا ترى ما اتفقت عليه وما وصلك فعلاً وما ينتظرك، والدفعات القريبة أو الفائتة.',
      'Freelance work looks different: an agreement isn’t money yet. Here you see what you agreed, what actually arrived and what is still waiting, plus payments that are due soon or late.',
    ),
    elements: [
      L('مؤشرات: مشاريع نشطة، قيمة التعاقدات («المتفق عليه — ليس نقدية ولا دخلاً»)، المحصّل فعلاً، المتبقي للتحصيل.', 'Indicators: active projects, contract value (“agreed — not cash or income”), actually collected, left to collect.'),
      L('المواعيد النهائية القريبة (خلال 14 يوماً أو فاتت)، والدفعات القادمة والمتأخرة، والتحصيل الشهري لآخر 12 شهراً، وآخر النشاط.', 'Deadlines coming up (within 14 days or past), upcoming and overdue payments, monthly collections over the last 12 months, and recent activity.'),
      L('تبويبات القسم: نظرة عامة، المشاريع، العملاء، الدفعات، الوسوم.', 'Section tabs: overview, projects, clients, payments, tags.'),
    ],
    workflows: [
      {
        title: L('أول مشروع', 'Your first project'),
        steps: [
          L('اضغط «مشروع جديد»، واختر العميل (أو أضفه)، واكتب الاسم والمبلغ المتفق عليه.', 'Press “New project”, choose the client (or add one), and enter the name and agreed amount.'),
          L('أضف مواعيد البداية والتسليم، ثم المراحل والدفعات المتفق عليها من صفحة المشروع.', 'Add the start and deadline, then the stages and agreed payments from the project’s page.'),
        ],
      },
    ],
    rules: [L('العملاء والمشاريع والمراحل والدفعات المستحقة لا تحرك أي فلوس — التحصيل وحده هو المال الفعلي.', 'Clients, projects, stages and payments due move no money — only a collection is real money.')],
    cautions: [],
    related: ['freelance-projects', 'freelance-payments', 'freelance-clients'],
    sources: ['apps/web/src/pages/freelance/FreelanceOverviewPage.tsx', ...SOURCES],
    shot: { path: '/freelance' },
    keywords: L('فريلانس عمل حر عميل مشروع', 'freelance client project contract'),
  },
  {
    id: 'freelance-clients',
    category: 'freelance',
    routes: ['/freelance/clients', '/freelance/clients/:id'],
    title: L('العملاء', 'Clients'),
    summary: L('بيانات عملائك ومشاريع كل عميل وما حصّلته منه وما يتبقى عليه.', 'Your clients’ details, each client’s projects, what you collected from them and what they still owe.'),
    purpose: L('اعرف أي عميل يتأخر في الدفع وأيهم يمثل الجزء الأكبر من دخلك.', 'See which client pays late and which ones make up most of your income.'),
    elements: [L('قائمة العملاء مع البحث والأرشفة، وصفحة لكل عميل بمشاريعه ودفعاته.', 'The clients list with search and archiving, and a page per client with their projects and payments.')],
    workflows: [{ title: L('إضافة عميل', 'Add a client'), steps: [L('اكتب الاسم واختيارياً الشركة ووسيلة التواصل والملاحظات.', 'Enter the name and, optionally, company, contact details and notes.')] }],
    rules: [L('العميل الذي له مشاريع يُؤرشف ولا يُحذف.', 'A client with projects is archived, not deleted.')],
    cautions: [],
    related: ['freelance-projects', 'freelance-overview'],
    sources: ['apps/web/src/pages/freelance/FreelanceClientsPage.tsx', ...SOURCES],
    shot: { path: '/freelance/clients' },
  },
  {
    id: 'freelance-projects',
    category: 'freelance',
    routes: ['/freelance/projects', '/freelance/projects/:id'],
    title: L('المشاريع والمراحل', 'Projects and stages'),
    summary: L('كل مشروع بمراحله ودفعاته المتفق عليها وما حُصّل منها، وحالته ومواعيده.', 'Each project with its stages, its agreed payments and what was collected, its status and dates.'),
    purpose: L(
      'قسّم المشروع إلى مراحل (تصميم، تنفيذ، تسليم) ودفعات (مقدم، دفعة عند التسليم…). إكمال مرحلة لا يعني أن الدفعة وصلت — تسجل التحصيل عند وصول المال.',
      'Split a project into stages (design, build, delivery) and payments (deposit, on delivery…). Completing a stage doesn’t mean the payment arrived — you record a collection when the money comes in.',
    ),
    elements: [
      L('قائمة المشاريع حسب الحالة والعميل والأولوية.', 'The projects list by status, client and priority.'),
      L('صفحة المشروع: المراحل بترتيبها وحالتها، الدفعات المستحقة بمواعيدها، والتحصيلات.', 'The project page: stages in order with their status, payments due with their dates, and collections.'),
    ],
    workflows: [
      {
        title: L('تحصيل دفعة', 'Collect a payment'),
        steps: [
          L('من الدفعة المستحقة اضغط «تحصيل» وأدخل المبلغ والتاريخ.', 'On a payment due, press “Collect” and enter the amount and date.'),
          L('اختر محفظة (يُسجَّل دخلاً فيها) أو «بدون محفظة» (للتسجيل فقط).', 'Choose a wallet (it is recorded as income there) or “no wallet” (record only).'),
        ],
      },
    ],
    rules: [
      L('التحصيل لا يتجاوز ما تبقى من الدفعة، والدفعة الملغاة لا تقبل تحصيلاً.', 'A collection can’t exceed what remains of the payment, and a cancelled payment takes none.'),
      L('التحصيل يُعكس ولا يُعدّل؛ عكس تحصيل في محفظة يحذف دخله.', 'A collection is reversed, never edited; reversing a wallet collection removes its income.'),
    ],
    cautions: [],
    related: ['freelance-payments', 'freelance-clients', 'income'],
    sources: ['apps/web/src/pages/freelance/FreelanceProjectsPage.tsx', 'apps/web/src/pages/freelance/FreelanceProjectDetailPage.tsx', ...SOURCES],
    shot: { path: '/freelance/projects/{project}' },
  },
  {
    id: 'freelance-payments',
    category: 'freelance',
    routes: ['/freelance/payments'],
    title: L('دفعات العمل الحر', 'Freelance payments'),
    summary: L('كل الدفعات المستحقة والمحصّلة عبر كل المشاريع، مع التحصيل الشهري.', 'Every payment due and collected across all projects, with monthly collections.'),
    purpose: L('قائمة متابعة واحدة لما ينتظرك من عملائك وما وصلك منهم.', 'One follow-up list of what your clients owe you and what you received from them.'),
    elements: [L('الدفعات حسب الحالة (قادمة، متأخرة، محصّلة، ملغاة) والمشروع والعميل.', 'Payments by status (upcoming, overdue, collected, cancelled), project and client.')],
    workflows: [],
    rules: [
      L('التحصيل في محفظة يُحتسب دخلاً مرة واحدة في تقاريرك.', 'A collection into a wallet counts once as income in your reports.'),
      L('التحصيل يدخل محفظة بعملة حسابك فقط.', 'A collection goes into a wallet in your account’s currency only.'),
    ],
    cautions: [],
    related: ['freelance-projects', 'income'],
    sources: ['apps/web/src/pages/freelance/FreelancePaymentsPage.tsx', ...SOURCES],
    shot: { path: '/freelance/payments' },
  },
  {
    id: 'freelance-tags',
    category: 'freelance',
    routes: ['/freelance/tags'],
    title: L('وسوم العمل الحر', 'Freelance tags'),
    summary: L('وسوم تصنّف بها العملاء والمشاريع (مثل: تصميم، عميل دائم).', 'Tags to group clients and projects (for example: design, regular client).'),
    purpose: L('لتصفية مشاريعك وعملائك بسرعة حسب نوع العمل.', 'To filter your projects and clients quickly by type of work.'),
    elements: [L('قائمة الوسوم مع عدد استخدام كل وسم.', 'The tags list with how often each one is used.')],
    workflows: [],
    rules: [],
    cautions: [],
    related: ['freelance-projects', 'freelance-clients'],
    sources: ['apps/web/src/pages/freelance/FreelancePaymentsPage.tsx', ...SOURCES],
    shot: { path: '/freelance/tags' },
  },
];
