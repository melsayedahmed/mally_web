/**
 * The public landing page at "/" (signed in or out). Copy:
 * features/landing/content.ts; feature cards: the guide registry's titles and
 * summaries; pictures: the guide's real screenshots of a demo account, so the
 * page shows the product as it is today.
 */
import { t } from '@pfm/shared';
import {
  ArrowLeft,
  BookOpen,
  CalendarClock,
  Check,
  ChevronDown,
  FileSpreadsheet,
  Gauge,
  Languages,
  Layers,
  type LucideIcon,
  Search,
  ShieldCheck,
  Sigma,
  Sparkles,
  Tags,
  UserCog,
  Users,
  FolderKanban,
  Wallet,
  Cloud,
  Gem,
  Receipt,
  Crown,
  ArrowLeftRight,
  Bot,
  BellRing,
  ChartCandlestick,
  ChartNoAxesCombined,
  Radar,
  Smartphone,
  Zap,
} from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { ALL_NAV_ITEMS, APP_HOME } from '../components/layout/navigation';
import { buttonClass } from '../components/ui/Button';
import { GUIDE_CATEGORIES, GUIDE_TOPICS, categoryById, topicById, topicsIn } from '../features/guide/registry';
import { DeviceShot, DeviceToggle, useDevice } from '../features/guide/shots';
import { L, loc } from '../features/guide/types';
import { BENEFITS, FAQ_GROUPS, FEATURE_CATALOG, HERO, MOBILE_APP, MODULES, PLANS, STEPS, TOUR_TOPICS, TRUST, USE_CASES } from '../features/landing/content';
import { PublicFooter, PublicHeader, usePageMeta } from '../features/landing/chrome';
import { cn } from '../lib/cn';
import { pageLanguage } from '../lib/locale';
import { useAuth } from '../state/auth';

const BENEFIT_ICONS = [Sigma, Layers, CalendarClock, ShieldCheck];

/** A feature card's icon: the app's own sidebar icon for that page, else a close match. */
const ICON_FALLBACK: Record<string, LucideIcon> = {
  onboarding: Sparkles,
  'freelance-clients': Users,
  'freelance-projects': FolderKanban,
  'freelance-payments': Receipt,
  'language-currency': Languages,
  'account-security': UserCog,
  'master-data': Tags,
  clouds: Cloud,
  'gold-report': Gem,
  'import-export': FileSpreadsheet,
  'exchange-rates': ArrowLeftRight,
  'ai-clients': Bot,
  'investment-intelligence': Radar,
  'intelligence-performance': ChartNoAxesCombined,
  'thndr-import': FileSpreadsheet,
  'market-data': ChartCandlestick,
};
function topicIcon(id: string): LucideIcon {
  const route = topicById(id)?.routes[0];
  return ALL_NAV_ITEMS.find((i) => i.path === route)?.icon ?? ICON_FALLBACK[id] ?? Wallet;
}

/** Arrow keys / Home / End move between tabs (automatic activation); left / right follow the reading direction. */
function useTabKeys<T extends string>(ids: T[], active: T, select: (id: T) => void, idPrefix: string) {
  return (e: KeyboardEvent) => {
    const rtl = pageLanguage() === 'ar';
    const step = ({ ArrowLeft: rtl ? 1 : -1, ArrowRight: rtl ? -1 : 1, ArrowDown: 1, ArrowUp: -1 } as Record<string, number>)[e.key];
    const i = ids.indexOf(active);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? ids.length - 1 : step !== undefined ? (i + step + ids.length) % ids.length : -1;
    if (next < 0) return;
    e.preventDefault();
    select(ids[next]!);
    document.getElementById(`${idPrefix}${ids[next]}`)?.focus();
  };
}

/** Fades a section in as it scrolls into view (instantly visible without IntersectionObserver or with reduced motion). */
function Reveal({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(
    () => typeof IntersectionObserver === 'undefined' || typeof window === 'undefined' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true,
  );
  useEffect(() => {
    if (shown || !ref.current) return;
    const io = new IntersectionObserver(([entry]) => entry?.isIntersecting && setShown(true), { rootMargin: '0px 0px -10% 0px' });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [shown]);
  return (
    <div ref={ref} className={cn('transition-[opacity,transform] duration-700 ease-out', shown ? 'translate-y-0 opacity-100' : 'translate-y-6 opacity-0', className)}>
      {children}
    </div>
  );
}

function SectionHeading({ id, eyebrow, title, body }: { id: string; eyebrow: string; title: string; body?: string }) {
  return (
    <div className="mx-auto max-w-2xl text-center">
      <p className="inline-flex items-center gap-2 text-sm font-bold text-brand-700 dark:text-brand-300">
        <span className="h-px w-6 bg-current opacity-50" aria-hidden />
        {eyebrow}
        <span className="h-px w-6 bg-current opacity-50" aria-hidden />
      </p>
      <h2 id={id} className="mt-3 text-[1.7rem] font-extrabold leading-tight tracking-tight text-slate-900 sm:text-4xl dark:text-white">
        {title}
      </h2>
      {body && <p className="mt-4 text-[15px] leading-7 text-slate-600 sm:text-base sm:leading-8 dark:text-slate-400">{body}</p>}
    </div>
  );
}

const LINK = 'inline-flex items-center gap-1 rounded text-sm font-semibold text-brand-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50 dark:text-brand-300';
const BIG = 'h-12! px-6! text-[15px]!';

function Hero({ signedIn }: { signedIn: boolean }) {
  return (
    <section aria-labelledby="hero-title" className="relative overflow-hidden">
      <div className="pointer-events-none absolute -top-48 start-1/2 size-[46rem] -translate-x-1/2 rounded-full bg-brand-500/15 blur-3xl rtl:translate-x-1/2 dark:bg-brand-400/10" aria-hidden />
      <div className="pointer-events-none absolute -bottom-40 -start-40 size-[30rem] rounded-full bg-sky-500/10 blur-3xl dark:bg-sky-400/5" aria-hidden />
      <div
        className="pointer-events-none absolute inset-0 opacity-[0.35] [background-image:linear-gradient(to_right,rgb(148_163_184/0.12)_1px,transparent_1px),linear-gradient(to_bottom,rgb(148_163_184/0.12)_1px,transparent_1px)] [background-size:48px_48px] [mask-image:radial-gradient(ellipse_at_top,black_30%,transparent_75%)]"
        aria-hidden
      />
      <div className="relative mx-auto grid max-w-6xl items-center gap-12 px-4 pb-20 pt-12 sm:px-6 lg:grid-cols-[1fr_1.15fr] lg:pb-28 lg:pt-20">
        <div className="animate-fade-up">
          <p className="inline-flex items-center gap-2 rounded-full border border-brand-200/70 bg-brand-50/80 px-3 py-1 text-xs font-bold text-brand-800 dark:border-brand-500/25 dark:bg-brand-500/10 dark:text-brand-200">
            <span className="relative flex size-2" aria-hidden>
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-brand-400 opacity-60 motion-reduce:hidden" />
              <span className="relative inline-flex size-2 rounded-full bg-brand-500" />
            </span>
            {loc(HERO.eyebrow)}
          </p>
          <h1 id="hero-title" className="mt-5 text-[2.15rem] font-extrabold leading-[1.3] tracking-tight text-slate-900 sm:text-5xl sm:leading-[1.25] dark:text-white">
            {loc(HERO.title)}{' '}
            <span className="bg-gradient-to-l from-brand-500 to-emerald-700 bg-clip-text text-transparent dark:from-brand-300 dark:to-emerald-500">{loc(HERO.highlight)}</span>
          </h1>
          <p className="mt-5 max-w-xl text-base leading-8 text-slate-600 sm:text-lg dark:text-slate-300">{loc(HERO.body)}</p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Link to={signedIn ? APP_HOME : '/register'} className={buttonClass('primary', 'md', `${BIG} gap-2 shadow-lg shadow-brand-600/25`)}>
              {loc(signedIn ? HERO.openApp : HERO.primary)}
              <ArrowLeft className="size-4" aria-hidden />
            </Link>
            <a href="#features" className={buttonClass('secondary', 'md', BIG)}>
              {loc(HERO.secondary)}
            </a>
          </div>
          <Link to="/guide" className={cn(LINK, 'mt-5')}>
            <BookOpen className="size-4" aria-hidden />
            {loc(HERO.guide)}
          </Link>
          <ul className="mt-6 flex flex-wrap gap-x-5 gap-y-2 text-sm text-slate-500 dark:text-slate-400">
            {HERO.notes.map((n) => (
              <li key={n.en} className="flex items-center gap-1.5">
                <Check className="size-4 shrink-0 text-brand-600 dark:text-brand-400" aria-hidden />
                {loc(n)}
              </li>
            ))}
          </ul>
        </div>
        <div className="relative animate-fade-in pb-10 lg:pb-0">
          <div className="absolute -inset-4 rounded-[2rem] bg-gradient-to-br from-brand-500/20 via-transparent to-sky-500/10 blur-2xl" aria-hidden />
          <DeviceShot topicId="dashboard" device="desktop" alt={t('لوحة تحكم مالي على الكمبيوتر')} priority className="relative" />
          <div className="absolute -bottom-8 end-2 hidden w-[26%] max-w-[160px] animate-float sm:block lg:-bottom-12 lg:-end-4">
            {/* The Android app's home screen on its demo data (rendered by the app repo's store/tool/store_art_test.dart). */}
            <DeviceShot
              topicId="dashboard"
              device="mobile"
              alt={loc(L('الصفحة الرئيسية في تطبيق مالي للموبايل', 'The home screen of the Mali mobile app'))}
              image={{ src: `/landing/app/${pageLanguage() === 'en' ? 'en' : 'ar'}-phone.webp`, width: 780, height: 1688 }}
              priority
              phoneSize="w-full"
            />
          </div>
        </div>
      </div>
    </section>
  );
}

function Modules() {
  return (
    <section aria-label={t('ما يمكنك متابعته')} className="border-y border-slate-200/70 bg-slate-50/60 py-6 dark:border-slate-800/70 dark:bg-slate-900/40">
      <ul className="mx-auto flex max-w-6xl flex-wrap justify-center gap-2 px-4 sm:px-6">
        {MODULES.map((m) => (
          <li key={m.en} className="rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-sm font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
            {loc(m)}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Benefits() {
  return (
    <section aria-labelledby="benefits-title" className="mx-auto max-w-6xl px-4 py-20 sm:px-6 lg:py-24">
      <SectionHeading id="benefits-title" eyebrow={t('لماذا مالي')} title={t('صُمم ليجعل أرقامك واضحة ومضمونة')} />
      <Reveal className="mt-12 grid gap-4 sm:grid-cols-2">
        {BENEFITS.map((b, i) => {
          const Icon = BENEFIT_ICONS[i] ?? Check;
          return (
            <article key={b.topic} className="group rounded-2xl border border-slate-200 bg-white p-6 transition duration-300 hover:-translate-y-1 hover:border-brand-300 hover:shadow-xl hover:shadow-brand-900/5 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-brand-500/40">
              <span className="grid size-11 place-items-center rounded-xl bg-brand-50 text-brand-700 ring-1 ring-inset ring-brand-200/70 transition group-hover:scale-105 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/20">
                <Icon className="size-5" aria-hidden />
              </span>
              <h3 className="mt-4 text-lg font-bold text-slate-900 dark:text-white">{loc(b.title)}</h3>
              <p className="mt-2 text-[15px] leading-7 text-slate-600 dark:text-slate-400">{loc(b.body)}</p>
              <Link to={b.topic === 'privacy' ? '/privacy' : `/guide/${b.topic}`} className={cn(LINK, 'mt-4')}>
                {t('اعرف أكثر')}
                <ArrowLeft className="size-4" aria-hidden />
              </Link>
            </article>
          );
        })}
      </Reveal>
    </section>
  );
}

const APP_POINT_ICONS = [Smartphone, BellRing, ChartNoAxesCombined, Zap];

/** The Android app: coming soon on Google Play, so no download button yet. */
function MobileApp() {
  const lang = pageLanguage() === 'en' ? 'en' : 'ar';
  return (
    <section id="app" aria-labelledby="app-title" className="mx-auto max-w-6xl scroll-mt-20 px-4 pb-20 sm:px-6 lg:pb-24">
      <Reveal className="relative overflow-hidden rounded-3xl border border-brand-200/70 bg-gradient-to-br from-brand-50 via-white to-emerald-50/60 p-6 sm:p-10 dark:border-brand-500/20 dark:from-brand-500/10 dark:via-slate-900 dark:to-slate-950">
        <div className="pointer-events-none absolute -end-32 -top-32 size-96 rounded-full bg-brand-500/15 blur-3xl" aria-hidden />
        <div className="relative grid items-center gap-10 lg:grid-cols-[1fr_1.05fr]">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-bold text-brand-700 dark:text-brand-300">{loc(MOBILE_APP.eyebrow)}</p>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-900 px-3 py-1 text-xs font-bold text-white dark:bg-white dark:text-slate-900">
                <svg viewBox="0 0 24 24" className="size-3.5" aria-hidden>
                  <path fill="currentColor" d="M3.6 2.3 13.4 12l-9.8 9.7a1.6 1.6 0 0 1-.6-1.3V3.6c0-.5.2-1 .6-1.3Zm11 8.5 2.7-2.7 3.4 2c.9.5.9 1.8 0 2.3l-3.4 2-2.7-2.7Zm-1.2-1.2L5 1.4l10.6 6.1-2.2 2.1Zm0 2.8 2.2 2.1L5 20.6l8.4-8.2Z" />
                </svg>
                {loc(MOBILE_APP.badge)}
              </span>
            </div>
            <h2 id="app-title" className="mt-4 text-2xl font-extrabold leading-tight tracking-tight text-slate-900 sm:text-[2rem] dark:text-white">
              {loc(MOBILE_APP.title)}
            </h2>
            <p className="mt-4 text-[15px] leading-7 text-slate-600 sm:text-base sm:leading-8 dark:text-slate-300">{loc(MOBILE_APP.body)}</p>
            <ul className="mt-7 grid gap-4 sm:grid-cols-2">
              {MOBILE_APP.points.map((p, i) => {
                const Icon = APP_POINT_ICONS[i] ?? Check;
                return (
                  <li key={p.title.en} className="flex gap-3">
                    <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-white text-brand-700 shadow-xs ring-1 ring-inset ring-brand-200/70 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/20">
                      <Icon className="size-5" aria-hidden />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[15px] font-bold text-slate-900 dark:text-white">{loc(p.title)}</span>
                      <span className="mt-1 block text-sm leading-6 text-slate-600 dark:text-slate-400">{loc(p.body)}</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
          <figure>
            <div className="flex items-end justify-center gap-3 sm:gap-4">
              {MOBILE_APP.shots.map((shot, i) => (
                <img
                  key={shot.file}
                  src={`/landing/app/${lang}-${shot.file}.webp`}
                  alt={loc(shot.alt)}
                  width={540}
                  height={960}
                  loading="lazy"
                  decoding="async"
                  className={cn(
                    'w-[31%] max-w-[210px] rounded-2xl shadow-xl shadow-brand-900/15 ring-1 ring-slate-900/5 dark:ring-white/10',
                    i === 1 ? 'mb-6 sm:mb-10' : '',
                  )}
                />
              ))}
            </div>
            <figcaption className="mt-4 text-center text-xs text-slate-500 dark:text-slate-400">{loc(MOBILE_APP.note)}</figcaption>
          </figure>
        </div>
      </Reveal>
    </section>
  );
}

function Features() {
  const ids = FEATURE_CATALOG.map((g) => g.category);
  const [active, setActive] = useState(ids[0]!);
  const onKeyDown = useTabKeys(ids, active, setActive, 'feature-tab-');
  const group = FEATURE_CATALOG.find((g) => g.category === active)!;
  const category = categoryById(active);
  const total = FEATURE_CATALOG.reduce((n, g) => n + g.features.length, 0);
  return (
    <section id="features" aria-labelledby="features-title" className="scroll-mt-20 bg-slate-50/70 py-20 lg:py-24 dark:bg-slate-900/30">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <SectionHeading
          id="features-title"
          eyebrow={t('المزايا')}
          title={t('كل ما يخص فلوسك، في تطبيق واحد')}
          body={loc(L(`${total} ميزة في ${ids.length} أقسام — من مصروف اليوم إلى محفظة البورصة، كل قسم بقواعده الصحيحة وكلها مرتبطة ببعضها.`, `${total} features in ${ids.length} areas — from today’s expense to your stock portfolio, each with its proper rules, all connected.`))}
        />
        <div className="mt-12 grid gap-6 lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-10">
          <div role="tablist" aria-label={loc(L('أقسام المزايا', 'Feature areas'))} onKeyDown={onKeyDown} className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1 lg:mx-0 lg:flex-col lg:overflow-visible lg:px-0">
            {FEATURE_CATALOG.map((g) => {
              const c = categoryById(g.category);
              const selected = g.category === active;
              return (
                <button
                  key={g.category}
                  type="button"
                  role="tab"
                  id={`feature-tab-${g.category}`}
                  aria-selected={selected}
                  aria-controls="feature-panel"
                  tabIndex={selected ? 0 : -1}
                  onClick={() => setActive(g.category)}
                  className={cn(
                    'flex shrink-0 items-center justify-between gap-3 whitespace-nowrap rounded-xl px-4 py-2.5 text-start text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50',
                    selected ? 'bg-white text-slate-900 shadow-sm ring-1 ring-slate-200 dark:bg-slate-800 dark:text-white dark:ring-slate-700' : 'text-slate-600 hover:bg-white/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/60 dark:hover:text-white',
                  )}
                >
                  {loc(g.label ?? c.title)}
                  <span className={cn('rounded-full px-2 py-0.5 text-xs tabular-nums', selected ? 'bg-brand-600 text-white' : 'bg-slate-200/70 text-slate-600 dark:bg-slate-700 dark:text-slate-300')}>{g.features.length}</span>
                </button>
              );
            })}
          </div>
          <div id="feature-panel" role="tabpanel" aria-labelledby={`feature-tab-${active}`} tabIndex={0} className="min-w-0 rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50">
            <p className="text-[15px] leading-7 text-slate-600 dark:text-slate-400">{loc(category.summary)}</p>
            <ul key={active} className="mt-5 grid animate-fade-up gap-3 sm:grid-cols-2">
              {group.features.map((f) => {
                const topic = topicById(f.topic)!;
                const Icon = topicIcon(f.topic);
                return (
                  <li key={f.topic}>
                    <Link
                      to={`/guide/${f.topic}`}
                      className="group flex h-full gap-4 rounded-2xl border border-slate-200 bg-white p-5 transition duration-200 hover:-translate-y-0.5 hover:border-brand-300 hover:shadow-lg hover:shadow-brand-900/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-brand-500/40"
                    >
                      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700 ring-1 ring-inset ring-brand-200/70 transition group-hover:bg-brand-600 group-hover:text-white dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/20">
                        <Icon className="size-5" aria-hidden />
                      </span>
                      <span className="min-w-0">
                        <span className="block font-bold text-slate-900 group-hover:text-brand-700 dark:text-white dark:group-hover:text-brand-300">{loc(f.title ?? topic.title)}</span>
                        <span className="mt-1 block text-sm leading-6 text-slate-600 dark:text-slate-400">{loc(topic.summary)}</span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
            <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3">
              <Link to={`/guide#cat-${active}`} className={LINK}>
                {loc(L(`شرح «${loc(category.title)}» في الدليل`, `“${loc(category.title)}” in the guide`))}
                <ArrowLeft className="size-4" aria-hidden />
              </Link>
              <Link to="/guide" className={buttonClass('secondary', 'sm')}>
                <BookOpen className="me-1.5 size-4" aria-hidden />
                {loc(L('استكشف كل المزايا في الدليل', 'Explore all features in the guide'))}
              </Link>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function UseCases() {
  return (
    <section id="use-cases" aria-labelledby="use-cases-title" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-20 sm:px-6 lg:py-24">
      <SectionHeading
        id="use-cases-title"
        eyebrow={loc(L('لمن صُمم مالي', 'Who it’s for'))}
        title={loc(L('أياً كانت طريقتك في إدارة فلوسك', 'However you manage your money'))}
        body={loc(L('حالات حقيقية من الحياة اليومية، ولكل منها الشاشة التي تتعامل معها — الصور من حساب تجريبي.', 'Real everyday situations, each with the screen that handles it — pictures from a demo account.'))}
      />
      <Reveal className="mt-12 grid gap-5 md:grid-cols-2 lg:grid-cols-3">
        {USE_CASES.map((u) => (
          <article key={u.topic} className="group flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white transition duration-300 hover:-translate-y-1 hover:shadow-xl hover:shadow-slate-900/10 dark:border-slate-800 dark:bg-slate-900">
            <div className="relative aspect-[16/9] overflow-hidden border-b border-slate-200 bg-slate-100 dark:border-slate-800 dark:bg-slate-800">
              <DeviceShot topicId={u.topic} device="desktop" alt={loc(topicById(u.topic)!.title)} className="rounded-none! border-0! shadow-none! transition duration-500 group-hover:scale-[1.03]" />
            </div>
            <div className="flex flex-1 flex-col p-5">
              <h3 className="text-lg font-bold text-slate-900 dark:text-white">{loc(u.title)}</h3>
              <p className="mt-2 text-sm leading-6 text-slate-600 dark:text-slate-400">{loc(u.body)}</p>
              <ul className="mt-4 flex flex-col gap-1.5">
                {u.points.map((p) => (
                  <li key={p.en} className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-300">
                    <Check className="mt-0.5 size-4 shrink-0 text-brand-600 dark:text-brand-400" aria-hidden />
                    {loc(p)}
                  </li>
                ))}
              </ul>
              <Link to={`/guide/${u.topic}`} className={cn(LINK, 'mt-auto pt-5')}>
                {t('شاهد الشرح المصوّر')}
                <ArrowLeft className="size-4" aria-hidden />
              </Link>
            </div>
          </article>
        ))}
      </Reveal>
    </section>
  );
}

function Tour() {
  const [active, setActive] = useState(TOUR_TOPICS[0]!);
  const [device, setDevice] = useDevice();
  const onKeyDown = useTabKeys(TOUR_TOPICS, active, setActive, 'tour-tab-');
  const topic = topicById(active)!;
  return (
    <section id="tour" aria-labelledby="tour-title" className="scroll-mt-20 bg-slate-50/70 py-20 lg:py-24 dark:bg-slate-900/30">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <SectionHeading id="tour-title" eyebrow={t('جولة تفاعلية')} title={t('شاهد التطبيق كما هو')} body={t('صور حقيقية من التطبيق لحساب تجريبي — على الكمبيوتر والموبايل.')} />
        <div className="mt-10 flex flex-col gap-6">
          <div className="flex flex-col items-center gap-4">
            <div role="tablist" aria-label={t('صفحات الجولة')} onKeyDown={onKeyDown} className="flex max-w-full gap-1 overflow-x-auto rounded-2xl bg-slate-200/60 p-1 dark:bg-slate-800/80">
              {TOUR_TOPICS.map((id) => {
                const tt = topicById(id)!;
                return (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    id={`tour-tab-${id}`}
                    aria-selected={active === id}
                    aria-controls="tour-panel"
                    tabIndex={active === id ? 0 : -1}
                    onClick={() => setActive(id)}
                    className={cn(
                      'whitespace-nowrap rounded-xl px-3.5 py-2 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50',
                      active === id ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white' : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200',
                    )}
                  >
                    {loc(tt.title).split(':')[0]}
                  </button>
                );
              })}
            </div>
            <DeviceToggle device={device} onChange={setDevice} />
          </div>
          <div id="tour-panel" role="tabpanel" aria-labelledby={`tour-tab-${active}`} className="grid items-start gap-8 lg:grid-cols-[1.6fr_1fr]">
            <DeviceShot key={`${active}-${device}`} topicId={active} device={device} alt={loc(topic.title)} className="animate-fade-in" />
            <div className="lg:pt-4">
              <h3 className="text-xl font-extrabold text-slate-900 dark:text-white">{loc(topic.title)}</h3>
              <p className="mt-3 text-[15px] leading-7 text-slate-600 dark:text-slate-400">{loc(topic.purpose)}</p>
              <ul className="mt-5 flex flex-col gap-2.5">
                {topic.elements.slice(0, 3).map((e) => (
                  <li key={e.en} className="flex items-start gap-2.5 text-sm leading-6 text-slate-700 dark:text-slate-300">
                    <Check className="mt-1 size-4 shrink-0 text-brand-600 dark:text-brand-400" aria-hidden />
                    {loc(e)}
                  </li>
                ))}
              </ul>
              <Link to={`/guide/${active}`} className={buttonClass('secondary', 'md', 'mt-6')}>
                {t('اقرأ الشرح كاملاً')}
              </Link>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function GuidePreview() {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  return (
    <section id="guide" aria-labelledby="guide-title" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-20 sm:px-6 lg:py-24">
      <Reveal className="grid gap-10 overflow-hidden rounded-3xl border border-slate-200 bg-gradient-to-br from-white to-slate-50 p-6 sm:p-10 lg:grid-cols-[1fr_1.1fr] dark:border-slate-800 dark:from-slate-900 dark:to-slate-950">
        <div>
          <span className="grid size-12 place-items-center rounded-2xl bg-brand-50 text-brand-700 ring-1 ring-inset ring-brand-200/70 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/20">
            <BookOpen className="size-6" aria-hidden />
          </span>
          <h2 id="guide-title" className="mt-5 text-2xl font-extrabold tracking-tight text-slate-900 sm:text-3xl dark:text-white">
            {t('دليل الاستخدام المصوّر')}
          </h2>
          <p className="mt-3 text-[15px] leading-7 text-slate-600 dark:text-slate-400">
            {loc(
              L(
                `${GUIDE_TOPICS.length} موضوعاً تشرح كل صفحة في التطبيق بصورتها الحقيقية على الكمبيوتر والموبايل: لماذا تستخدمها، وما على الشاشة، وخطوات المهام، والقواعد التي تُحسب بها الأرقام.`,
                `${GUIDE_TOPICS.length} topics that explain every page of the app with its real screenshot on desktop and mobile: why you use it, what is on the screen, the steps of each task, and the rules behind the numbers.`,
              ),
            )}
          </p>
          <form
            role="search"
            className="mt-6 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              navigate(q.trim() ? `/guide?q=${encodeURIComponent(q.trim())}` : '/guide');
            }}
          >
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
              <input
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder={t('ابحث في الدليل… (مثال: تحويل، جمعية، ذهب)')}
                aria-label={t('ابحث في الدليل')}
                className="h-11 w-full rounded-xl border border-slate-200 bg-white ps-9 pe-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>
            <button type="submit" className={buttonClass('primary', 'md', 'h-11!')}>
              {loc(L('ابحث', 'Search'))}
            </button>
          </form>
          <Link to="/guide" className={cn(LINK, 'mt-5')}>
            {t('افتح الدليل')}
            <ArrowLeft className="size-4" aria-hidden />
          </Link>
        </div>
        <nav aria-label={t('أقسام الدليل')}>
          <ul className="grid gap-2 sm:grid-cols-2">
            {GUIDE_CATEGORIES.map((c) => (
              <li key={c.id}>
                <Link
                  to={`/guide#cat-${c.id}`}
                  className="group flex h-full items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 transition hover:border-brand-300 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-brand-500/40"
                >
                  <span className="min-w-0">
                    <span className="block text-sm font-bold text-slate-900 group-hover:text-brand-700 dark:text-white dark:group-hover:text-brand-300">{loc(c.title)}</span>
                    <span className="block text-xs text-slate-500">{loc(L(`${topicsIn(c.id).length} موضوعات`, `${topicsIn(c.id).length} topics`))}</span>
                  </span>
                  <ArrowLeft className="size-4 shrink-0 text-slate-400 transition group-hover:text-brand-600" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </Reveal>
    </section>
  );
}

function Steps() {
  return (
    <section id="how-it-works" aria-labelledby="steps-title" className="scroll-mt-20 bg-slate-50/70 py-20 lg:py-24 dark:bg-slate-900/30">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <SectionHeading id="steps-title" eyebrow={t('كيف يعمل')} title={loc(L('أربع خطوات وتعرف وضعك المالي', 'Four steps to know where you stand'))} />
        <Reveal className="relative mt-12">
          <div className="absolute inset-x-[12%] top-[2.1rem] hidden h-px bg-gradient-to-l from-transparent via-brand-300 to-transparent lg:block dark:via-brand-500/40" aria-hidden />
          <ol className="relative grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {STEPS.map((s, i) => (
              <li key={s.title.en} className="relative rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
                <span className="grid size-9 place-items-center rounded-full bg-brand-600 text-sm font-extrabold text-white shadow-md shadow-brand-600/30 ring-4 ring-white dark:ring-slate-900" aria-hidden>
                  {i + 1}
                </span>
                <h3 className="mt-4 text-lg font-bold text-slate-900 dark:text-white">{loc(s.title)}</h3>
                <p className="mt-2 text-[15px] leading-7 text-slate-600 dark:text-slate-400">{loc(s.body)}</p>
              </li>
            ))}
          </ol>
        </Reveal>
      </div>
    </section>
  );
}

function Plans() {
  return (
    <section id="plans" aria-labelledby="plans-title" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-20 sm:px-6 lg:py-24">
      <SectionHeading
        id="plans-title"
        eyebrow={loc(L('الخطط', 'Plans'))}
        title={loc(L('ابدأ مجاناً، وانتقل إلى Pro حين تحتاج', 'Start free, move to Pro when you need it'))}
        body={loc(L('الأسعار والحدود الحالية تظهر في صفحة الاشتراك داخل التطبيق.', 'Current prices and limits are shown on the subscription page in the app.'))}
      />
      <Reveal className="mx-auto mt-12 grid max-w-4xl gap-4 md:grid-cols-2">
        {PLANS.map((p) => {
          const pro = p.id === 'pro';
          return (
            <article
              key={p.id}
              aria-labelledby={`plan-${p.id}`}
              className={cn(
                'flex flex-col rounded-2xl border bg-white p-6 sm:p-8 dark:bg-slate-900',
                pro ? 'border-brand-300 shadow-lg shadow-brand-600/10 ring-1 ring-brand-200 dark:border-brand-500/40 dark:ring-brand-500/20' : 'border-slate-200 dark:border-slate-800',
              )}
            >
              <h3 id={`plan-${p.id}`} className="flex items-center gap-2 text-xl font-extrabold text-slate-900 dark:text-white">
                {pro && <Crown className="size-5 text-brand-600 dark:text-brand-400" aria-hidden />}
                {loc(p.name)}
              </h3>
              <p className="mt-2 text-[15px] leading-7 text-slate-600 dark:text-slate-400">{loc(p.body)}</p>
              <ul className="mt-5 flex flex-1 flex-col gap-2.5">
                {p.points.map((pt) => (
                  <li key={pt.en} className="flex items-start gap-2.5 text-sm leading-6 text-slate-700 dark:text-slate-300">
                    <Check className={cn('mt-0.5 size-4 shrink-0', pro ? 'text-brand-600 dark:text-brand-400' : 'text-slate-400')} aria-hidden />
                    {loc(pt)}
                  </li>
                ))}
              </ul>
              <Link to={`/guide/${p.topic}`} className={cn(LINK, 'mt-6 min-h-6 self-start')}>
                {pro ? loc(L('كيف تربط عملاء الذكاء الاصطناعي', 'How to connect AI clients')) : loc(L('الاشتراك والحدود في الدليل', 'Plans and limits in the guide'))}
                <ArrowLeft className="size-4" aria-hidden />
              </Link>
            </article>
          );
        })}
      </Reveal>
    </section>
  );
}

function Privacy() {
  return (
    <section id="privacy" aria-labelledby="privacy-title" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-20 sm:px-6 lg:py-24">
      <Reveal className="grid gap-10 rounded-3xl border border-slate-200 bg-white p-6 sm:p-10 lg:grid-cols-[1fr_1.2fr] dark:border-slate-800 dark:bg-slate-900">
        <div>
          <span className="grid size-12 place-items-center rounded-2xl bg-brand-50 text-brand-700 ring-1 ring-inset ring-brand-200/70 dark:bg-brand-500/10 dark:text-brand-300 dark:ring-brand-500/20">
            <ShieldCheck className="size-6" aria-hidden />
          </span>
          <h2 id="privacy-title" className="mt-5 text-2xl font-extrabold tracking-tight text-slate-900 sm:text-3xl dark:text-white">
            {t('بياناتك المالية تبقى لك')}
          </h2>
          <p className="mt-3 text-[15px] leading-7 text-slate-600 dark:text-slate-400">{t('ما نقوله هنا هو ما يفعله التطبيق فعلاً — والتفاصيل كاملة في سياسة الخصوصية، بما فيها المزودون الذين تستخدمهم الخدمة.')}</p>
          <Link to="/privacy" className={buttonClass('secondary', 'md', 'mt-6')}>
            {t('اقرأ سياسة الخصوصية')}
          </Link>
        </div>
        <ul className="grid gap-3 sm:grid-cols-2">
          {TRUST.map((item) => (
            <li key={item.en} className="flex items-start gap-2.5 rounded-xl bg-slate-50 p-4 text-sm leading-6 text-slate-700 dark:bg-slate-800/60 dark:text-slate-300">
              <Check className="mt-0.5 size-4 shrink-0 text-brand-600 dark:text-brand-400" aria-hidden />
              {loc(item)}
            </li>
          ))}
        </ul>
      </Reveal>
    </section>
  );
}

const FAQ_IDS = FAQ_GROUPS.flatMap((g) => g.items.map((i) => i.id));

function Faq() {
  const { hash } = useLocation();
  const [open, setOpen] = useState<Set<string>>(() => new Set([FAQ_IDS[0]!]));
  const list = useRef<HTMLDivElement>(null);
  // A link to one answer (/#faq-price) opens it.
  useEffect(() => {
    const id = hash.startsWith('#faq-') ? hash.slice(5) : '';
    if (FAQ_IDS.includes(id)) setOpen((s) => new Set(s).add(id));
  }, [hash]);
  const toggle = (id: string) =>
    setOpen((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const allOpen = open.size === FAQ_IDS.length;
  // Up / Down / Home / End move between questions (WAI-ARIA accordion pattern).
  const onKeyDown = (e: KeyboardEvent) => {
    const buttons = [...(list.current?.querySelectorAll<HTMLButtonElement>('button[data-faq]') ?? [])];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    const target = { ArrowDown: buttons[(i + 1) % buttons.length], ArrowUp: buttons[(i - 1 + buttons.length) % buttons.length], Home: buttons[0], End: buttons[buttons.length - 1] }[e.key];
    if (!target) return;
    e.preventDefault();
    target.focus();
  };
  return (
    <section id="faq" aria-labelledby="faq-title" className="scroll-mt-20 bg-slate-50/70 py-20 lg:py-24 dark:bg-slate-900/30">
      <div className="mx-auto max-w-3xl px-4 sm:px-6">
        <SectionHeading
          id="faq-title"
          eyebrow={t('الأسئلة الشائعة')}
          title={loc(L('إجابات واضحة قبل أن تبدأ', 'Clear answers before you start'))}
          body={loc(L('كل إجابة هنا تصف ما يفعله التطبيق فعلاً. لم تجد سؤالك؟ ابحث في دليل الاستخدام.', 'Every answer here describes what the app actually does. Can’t find your question? Search the user guide.'))}
        />
        <div className="mt-10 flex justify-end">
          <button type="button" onClick={() => setOpen(allOpen ? new Set() : new Set(FAQ_IDS))} className={cn(LINK, 'px-1')}>
            {allOpen ? loc(L('أغلق كل الإجابات', 'Collapse all')) : loc(L('افتح كل الإجابات', 'Expand all'))}
          </button>
        </div>
        <div ref={list} onKeyDown={onKeyDown} className="mt-3 flex flex-col gap-10">
          {FAQ_GROUPS.map((g) => (
            <div key={g.id}>
              <h3 className="mb-3 text-sm font-bold uppercase tracking-wide text-slate-500">{loc(g.title)}</h3>
              <div className="flex flex-col gap-3">
                {g.items.map((f) => {
                  const isOpen = open.has(f.id);
                  return (
                    <div key={f.id} id={`faq-${f.id}`} className={cn('scroll-mt-24 rounded-2xl border bg-white transition-shadow dark:bg-slate-900', isOpen ? 'border-brand-200 shadow-sm dark:border-brand-500/30' : 'border-slate-200 dark:border-slate-800')}>
                      <h4>
                        <button
                          type="button"
                          data-faq
                          id={`faq-q-${f.id}`}
                          aria-expanded={isOpen}
                          aria-controls={`faq-a-${f.id}`}
                          onClick={() => toggle(f.id)}
                          className="flex w-full items-center justify-between gap-4 rounded-2xl px-5 py-4 text-start text-[15px] font-bold text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50 dark:text-white"
                        >
                          {loc(f.q)}
                          <ChevronDown className={cn('size-5 shrink-0 text-slate-400 transition-transform duration-300', isOpen && 'rotate-180 text-brand-600 dark:text-brand-400')} aria-hidden />
                        </button>
                      </h4>
                      <div
                        id={`faq-a-${f.id}`}
                        role="region"
                        aria-labelledby={`faq-q-${f.id}`}
                        inert={!isOpen}
                        className={cn('grid transition-[grid-template-rows] duration-300 ease-out', isOpen ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]')}
                      >
                        <div className="overflow-hidden">
                          <p className="px-5 pb-5 text-[15px] leading-7 text-slate-600 dark:text-slate-400">
                            {loc(f.a)}{' '}
                            {f.topic && (
                              <Link to={f.topic === 'privacy' ? '/privacy' : `/guide/${f.topic}`} className="font-semibold text-brand-700 hover:underline dark:text-brand-300">
                                {f.topic === 'privacy' ? t('اقرأ سياسة الخصوصية') : t('اقرأ الشرح كاملاً')}
                              </Link>
                            )}
                          </p>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function FinalCta({ signedIn }: { signedIn: boolean }) {
  return (
    <section aria-labelledby="cta-title" className="px-4 py-20 sm:px-6">
      <div className="relative mx-auto max-w-6xl overflow-hidden rounded-3xl bg-gradient-to-br from-brand-700 via-brand-800 to-slate-900 px-6 py-14 text-center text-white sm:px-12 sm:py-16">
        <div className="pointer-events-none absolute -end-20 -top-24 size-72 rounded-full bg-white/10 blur-2xl" aria-hidden />
        <div className="pointer-events-none absolute -bottom-24 -start-16 size-72 rounded-full bg-emerald-300/10 blur-2xl" aria-hidden />
        <Gauge className="relative mx-auto size-10 text-white/80" aria-hidden />
        <h2 id="cta-title" className="relative mt-4 text-2xl font-extrabold tracking-tight sm:text-4xl">
          {t('ابدأ اليوم، واعرف أين تذهب فلوسك')}
        </h2>
        <p className="relative mx-auto mt-3 max-w-xl text-[15px] leading-7 text-white/85">{loc(L('أنشئ حسابك، ودع معالج البداية يجهّز أرصدتك — ثم تابع كل شيء من مكان واحد.', 'Create your account and let the setup wizard prepare your balances — then follow everything from one place.'))}</p>
        <div className="relative mt-8 flex flex-wrap justify-center gap-3">
          <Link to={signedIn ? APP_HOME : '/register'} className="inline-flex h-12 items-center gap-2 rounded-xl bg-white px-6 text-[15px] font-bold text-brand-800 shadow-lg transition hover:bg-brand-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-brand-800">
            {loc(signedIn ? HERO.openApp : HERO.primary)}
            <ArrowLeft className="size-4" aria-hidden />
          </Link>
          <Link to="/guide" className="inline-flex h-12 items-center rounded-xl px-6 text-[15px] font-bold text-white ring-1 ring-inset ring-white/40 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white">
            {t('تصفّح دليل الاستخدام')}
          </Link>
        </div>
        {!signedIn && (
          <p className="relative mt-5 text-sm text-white/75">
            {loc(L('لديك حساب بالفعل؟', 'Already have an account?'))}{' '}
            <Link to="/login" className="font-bold text-white underline-offset-4 hover:underline">
              {t('تسجيل الدخول')}
            </Link>
          </p>
        )}
      </div>
    </section>
  );
}

export function LandingPage() {
  const signedIn = useAuth().user !== null;
  usePageMeta(t('مالي — إدارة الأموال الشخصية'), loc(HERO.body));
  return (
    <div className="min-h-dvh bg-white dark:bg-slate-950">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:start-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-brand-600 focus:px-3 focus:py-2 focus:text-white">
        {t('انتقل إلى المحتوى')}
      </a>
      <PublicHeader />
      <main id="main">
        <Hero signedIn={signedIn} />
        <Modules />
        <Benefits />
        <MobileApp />
        <Features />
        <UseCases />
        <Tour />
        <GuidePreview />
        <Steps />
        <Plans />
        <Privacy />
        <Faq />
        <FinalCta signedIn={signedIn} />
      </main>
      <PublicFooter />
    </div>
  );
}
