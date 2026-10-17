import {
  ArrowLeftRight,
  CalendarClock,
  CreditCard,
  ChartColumn,
  Coins,
  HandCoins,
  Landmark,
  type LucideIcon,
  PiggyBank,
  Receipt,
  ScrollText,
  ShieldCheck,
  Target,
  TrendingUp,
  Users,
  Wallet,
} from 'lucide-react';
import { Link } from 'react-router';
import { Card } from '../components/ui/Card';
import { CREATOR } from '../features/settings/AboutSection';

interface Topic {
  icon: LucideIcon;
  title: string;
  to: string;
  points: string[];
}

/** The rules below describe what the calculation engine does; they are documentation, not logic. */
const TOPICS: Topic[] = [
  {
    icon: Wallet,
    title: 'المحافظ والأرصدة',
    to: '/wallets',
    points: [
      'الرصيد لا يُخزَّن، بل يُحسب دائماً: الرصيد الافتتاحي + الدخل − المصروفات + التحويلات الواردة − الصادرة − السلف + ما رُدّ منها + الديون − سدادها − الاستثمارات.',
      'لا يمكن أرشفة محفظة رصيدها ليس صفراً؛ حوّل رصيدها أولاً.',
      'المحفظة الموقوفة تحتفظ برصيدها لكنها لا تقبل عمليات جديدة.',
    ],
  },
  {
    icon: TrendingUp,
    title: 'الدخل',
    to: '/income',
    points: ['كل دخل يزيد رصيد محفظته ويُحتسب في دخل الشهر.', 'التحويلات ورد السلف واستلام الديون لا تُحتسب دخلاً أبداً.'],
  },
  {
    icon: Receipt,
    title: 'المصروفات',
    to: '/expenses',
    points: ['كل مصروف يقلل رصيد محفظته ويُحتسب في الصرف الفعلي لتصنيفه في الميزانية.', 'أقساط الجمعيات تُسجَّل مصروفاً تحت تصنيف «جمعيات» تلقائياً.'],
  },
  {
    icon: ArrowLeftRight,
    title: 'التحويلات',
    to: '/transfers',
    points: [
      'التحويل ينقل المال بين محفظتين: إجمالي أموالك لا يتغير، ولا يؤثر على الدخل أو المصروفات.',
      'رسوم التحويل تُضبط لكل محفظة من إعداداتها: الرسوم = الثابتة + المتغيرة (نسبة أو مبلغ لكل شريحة)، ثم تُحصر بين الحد الأدنى والأقصى · تُسجل مصروفاً تحت «رسوم التحويل» على المحفظة التي تدفعها، وتُراجَع قبل تأكيد التحويل.',
    ],
  },
  {
    icon: HandCoins,
    title: 'السلف',
    to: '/loans',
    points: [
      'السلفة تقلل المحفظة وتزيد المبالغ التي لك عند الآخرين، وليست مصروفاً.',
      'تبقى «لم تُرد» حتى يُرد المبلغ كاملاً، ثم تصبح «تم ردها». الرد ليس دخلاً.',
      'لسلفة أعطيتها قبل استخدام التطبيق اختر «تسجيل فقط»: تُتابع دون خصم من أي محفظة.',
    ],
  },
  {
    icon: Landmark,
    title: 'الديون',
    to: '/debts',
    points: [
      'الدين يزيد المحفظة ويزيد ما عليك، وليس دخلاً.',
      'يبقى «لسه عليا» حتى يُسدد كاملاً ثم يصبح «اتسددت». السداد ليس مصروفاً عادياً.',
      'لدين استلمته من قبل (وربما صرفته) اختر «تسجيل فقط — بدون التأثير على المحافظ»: لا يُضاف لأي محفظة، وكل سداد لاحق يُخصم من المحفظة التي تختارها.',
    ],
  },
  {
    icon: Users,
    title: 'الجمعيات',
    to: '/associations',
    points: [
      'نظام الجمعية شهري أو كل أسبوعين أو أسبوعي، وفي كل فترة قسط واحد. القسط لكل فترة = عدد الأفراد × قيمة الفرد.',
      'الإجمالي (مبلغ الاستلام) = القسط × عدد الفترات · المدفوع = رقم القسط الحالي × القسط · المتبقي = الإجمالي − المدفوع.',
      'الفترة k تبدأ بعد (k − 1) شهر أو أسبوعين أو أسبوع من تاريخ البداية، وتاريخ الانتهاء هو موعد آخر قسط.',
      'لكل حصة دور استلام مستقل في فترة مختلفة. الدور الواحد يستلم (عدد الفترات × قيمة الحصة)، ونصف الحصة يستلم نصفه؛ ومجموع الأدوار = كل ما دفعته.',
      'استلام الجمعية يزيد رصيد المحفظة ولا يُحتسب دخلاً، لأن الأقساط سُجلت مصروفات بالفعل؛ ولا يتجاوز مجموع المستلم إجمالي الجمعية.',
    ],
  },
  {
    icon: PiggyBank,
    title: 'الميزانية',
    to: '/budget',
    points: [
      'الصرف الفعلي = مجموع مصروفات التصنيف في الشهر · المتبقي = الميزانية − الفعلي · الاستخدام = الفعلي ÷ الميزانية.',
      'تنبيه عند 80% أو أكثر، و«فوق الميزانية» عند تجاوز 100%. الميزانية الصفرية لا تُحسب لها نسبة.',
    ],
  },
  {
    icon: Target,
    title: 'تخطيط الدخل',
    to: '/income-planning',
    points: ['قارن الدخل المتوقع لكل شهر بالدخل الفعلي المسجل: مطابق، أعلى، أو أقل من المتوقع.'],
  },
  {
    icon: CreditCard,
    title: 'بطاقات الائتمان',
    to: '/credit-cards',
    points: [
      'كل بطاقة مستقلة بحدها وإعداداتها ومشترياتها وكشوفها وسدادها. لا تُدخل رقم البطاقة كاملاً — آخر 4 أرقام فقط للتمييز.',
      'الشراء بالبطاقة يُسجَّل مصروفاً مرة واحدة دون خصم من محافظك، والسداد ينقل المال من محفظتك إلى البطاقة دون مصروف جديد.',
      'طريقة حساب موعد السداد تحددها أنت لكل بطاقة: بعد عدد أيام من كل شراء، أو كشف شهري وموعد سداد. الكشوف المغلقة تحتفظ بأرقامها.',
    ],
  },
  {
    icon: CalendarClock,
    title: 'يوم القبض',
    to: '/payday',
    points: [
      'حدد جدول مرتبك: مرة أو مرتين في الشهر، كل أسبوع، كل أسبوعين أو مواعيد مخصصة، ومبلغ كل قبض. بدون جدول تُستخدم أيام 1 و 16 بنصف الدخل المتوقع.',
      'أضف خصومات القبض (مبلغ ثابت أو نسبة أو متغير) وحدد من أي قبض تُخصم. المعاملات المتكررة تظهر في فترة القبض التي يقع فيها موعدها.',
      'الأرقام المخططة تقديرية ولا تغيّر أي رصيد. أكّد استلام المرتب ودفع الخصومات لتُسجَّل كعمليات حقيقية — مرة واحدة فقط.',
    ],
  },
  {
    icon: Coins,
    title: 'الذهب',
    to: '/gold',
    points: [
      'سعر الجرام المدفوع = سعر الشراء ÷ الوزن · العمولة = (سعر الجرام المدفوع − سعر الذهب) × الوزن.',
      'قيمة البيع الحالية من حاسبة الذهب (سعر البيع لنفس الوزن، عيار 24) أو من قائمة أسعار الأوزان، والربح غير المحقق = قيمة البيع − سعر الشراء. القطعة بلا سعر تُحسب بسعر شرائها. الذهب استثمار وليس مصروفاً.',
    ],
  },
  {
    icon: ScrollText,
    title: 'الشهادات البنكية',
    to: '/certificates',
    points: [
      'دورية صرف العائد: شهري أو ربع سنوي أو نصف سنوي أو سنوي أو مرة واحدة في نهاية المدة · عائد كل صرفة = الأصل × العائد السنوي × أشهر الصرفة ÷ 12 · إجمالي العائد = الأصل × العائد السنوي × السنوات.',
      'تاريخ الإصدار = الاستحقاق − المدة · آخر عائد يقع في تاريخ الاستحقاق نفسه. استلام العائد يُسجَّل دخلاً.',
      'محفظة استلام العائد ومحفظة استلام الأصل تُحددان لكل شهادة · لا يُضاف أي مبلغ قبل تأكيد الاستلام · تغيير المحفظة يسري على العوائد غير المستلمة من تاريخ تختاره، ولا يغيّر ما استُلم.',
      'نوع العائد: ثابت، أو متغير (تسجّل كل تغيير من تفاصيل الشهادة)، أو مرتبط بسعر المركزي (السعر المرجعي + هامش)، أو متناقص (نسبة لكل سنة) · النسبة الجديدة تسري من أول شهر عائد يبدأ في تاريخها أو بعده، ويُعاد حساب العوائد التي لم تُستلم فقط.',
    ],
  },
  {
    icon: ChartColumn,
    title: 'لوحة التحكم والتقارير',
    to: '/reports/monthly',
    points: [
      'لوحة التحكم والتقرير الشهري والسنوي ومعاملات الشهر تستخدم نفس محرك الحساب، فأرقامها متطابقة دائماً.',
      'صافي المركز المالي = المحافظ + السلف + الاستثمارات − الديون.',
    ],
  },
];

export function HelpPage() {
  return (
    <div className="flex flex-col gap-6">
      <Card className="relative overflow-hidden p-6">
        <div className="absolute -start-16 -top-16 size-48 rounded-full bg-brand-500/10 blur-3xl" aria-hidden />
        <div className="relative flex items-start gap-4">
          <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700 ring-1 ring-inset ring-brand-200/70 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/20">
            <ShieldCheck className="size-6" />
          </span>
          <div>
            <h2 className="text-lg font-extrabold text-slate-900 dark:text-white">كيف يعمل «مالي»</h2>
            <p className="mt-1 max-w-2xl text-sm leading-7 text-slate-500">
              كل الأرقام تُحسب من العمليات التي تسجلها، بدقة عشرية كاملة بالجنيه المصري وبتوقيت القاهرة. لا توجد أرصدة مُدخلة يدوياً، لذلك تبقى كل الشاشات متطابقة.
            </p>
          </div>
        </div>
      </Card>

      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {TOPICS.map(({ icon: Icon, title, to, points }) => (
          <Link key={title} to={to} className="group block focus-visible:outline-none">
            <Card interactive className="h-full p-5 group-focus-visible:ring-2 group-focus-visible:ring-brand-500">
              <div className="mb-3 flex items-center gap-2.5">
                <span className="grid size-8 place-items-center rounded-lg bg-slate-100 text-slate-500 transition-colors group-hover:text-brand-600 dark:bg-slate-800 dark:text-slate-400 dark:group-hover:text-brand-400">
                  <Icon className="size-4" />
                </span>
                <h3 className="text-[15px] font-bold text-slate-900 dark:text-white">{title}</h3>
              </div>
              <ul className="flex flex-col gap-2">
                {points.map((p) => (
                  <li key={p} className="flex gap-2 text-[13px] leading-6 text-slate-600 dark:text-slate-400">
                    <span className="mt-2.5 size-1 shrink-0 rounded-full bg-slate-300 dark:bg-slate-600" aria-hidden />
                    {p}
                  </li>
                ))}
              </ul>
            </Card>
          </Link>
        ))}
      </div>

      <p className="text-center text-xs text-slate-400 dark:text-slate-500">
        صُمّمت هذه المنصة وطُوّرت بواسطة {CREATOR.name} ·{' '}
        <Link to="/settings/about" className="font-semibold text-brand-700 hover:underline dark:text-brand-300">
          عن المطوّر
        </Link>
      </p>
    </div>
  );
}
