/**
 * /oauth/authorize — the consent page an AI client (Claude, Cursor…) opens
 * to connect to the user's account through the MCP server (OAuth 2.1 with
 * PKCE). The user is signed in first (RequireAuth brings them back here).
 *
 * The server checks the request (registered client, exact redirect URI,
 * PKCE S256) before anything is shown, and the browser is sent back to the
 * client only with the server's answer: a one-time code on approval,
 * access_denied otherwise. Reading is always included; preparing records is
 * a separate choice, off unless the user turns it on. Pro only.
 */
import { t } from '@pfm/shared';
import { Bot, Check, ShieldCheck, Sparkles, X } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation } from 'react-router';
import { Button, buttonClass } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Skeleton } from '../components/ui/States';
import { ApiError, api } from '../lib/api';
import { useAuthorizeInfo } from '../features/mcp/hooks';
import { useAuth } from '../state/auth';

const PARAMS = ['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource'] as const;

export function OAuthAuthorizePage() {
  const { search } = useLocation();
  const { user } = useAuth();
  const info = useAuthorizeInfo(search);
  const [allowWrite, setAllowWrite] = useState(false);
  const [busy, setBusy] = useState<'approve' | 'deny' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const answer = async (approve: boolean) => {
    const q = new URLSearchParams(search);
    const body: Record<string, unknown> = { approve, allowWrite: approve && allowWrite };
    for (const k of PARAMS) {
      const v = q.get(k);
      if (v !== null) body[k] = v;
    }
    setBusy(approve ? 'approve' : 'deny');
    setError(null);
    try {
      const { redirect } = await api.post<{ redirect: string }>('/oauth/authorize', body);
      window.location.assign(redirect);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('حدث خطأ غير متوقع'));
      setBusy(null);
    }
  };

  return (
    <main className="grid min-h-dvh place-items-center bg-slate-50 px-4 py-10 dark:bg-slate-950">
      <Card className="w-full max-w-md">
        <div className="flex flex-col gap-5 p-6">
          <div className="flex items-center gap-3">
            <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-brand-600 text-white">
              <Bot className="size-6" aria-hidden />
            </span>
            <div className="min-w-0">
              <h1 className="text-lg font-bold text-slate-900 dark:text-white">{t('ربط عميل ذكاء اصطناعي')}</h1>
              <p className="truncate text-xs text-slate-500">{user?.email}</p>
            </div>
          </div>

          {info.isLoading && <Skeleton className="h-40" />}
          {info.isError && (
            <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">
              {info.error instanceof ApiError ? info.error.message : t('طلب الربط غير صالح')}
            </p>
          )}

          {info.data && (
            <>
              <p className="text-sm leading-6 text-slate-700 dark:text-slate-200">
                {t('يطلب «{0}» الوصول إلى حسابك في «مالي».', [info.data.clientName])}{' '}
                <span className="text-slate-500">{t('سيعود المتصفح بعدها إلى {0}.', [info.data.redirectHost])}</span>
              </p>

              <ul className="flex flex-col gap-2 text-sm">
                <li className="flex items-start gap-2 text-slate-700 dark:text-slate-200">
                  <Check className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden />
                  {t('قراءة محافظك وأرصدتها وعملياتك وتقاريرك وميزانياتك والتزاماتك واستثماراتك وأصولك.')}
                </li>
                <li className="flex items-start gap-2 text-slate-700 dark:text-slate-200">
                  <X className="mt-0.5 size-4 shrink-0 text-rose-500" aria-hidden />
                  {t('لا يرى كلمة مرورك ولا بيانات أي حساب آخر، ولا يحذف أي سجل.')}
                </li>
              </ul>

              <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-700">
                <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-brand-600" checked={allowWrite} onChange={(e) => setAllowWrite(e.target.checked)} disabled={!info.data.pro} />
                <span>
                  <span className="block font-semibold text-slate-800 dark:text-slate-100">{t('السماح بتجهيز العمليات')}</span>
                  <span className="block text-xs leading-5 text-slate-500">
                    {t('دخل ومصروف وتحويل وديون وميزانيات… لا يُحفظ أي منها قبل أن تؤكده أنت في المحادثة، وبنفس قواعد التطبيق.')}
                    {info.data.wantsWrite ? ` ${t('(طلبها العميل)')}` : ''}
                  </span>
                </span>
              </label>

              {!info.data.pro && (
                <div className="flex flex-col gap-2 rounded-xl border border-brand-200 bg-brand-50/70 p-3 text-sm dark:border-brand-500/30 dark:bg-brand-500/10">
                  <p className="flex items-start gap-2 font-semibold text-brand-800 dark:text-brand-200">
                    <Sparkles className="mt-0.5 size-4 shrink-0" aria-hidden />
                    {t('ربط عملاء الذكاء الاصطناعي ميزة لمشتركي Pro.')}
                  </p>
                  <Link to="/subscription" className={buttonClass('primary', 'sm', 'self-start')}>
                    {t('الترقية إلى Pro')}
                  </Link>
                </div>
              )}

              <p className="flex items-start gap-2 text-xs leading-5 text-slate-500">
                <ShieldCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden />
                {t('يمكنك قطع هذا الاتصال في أي وقت من الإعدادات ← عملاء الذكاء الاصطناعي.')}
              </p>
              {error && (
                <p role="alert" className="text-sm text-rose-600">
                  {error}
                </p>
              )}
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <Button variant="secondary" onClick={() => answer(false)} loading={busy === 'deny'} disabled={busy !== null}>
                  {t('رفض')}
                </Button>
                <Button onClick={() => answer(true)} loading={busy === 'approve'} disabled={busy !== null || !info.data.pro}>
                  {t('السماح')}
                </Button>
              </div>
            </>
          )}
        </div>
      </Card>
    </main>
  );
}
