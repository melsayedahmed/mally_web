/**
 * Password protection for a hosted deployment. When the server has
 * APP_PASSWORD set, nothing below the gate renders until the owner signs in;
 * locally (no password) the gate is invisible. The session lives in an
 * HttpOnly cookie the browser sends with every /api request.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, LockKeyhole } from 'lucide-react';
import { type FormEvent, type ReactNode, createContext, useContext, useEffect, useState } from 'react';
import { Brand } from '../components/layout/Sidebar';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { TextField } from '../components/ui/Field';
import { ApiError, UNAUTHORIZED_EVENT, api } from '../lib/api';

interface Session {
  required: boolean;
  authenticated: boolean;
}

const SESSION_KEY = ['auth', 'session'] as const;

const AuthContext = createContext<{ required: boolean; logout: () => void }>({ required: false, logout: () => undefined });

/** Whether sign-in is required, and a sign-out action. */
export const useAuth = () => useContext(AuthContext);

export function AuthGate({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const session = useQuery({ queryKey: SESSION_KEY, queryFn: () => api.get<Session>('/auth/session'), staleTime: Infinity, retry: 1 });

  // Any API call answered 401 (session expired / signed out elsewhere) returns to the sign-in screen.
  useEffect(() => {
    const onUnauthorized = () => queryClient.setQueryData<Session>(SESSION_KEY, { required: true, authenticated: false });
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, [queryClient]);

  const logout = useMutation({
    mutationFn: () => api.post<Session>('/auth/logout', {}),
    onSettled: () => {
      // Drop every cached financial record before showing the sign-in screen.
      queryClient.clear();
      queryClient.setQueryData<Session>(SESSION_KEY, { required: true, authenticated: false });
    },
  });

  if (session.isPending) {
    return (
      <div className="grid min-h-dvh place-items-center text-sm text-slate-500" role="status">
        <span className="flex items-center gap-2">
          <Loader2 className="size-5 animate-spin text-brand-600" aria-hidden />
          جارٍ التحميل…
        </span>
      </div>
    );
  }
  if (session.isError) {
    return (
      <div className="grid min-h-dvh place-items-center px-6 text-center" role="alert">
        <div>
          <p className="font-semibold text-slate-800 dark:text-slate-100">تعذر الاتصال بالخادم</p>
          <p className="mt-1 text-sm text-slate-500">{session.error instanceof ApiError ? session.error.message : 'حدث خطأ غير متوقع'}</p>
          <Button className="mt-4" variant="secondary" onClick={() => session.refetch()}>
            إعادة المحاولة
          </Button>
        </div>
      </div>
    );
  }
  if (session.data.required && !session.data.authenticated) return <SignIn />;

  return <AuthContext.Provider value={{ required: session.data.required, logout: () => logout.mutate() }}>{children}</AuthContext.Provider>;
}

function SignIn() {
  const queryClient = useQueryClient();
  const [password, setPassword] = useState('');
  const login = useMutation({
    mutationFn: () => api.post<Session>('/auth/login', { password }),
    onSuccess: (session) => {
      queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== 'auth' });
      queryClient.setQueryData<Session>(SESSION_KEY, session);
    },
  });
  const error = login.error instanceof ApiError ? login.error.message : login.error ? 'حدث خطأ غير متوقع' : undefined;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (password) login.mutate();
  };

  return (
    <main className="grid min-h-dvh place-items-center px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex justify-center">
          <Brand />
        </div>
        <Card className="p-6">
          <div className="mb-5 flex items-center gap-3">
            <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-600 dark:bg-brand-500/10 dark:text-brand-400">
              <LockKeyhole className="size-5" aria-hidden />
            </div>
            <div>
              <h1 className="text-[15px] font-bold text-slate-900 dark:text-white">تسجيل الدخول</h1>
              <p className="text-xs text-slate-500">أدخل كلمة المرور لعرض بياناتك المالية</p>
            </div>
          </div>
          <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
            <TextField
              label="كلمة المرور"
              type="password"
              autoComplete="current-password"
              autoFocus
              dir="ltr"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              error={error}
            />
            <Button type="submit" loading={login.isPending} disabled={!password}>
              دخول
            </Button>
          </form>
        </Card>
      </div>
    </main>
  );
}
