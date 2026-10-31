/**
 * The public site's header and footer (landing page and guide): brand,
 * links, theme and language, and the sign-in / sign-up calls to action — or
 * a way back into the app for a signed-in visitor.
 */
import { t } from '@pfm/shared';
import { Languages, Menu, Moon, Sun, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { APP_HOME } from '../../components/layout/navigation';
import { Brand } from '../../components/layout/Sidebar';
import { buttonClass } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { applyLanguage, pageLanguage } from '../../lib/locale';
import { useAuth } from '../../state/auth';
import { CREATOR } from '../settings/AboutSection';

type Theme = 'light' | 'dark';
function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'));
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#0b0d10' : '#f6f7f9');
    try {
      localStorage.setItem('pfm.theme', JSON.stringify(theme));
    } catch {
      /* storage unavailable */
    }
  }, [theme]);
  return [theme, () => setTheme((v) => (v === 'dark' ? 'light' : 'dark'))];
}

const NAV = [
  { href: '/#features', label: () => t('المزايا') },
  { href: '/#how-it-works', label: () => t('كيف يعمل') },
  { href: '/#plans', label: () => t('الخطط') },
  { href: '/guide', label: () => t('دليل الاستخدام') },
  { href: '/#privacy', label: () => t('الخصوصية') },
  { href: '/#faq', label: () => t('الأسئلة الشائعة') },
];

export function PublicHeader() {
  const signedIn = useAuth().user !== null;
  const [theme, toggleTheme] = useTheme();
  const [open, setOpen] = useState(false);
  const other = pageLanguage() === 'ar' ? { code: 'en' as const, name: 'English' } : { code: 'ar' as const, name: 'العربية' };
  const iconButton = 'grid size-10 place-items-center rounded-xl text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white';
  return (
    <header className="sticky top-0 z-40 border-b border-slate-200/70 bg-white/80 backdrop-blur-xl dark:border-slate-800/70 dark:bg-slate-950/75">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
        <Link to="/" className="shrink-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50" aria-label={t('مالي — الصفحة الرئيسية')}>
          <span className="sm:hidden">
            <Brand collapsed />
          </span>
          <span className="hidden sm:block">
            <Brand />
          </span>
        </Link>
        <nav aria-label={t('الموقع')} className="hidden items-center gap-1 lg:flex">
          {NAV.map((n) => (
            <a key={n.href} href={n.href} className="rounded-lg px-3 py-2 text-sm font-semibold text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white">
              {n.label()}
            </a>
          ))}
        </nav>
        <div className="flex items-center gap-1.5">
          <button type="button" onClick={toggleTheme} className={cn(iconButton, 'hidden sm:grid')} aria-label={theme === 'dark' ? t('الوضع الفاتح') : t('الوضع الداكن')}>
            {theme === 'dark' ? <Sun className="size-5" aria-hidden /> : <Moon className="size-5" aria-hidden />}
          </button>
          {!signedIn && (
            <button type="button" lang={other.code} onClick={() => applyLanguage(other.code)} className={cn(iconButton, 'hidden w-auto gap-1.5 px-2.5 text-sm font-semibold sm:flex')}>
              <Languages className="size-4" aria-hidden />
              {other.name}
            </button>
          )}
          {signedIn ? (
            <Link to={APP_HOME} className={buttonClass('primary', 'sm')}>
              {t('العودة إلى التطبيق')}
            </Link>
          ) : (
            <>
              <Link to="/login" className={cn(buttonClass('ghost', 'sm'), 'hidden sm:inline-flex')}>
                {t('تسجيل الدخول')}
              </Link>
              <Link to="/register" className={buttonClass('primary', 'sm')}>
                {t('أنشئ حسابك')}
              </Link>
            </>
          )}
          <button type="button" className={cn(iconButton, 'lg:hidden')} aria-expanded={open} aria-controls="public-menu" aria-label={open ? t('إغلاق القائمة') : t('القائمة')} onClick={() => setOpen((v) => !v)}>
            {open ? <X className="size-5" aria-hidden /> : <Menu className="size-5" aria-hidden />}
          </button>
        </div>
      </div>
      {open && (
        <nav id="public-menu" aria-label={t('الموقع')} className="border-t border-slate-200/70 px-4 py-3 lg:hidden dark:border-slate-800/70">
          <ul className="flex flex-col gap-1">
            {NAV.map((n) => (
              <li key={n.href}>
                <a href={n.href} onClick={() => setOpen(false)} className="block rounded-lg px-3 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800">
                  {n.label()}
                </a>
              </li>
            ))}
            {!signedIn && (
              <li>
                <Link to="/login" className="block rounded-lg px-3 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800">
                  {t('تسجيل الدخول')}
                </Link>
              </li>
            )}
          </ul>
          {/* On phones the theme and language live here, so the bar fits. */}
          <div className="mt-2 flex flex-wrap gap-2 border-t border-slate-200/70 pt-3 sm:hidden dark:border-slate-800/70">
            <button type="button" onClick={toggleTheme} className={cn(iconButton, 'w-auto gap-1.5 px-3 text-sm font-semibold')}>
              {theme === 'dark' ? <Sun className="size-4" aria-hidden /> : <Moon className="size-4" aria-hidden />}
              {theme === 'dark' ? t('الوضع الفاتح') : t('الوضع الداكن')}
            </button>
            {!signedIn && (
              <button type="button" lang={other.code} onClick={() => applyLanguage(other.code)} className={cn(iconButton, 'w-auto gap-1.5 px-3 text-sm font-semibold')}>
                <Languages className="size-4" aria-hidden />
                {other.name}
              </button>
            )}
          </div>
        </nav>
      )}
    </header>
  );
}

const FOOTER_LINK = 'text-slate-600 hover:text-brand-700 hover:underline dark:text-slate-400 dark:hover:text-brand-300';

export function PublicFooter() {
  const signedIn = useAuth().user !== null;
  return (
    <footer className="border-t border-slate-200/70 dark:border-slate-800/70">
      <div className="mx-auto grid max-w-6xl gap-8 px-4 py-10 sm:grid-cols-[1.4fr_1fr_1fr] sm:px-6">
        <div className="flex flex-col gap-3">
          <Brand />
          <p className="max-w-xs text-sm leading-6 text-slate-500">{t('إدارة الأموال الشخصية بأرقام تُحسب من عملياتك أنت.')}</p>
        </div>
        <nav aria-label={t('المنتج')}>
          <h2 className="mb-3 text-sm font-bold text-slate-900 dark:text-white">{t('المنتج')}</h2>
          <ul className="flex flex-col gap-2 text-sm">
            <li><a href="/#features" className={FOOTER_LINK}>{t('المزايا')}</a></li>
            <li><a href="/#how-it-works" className={FOOTER_LINK}>{t('كيف يعمل')}</a></li>
            <li><a href="/#plans" className={FOOTER_LINK}>{t('الخطط')}</a></li>
            <li><Link to="/guide" className={FOOTER_LINK}>{t('دليل الاستخدام')}</Link></li>
            {signedIn ? (
              <li><Link to={APP_HOME} className={FOOTER_LINK}>{t('العودة إلى التطبيق')}</Link></li>
            ) : (
              <>
                <li><Link to="/register" className={FOOTER_LINK}>{t('أنشئ حسابك')}</Link></li>
                <li><Link to="/login" className={FOOTER_LINK}>{t('تسجيل الدخول')}</Link></li>
              </>
            )}
          </ul>
        </nav>
        <nav aria-label={t('الثقة')}>
          <h2 className="mb-3 text-sm font-bold text-slate-900 dark:text-white">{t('الثقة')}</h2>
          <ul className="flex flex-col gap-2 text-sm">
            <li><a href="/#privacy" className={FOOTER_LINK}>{t('الخصوصية')}</a></li>
            <li><Link to="/privacy" className={FOOTER_LINK}>{t('سياسة الخصوصية')}</Link></li>
            <li><a href="/#faq" className={FOOTER_LINK}>{t('الأسئلة الشائعة')}</a></li>
          </ul>
        </nav>
      </div>
      <div className="border-t border-slate-200/70 dark:border-slate-800/70">
        <p className="mx-auto max-w-6xl px-4 py-5 text-xs text-slate-500 sm:px-6">
          {t('صُمّمت هذه المنصة وطُوّرت بواسطة')}{' '}
          <a href={CREATOR.portfolio} target="_blank" rel="noopener noreferrer" className="font-semibold text-slate-700 hover:underline dark:text-slate-300">
            {CREATOR.name}
          </a>
          .
        </p>
      </div>
    </footer>
  );
}

/** Title and description of a public page (search results and shared links). */
export function usePageMeta(title: string, description: string) {
  useEffect(() => {
    const previous = document.title;
    document.title = title;
    const meta = document.querySelector('meta[name="description"]');
    const before = meta?.getAttribute('content') ?? null;
    meta?.setAttribute('content', description);
    return () => {
      document.title = previous;
      if (meta && before !== null) meta.setAttribute('content', before);
    };
  }, [title, description]);
}

/**
 * Public pages open at the top, or at the element named by the URL's #hash
 * once the page has rendered — the browser's own jump happens before a lazily
 * loaded page exists, and in-app links (/guide#cat-daily) never trigger it.
 */
export function useHashScroll() {
  const { hash, pathname } = useLocation();
  useEffect(() => {
    if (!hash) {
      window.scrollTo(0, 0);
      return;
    }
    const id = decodeURIComponent(hash.slice(1));
    const frame = requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }));
    return () => cancelAnimationFrame(frame);
  }, [hash, pathname]);
}
