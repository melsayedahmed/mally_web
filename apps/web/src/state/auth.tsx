/**
 * Who is signed in. The session lives in an HttpOnly cookie the browser sends
 * with every /api request; this module only mirrors the server's answer.
 * Access control itself is enforced by the API — these guards are for
 * navigation (signed-out visitors land on /login, signed-in ones skip it).
 */
import type { AccountProfile, SessionState } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { type ReactNode, createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo } from 'react';
import { Navigate, Outlet, useLocation, useNavigate } from 'react-router';
import { APP_HOME } from '../components/layout/navigation';
import { Button } from '../components/ui/Button';
import { ApiError, UNAUTHORIZED_EVENT, api } from '../lib/api';
import { pageCurrency, pageLanguage, syncAccountLocale } from '../lib/locale';
import { clearPrivateData } from '../pwa/privacy';
import { disablePush } from '../pwa/push';
import { t } from '@pfm/shared';

export const SESSION_KEY = ['auth', 'session'] as const;
const signedOut: SessionState = { authenticated: false, user: null };

export interface AuthApi {
  user: AccountProfile | null;
  /** Store a fresh session (after sign-in / registration) and drop any cached data of a previous account. */
  signedIn: (session: SessionState) => void;
  /** Update the cached profile (after a profile or password change). */
  updateUser: (user: AccountProfile) => void;
  logout: () => void;
  /** The server already ended the session (e.g. the account was deleted): forget everything and go to sign-in. */
  signedOut: (loginReason?: string) => void;
  loggingOut: boolean;
}

/** Exported for tests that render a page needing the signed-in state. */
export const AuthContext = createContext<AuthApi | null>(null);

export function useAuth(): AuthApi {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}

export function FullPageSpinner() {
  return (
    <div className="grid min-h-dvh place-items-center text-sm text-slate-500" role="status">
      <span className="flex items-center gap-2">
        <Loader2 className="size-5 animate-spin text-brand-600" aria-hidden />
        {t('جارٍ التحميل…')}
      </span>
    </div>
  );
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const session = useQuery({ queryKey: SESSION_KEY, queryFn: () => api.get<SessionState>('/auth/session'), staleTime: Infinity, retry: 1 });

  // Every cached query except the session belongs to the account that loaded it.
  // In-flight requests are cancelled first, so a late response from the previous account can't land in the new account's cache.
  const clearAccountData = useCallback(() => {
    const predicate = (q: { queryKey: readonly unknown[] }) => q.queryKey[0] !== 'auth';
    void queryClient.cancelQueries({ predicate });
    queryClient.removeQueries({ predicate });
    // Per-tab state and any service-worker cache of this account (see pwa/privacy.ts).
    void clearPrivateData();
  }, [queryClient]);

  // Any API call answered 401 (expired / revoked session): back to sign-in, nothing of the old account kept.
  useEffect(() => {
    const onUnauthorized = () => {
      // The session is gone: stop device notifications here (the server prunes the record later).
      void disablePush({ server: false });
      clearAccountData();
      queryClient.setQueryData(SESSION_KEY, signedOut);
    };
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, [queryClient, clearAccountData]);

  const logoutMutation = useMutation({
    mutationFn: async () => {
      // A shared device must not keep receiving this account's notifications.
      await Promise.race([disablePush(), new Promise((r) => setTimeout(r, 2000))]);
      return api.post<SessionState>('/auth/logout', {});
    },
    onSettled: () => {
      clearAccountData();
      queryClient.setQueryData(SESSION_KEY, signedOut);
      // A deliberate sign-out starts fresh (no "return to this page" afterwards). Runs after the
      // route guard has reacted to the signed-out state, so this navigation is the final one.
      window.setTimeout(() => navigate('/login', { replace: true }), 0);
    },
  });

  const value = useMemo<AuthApi>(
    () => ({
      user: session.data?.user ?? null,
      signedIn: (next) => {
        clearAccountData();
        queryClient.setQueryData(SESSION_KEY, next);
      },
      updateUser: (user) => queryClient.setQueryData(SESSION_KEY, { authenticated: true, user }),
      logout: () => logoutMutation.mutate(),
      signedOut: (loginReason) => {
        void disablePush({ server: false });
        clearAccountData();
        queryClient.setQueryData(SESSION_KEY, signedOut);
        window.setTimeout(() => navigate(loginReason ? `/login?reason=${loginReason}` : '/login', { replace: true }), 0);
      },
      loggingOut: logoutMutation.isPending,
    }),
    [session.data, queryClient, clearAccountData, logoutMutation, navigate],
  );

  // The account's language / currency differ from the page's (first sign-in here, or changed elsewhere): reload once.
  const account = session.data?.user;
  const localeMismatch = account ? account.language !== pageLanguage() || account.currencyCode !== pageCurrency() : false;
  useLayoutEffect(() => {
    if (account) syncAccountLocale(account.language, account.currencyCode);
  }, [account]);

  if (session.isPending || localeMismatch) return <FullPageSpinner />;
  if (session.isError) {
    return (
      <div className="grid min-h-dvh place-items-center px-6 text-center" role="alert">
        <div>
          <p className="font-semibold text-slate-800 dark:text-slate-100">{navigator.onLine === false ? t('أنت غير متصل بالإنترنت') : t('تعذر الاتصال بالخادم')}</p>
          <p className="mt-1 text-sm text-slate-500">{session.error instanceof ApiError ? session.error.message : t('حدث خطأ غير متوقع')}</p>
          <Button className="mt-4" variant="secondary" onClick={() => session.refetch()}>
            {t('إعادة المحاولة')}
          </Button>
        </div>
      </div>
    );
  }
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/** Private area: signed-out visitors go to /login and come back here afterwards. */
export function RequireAuth() {
  const { user } = useAuth();
  const location = useLocation();
  if (!user) {
    const next = `${location.pathname}${location.search}`;
    return <Navigate to={next === APP_HOME ? '/login' : `/login?next=${encodeURIComponent(next)}`} replace />;
  }
  // New accounts finish the first-run wizard first (state stored on the server).
  if (!user.onboarding.completed && location.pathname !== '/onboarding') return <Navigate to="/onboarding" replace />;
  return <Outlet />;
}

/**
 * Admin area: non-admins see a "not authorized" page. This only shapes
 * navigation — every admin API call is also refused with 403 by the server,
 * which reads the role from the database.
 */
export function RequireAdmin({ forbidden }: { forbidden: ReactNode }) {
  const { user } = useAuth();
  if (user?.role !== 'admin') return <>{forbidden}</>;
  return <Outlet />;
}

/** Sign-in pages: already signed-in users go straight to the app (or the page that sent them to sign in). */
export function PublicOnly() {
  const { user } = useAuth();
  const location = useLocation();
  if (user) return <Navigate to={safeNext(location.search)} replace />;
  return <Outlet />;
}

/** Where to go after signing in: the page that sent the user to /login, if it is inside the app. */
export function safeNext(search: string): string {
  const next = new URLSearchParams(search).get('next');
  return next && next.startsWith('/') && !next.startsWith('//') ? next : APP_HOME;
}
