/**
 * «سياسة الخصوصية»: public (signed in or out), readable on any width, with a
 * table of contents. The text is shared (packages/shared/src/legal); the
 * deployment's own providers and contact address come from the API, so the
 * page never states a provider the service doesn't use.
 */
import { PRIVACY_POLICY_EFFECTIVE, PRIVACY_POLICY_UPDATED, type PolicyBlock, type PrivacyFacts, privacyPolicy, t } from '@pfm/shared';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router';
import { APP_HOME } from '../components/layout/navigation';
import { Brand } from '../components/layout/Sidebar';
import { Card } from '../components/ui/Card';
import { LanguageSwitch } from '../features/auth/components';
import { api } from '../lib/api';
import { formatDate } from '../lib/format';
import { useAuth } from '../state/auth';

export const usePrivacyFacts = () =>
  useQuery({ queryKey: ['legal', 'privacy'], queryFn: () => api.get<PrivacyFacts>('/legal/privacy'), staleTime: 60 * 60 * 1000, retry: 1 });

function Block({ block }: { block: PolicyBlock }) {
  if (block.kind === 'list') {
    return (
      <ul className="flex list-disc flex-col gap-1.5 ps-5 marker:text-slate-400">
        {block.items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    );
  }
  if (block.kind === 'note') {
    return <p className="rounded-xl border-s-4 border-brand-500/60 bg-slate-50 px-4 py-3 text-[13.5px] dark:bg-slate-800/60">{block.text}</p>;
  }
  return <p>{block.text}</p>;
}

/** The policy itself (also rendered in tests). */
export function PrivacyPolicyContent({ facts }: { facts: PrivacyFacts | null }) {
  const sections = privacyPolicy(facts);
  return (
    <article className="flex flex-col gap-8">
      <header className="flex flex-col gap-3">
        <div className="flex items-center gap-3">
          <div className="grid size-11 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-600 ring-1 ring-inset ring-brand-200/70 dark:bg-brand-500/10 dark:text-brand-400 dark:ring-brand-500/20">
            <ShieldCheck className="size-5" aria-hidden />
          </div>
          <h1 className="text-2xl font-extrabold tracking-tight text-slate-900 sm:text-3xl dark:text-white">{t('سياسة الخصوصية')}</h1>
        </div>
        <p className="text-sm text-slate-500">
          {t('تاريخ السريان: {0}', [formatDate(PRIVACY_POLICY_EFFECTIVE)])} · {t('آخر تحديث: {0}', [formatDate(PRIVACY_POLICY_UPDATED)])}
        </p>
      </header>

      <nav aria-label={t('محتويات السياسة')} className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
        <h2 className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">{t('المحتويات')}</h2>
        <ol className="grid list-decimal gap-x-6 gap-y-1 ps-5 text-sm sm:grid-cols-2">
          {sections.map((s) => (
            <li key={s.id}>
              <a href={`#${s.id}`} className="text-brand-700 hover:underline dark:text-brand-300">
                {s.title}
              </a>
            </li>
          ))}
        </ol>
      </nav>

      {sections.map((s) => (
        <section key={s.id} id={s.id} aria-labelledby={`${s.id}-title`} className="scroll-mt-6">
          <h2 id={`${s.id}-title`} className="mb-3 text-lg font-bold text-slate-900 dark:text-white">
            {s.title}
          </h2>
          <div className="flex max-w-prose flex-col gap-3 text-[15px] leading-8 text-slate-700 dark:text-slate-300">
            {s.blocks.map((b, i) => (
              <Block key={i} block={b} />
            ))}
          </div>
        </section>
      ))}
    </article>
  );
}

export function PrivacyPolicyPage() {
  const facts = usePrivacyFacts();
  const signedIn = useAuth().user !== null;
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-8 sm:py-12">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <Brand />
        <Link to={signedIn ? APP_HOME : '/login'} className="inline-flex items-center gap-1 text-sm font-semibold text-brand-700 hover:underline dark:text-brand-300">
          <ArrowRight className="size-4" aria-hidden />
          {signedIn ? t('العودة إلى التطبيق') : t('تسجيل الدخول')}
        </Link>
      </div>
      <Card className="p-5 sm:p-8">
        <PrivacyPolicyContent facts={facts.data ?? null} />
      </Card>
      <LanguageSwitch />
    </main>
  );
}
