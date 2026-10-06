import {
  AI_LIMITS,
  AI_SUGGESTED_PROMPTS,
  type AiAnswer,
  type AiConversation,
  type AiConversationDetail,
  type AiMessage,
  type AiStatus,
  type FinancialSnapshot,
} from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bot, ChevronDown, Loader2, MessageSquarePlus, Send, ShieldCheck, Sparkles, Trash2, UserRound } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { Button } from '../components/ui/Button';
import { Card, CardHeader, MoneyText } from '../components/ui/Card';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { ErrorState, Skeleton } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { ApiError, api } from '../lib/api';
import { cn } from '../lib/cn';

const KEY = 'ai';
const errorText = (err: unknown) => (err instanceof ApiError ? err.message : 'حدث خطأ غير متوقع، حاول مرة أخرى');

/** The figures the assistant works from — exactly what the server calculated. */
function SnapshotPanel() {
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: [KEY, 'snapshot'], queryFn: () => api.get<FinancialSnapshot>('/ai/snapshot'), enabled: open });
  const s = q.data;
  return (
    <Card>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-center justify-between gap-3 px-5 py-4 text-start">
        <span>
          <span className="block text-sm font-bold text-slate-900 dark:text-white">الأرقام التي يعتمد عليها المساعد</span>
          <span className="text-xs text-slate-500">محسوبة بدقة من بياناتك على الخادم — بدون ذكاء اصطناعي</span>
        </span>
        <ChevronDown className={cn('size-4 shrink-0 text-slate-400 transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {open && (
        <div className="border-t border-slate-100 px-5 py-4 dark:border-slate-800">
          {q.isPending ? (
            <Skeleton className="h-24 w-full" />
          ) : q.isError ? (
            <ErrorState message={errorText(q.error)} onRetry={() => q.refetch()} />
          ) : (
            s && (
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-3">
                {[
                  ['دخل هذا الشهر', <MoneyText key="i" value={s.currentMonth.income} />],
                  ['مصروفات هذا الشهر', <MoneyText key="e" value={s.currentMonth.expenses} />],
                  ['الصافي', <MoneyText key="n" value={s.currentMonth.net} colored />],
                  ['نسبة الادخار', s.currentMonth.savingsRatePercent === null ? '—' : `${s.currentMonth.savingsRatePercent}%`],
                  ['إجمالي الأرصدة', <MoneyText key="b" value={s.totalBalance} />],
                  ['متوقع صرفه هذا الشهر', <MoneyText key="p" value={s.currentMonth.projectedMonthExpenses} />],
                  ['متكررة خلال 30 يوماً', `${s.recurring.next30Days.count} موعد`],
                  ['استخدام الميزانية', s.budget?.usagePercent ? `${s.budget.usagePercent}%` : 'لا توجد ميزانية'],
                  ['سلف مستحقة لك', <MoneyText key="l" value={s.loans.outstanding} />],
                ].map(([label, value]) => (
                  <div key={String(label)}>
                    <dt className="text-xs text-slate-500">{label}</dt>
                    <dd className="mt-0.5 font-semibold text-slate-900 dark:text-white">{value}</dd>
                  </div>
                ))}
              </dl>
            )
          )}
        </div>
      )}
    </Card>
  );
}

function ConsentCard({ status, onAccepted }: { status: AiStatus; onAccepted: (s: AiStatus) => void }) {
  const toast = useToast();
  const accept = useMutation({
    mutationFn: () => api.post<AiStatus>('/ai/consent', { accept: true }),
    onSuccess: onAccepted,
    onError: (err) => toast.error(errorText(err)),
  });
  return (
    <Card>
      <CardHeader title="قبل أن تبدأ" subtitle="المساعد يحتاج موافقتك لاستخدام أرقامك" icon={<ShieldCheck className="size-4" />} />
      <div className="flex flex-col gap-4 p-5 text-sm leading-7 text-slate-600 dark:text-slate-300">
        <p>للإجابة على أسئلتك، يُرسَل ملخص لأرقامك إلى مزود الذكاء الاصطناعي ({status.model}) مع كل سؤال:</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
            <p className="mb-1 font-semibold text-slate-800 dark:text-slate-100">ما يُرسَل</p>
            <ul className="list-disc ps-5 text-[13px]">
              <li>إجماليات الدخل والمصروفات لآخر 12 شهراً</li>
              <li>أسماء تصنيفاتك ومصادر دخلك ومحافظك وأرصدتها</li>
              <li>الميزانية والمعاملات المتكررة وإجمالي السلف والديون</li>
              <li>سؤالك وآخر رسائل المحادثة</li>
            </ul>
          </div>
          <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
            <p className="mb-1 font-semibold text-slate-800 dark:text-slate-100">ما لا يُرسَل أبداً</p>
            <ul className="list-disc ps-5 text-[13px]">
              <li>بريدك الإلكتروني ورقم موبايلك وكلمة المرور</li>
              <li>الملاحظات والأوصاف والعمليات الفردية</li>
              <li>أي بيانات لمستخدمين آخرين</li>
            </ul>
          </div>
        </div>
        <p className="text-xs text-slate-500">الإجابات للمساعدة والتوعية فقط وليست استشارة مالية مرخّصة. يمكنك إيقاف المشاركة في أي وقت.</p>
        <div>
          <Button icon={<Sparkles className="size-4" />} loading={accept.isPending} onClick={() => accept.mutate()}>
            أوافق وأبدأ
          </Button>
        </div>
      </div>
    </Card>
  );
}

function Bubble({ message }: { message: Pick<AiMessage, 'role' | 'content'> }) {
  const mine = message.role === 'user';
  return (
    <div className="flex gap-2.5">
      <span
        className={cn(
          'grid size-8 shrink-0 place-items-center rounded-full',
          mine ? 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400' : 'bg-brand-600 text-white',
        )}
        aria-hidden
      >
        {mine ? <UserRound className="size-4" /> : <Bot className="size-4" />}
      </span>
      <div
        dir="auto"
        className={cn(
          'min-w-0 max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-4 py-2.5 text-sm leading-7',
          mine ? 'bg-slate-100 text-slate-900 dark:bg-slate-800 dark:text-slate-100' : 'border border-slate-200 bg-white text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100',
        )}
      >
        <span className="sr-only">{mine ? 'أنت: ' : 'المساعد: '}</span>
        {message.content}
      </div>
    </div>
  );
}

function Chat({ status }: { status: AiStatus }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [conversationId, setConversationId] = useState<number | null>(null);
  const [question, setQuestion] = useState('');
  const [optimistic, setOptimistic] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<AiConversation | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  const conversations = useQuery({ queryKey: [KEY, 'conversations'], queryFn: () => api.get<AiConversation[]>('/ai/conversations') });
  const detail = useQuery({
    queryKey: [KEY, 'conversation', conversationId],
    queryFn: () => api.get<AiConversationDetail>(`/ai/conversations/${conversationId}`),
    enabled: conversationId !== null,
  });

  const askMutation = useMutation({
    mutationFn: (q: string) => api.post<AiAnswer>('/ai/ask', { question: q, conversationId }),
    onMutate: (q) => setOptimistic(q),
    onSuccess: async (res) => {
      setQuestion('');
      setConversationId(res.conversationId);
      await Promise.all([qc.invalidateQueries({ queryKey: [KEY, 'conversation', res.conversationId] }), qc.invalidateQueries({ queryKey: [KEY, 'conversations'] }), qc.invalidateQueries({ queryKey: [KEY, 'status'] })]);
    },
    onError: (err) => toast.error(errorText(err)),
    onSettled: () => setOptimistic(null),
  });
  const remove = useMutation({
    mutationFn: (id: number) => api.delete(`/ai/conversations/${id}`),
    onSuccess: (_d, id) => {
      if (id === conversationId) setConversationId(null);
      void qc.invalidateQueries({ queryKey: [KEY, 'conversations'] });
      toast.success('تم حذف المحادثة');
    },
    onError: (err) => toast.error(errorText(err)),
    onSettled: () => setConfirmDelete(null),
  });

  const messages = conversationId !== null ? (detail.data?.messages ?? []) : [];
  useEffect(() => {
    // Block body: newer browsers return a Promise from scrollIntoView, which must not become the effect's cleanup.
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length, optimistic]);

  const send = (text: string) => {
    const q = text.trim();
    if (q.length < 2 || askMutation.isPending) return;
    askMutation.mutate(q);
  };
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    send(question);
  };
  const empty = messages.length === 0 && !optimistic;
  const over = question.length > AI_LIMITS.maxQuestionChars;

  return (
    <div className="grid gap-4 lg:grid-cols-[16rem_1fr]">
      <Card className="h-fit">
        <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 dark:border-slate-800">
          <span className="text-sm font-bold text-slate-800 dark:text-slate-100">المحادثات</span>
          <Button size="sm" variant="ghost" icon={<MessageSquarePlus className="size-4" />} onClick={() => setConversationId(null)} aria-label="محادثة جديدة" title="محادثة جديدة" />
        </div>
        <ul className="max-h-72 overflow-y-auto p-2 lg:max-h-[28rem]">
          {(conversations.data ?? []).length === 0 && <li className="px-2 py-3 text-xs text-slate-500">لا توجد محادثات بعد.</li>}
          {(conversations.data ?? []).map((c) => (
            <li key={c.id} className="group flex items-center gap-1">
              <button
                type="button"
                onClick={() => setConversationId(c.id)}
                className={cn(
                  'min-w-0 flex-1 truncate rounded-lg px-2.5 py-2 text-start text-[13px]',
                  c.id === conversationId ? 'bg-brand-50 font-semibold text-brand-800 dark:bg-brand-500/10 dark:text-brand-300' : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800',
                )}
              >
                {c.title}
              </button>
              <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} aria-label={`حذف ${c.title}`} title="حذف" onClick={() => setConfirmDelete(c)} />
            </li>
          ))}
        </ul>
      </Card>

      <Card className="flex min-h-[28rem] flex-col">
        <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-5" aria-live="polite">
          {empty ? (
            <div className="flex flex-col items-center gap-4 py-8 text-center">
              <span className="grid size-12 place-items-center rounded-2xl bg-brand-600 text-white">
                <Bot className="size-6" aria-hidden />
              </span>
              <div>
                <p className="font-bold text-slate-900 dark:text-white">اسأل عن أموالك</p>
                <p className="mt-1 text-sm text-slate-500">يجيب من أرقامك المسجلة في التطبيق فقط.</p>
              </div>
              <div className="flex max-w-xl flex-wrap justify-center gap-2">
                {AI_SUGGESTED_PROMPTS.map((p) => (
                  <button
                    key={p}
                    type="button"
                    disabled={askMutation.isPending}
                    onClick={() => send(p)}
                    className="rounded-full border border-slate-200 px-3 py-1.5 text-[13px] text-slate-700 transition-colors hover:border-brand-400 hover:bg-brand-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-brand-500/10"
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <>
              {conversationId !== null && detail.isPending && <Skeleton className="h-20 w-full" />}
              {messages.map((m) => (
                <Bubble key={m.id} message={m} />
              ))}
              {optimistic && (
                <>
                  <Bubble message={{ role: 'user', content: optimistic }} />
                  <div className="flex items-center gap-2 ps-10 text-sm text-slate-500" role="status">
                    <Loader2 className="size-4 animate-spin" aria-hidden />
                    المساعد يراجع أرقامك…
                  </div>
                </>
              )}
            </>
          )}
          <div ref={endRef} />
        </div>
        <form onSubmit={onSubmit} className="border-t border-slate-100 p-3 dark:border-slate-800">
          <div className="flex items-end gap-2">
            <textarea
              aria-label="سؤالك"
              rows={2}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  send(question);
                }
              }}
              placeholder="اكتب سؤالك… مثال: إزاي أقلل مصاريف الأكل؟"
              className="min-h-11 flex-1 resize-none rounded-xl border border-slate-200 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
            <Button type="submit" icon={<Send className="size-4 rtl:-scale-x-100" />} loading={askMutation.isPending} disabled={question.trim().length < 2 || over} aria-label="إرسال">
              إرسال
            </Button>
          </div>
          <p className={cn('mt-1.5 flex justify-between text-[11px]', over ? 'text-rose-600' : 'text-slate-400')}>
            <span>
              اليوم: {status.usageToday.questions} من {status.limits.perDay} سؤال
            </span>
            <span className="num">
              {question.length}/{AI_LIMITS.maxQuestionChars}
            </span>
          </p>
        </form>
      </Card>
      <ConfirmDialog
        open={!!confirmDelete}
        title="حذف المحادثة"
        message={confirmDelete ? `سيتم حذف «${confirmDelete.title}» وكل رسائلها.` : ''}
        confirmLabel="حذف"
        busy={remove.isPending}
        onConfirm={() => confirmDelete && remove.mutate(confirmDelete.id)}
        onCancel={() => setConfirmDelete(null)}
      />
    </div>
  );
}

/** /ai-assistant — questions about your own money, answered from your own figures. */
export function AiAssistantPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const status = useQuery({ queryKey: [KEY, 'status'], queryFn: () => api.get<AiStatus>('/ai/status') });
  const revoke = useMutation({
    mutationFn: () => api.delete<AiStatus>('/ai/consent'),
    onSuccess: (s) => {
      qc.setQueryData([KEY, 'status'], s);
      toast.success('تم إيقاف مشاركة بياناتك مع المساعد');
    },
    onError: (err) => toast.error(errorText(err)),
  });

  if (status.isPending) return <Skeleton className="h-64 w-full rounded-2xl" />;
  if (status.isError) {
    return (
      <Card>
        <ErrorState message={errorText(status.error)} onRetry={() => status.refetch()} />
      </Card>
    );
  }
  const s = status.data;
  return (
    <div className="flex flex-col gap-4">
      {!s.available ? (
        <Card>
          <CardHeader title="المساعد الذكي غير مفعّل بعد" subtitle="لم يُضبط مزود ذكاء اصطناعي على الخادم" icon={<Bot className="size-4" />} />
          <p className="p-5 text-sm leading-7 text-slate-600 dark:text-slate-300">
            عند تفعيله من إدارة المنصة ستتمكن من سؤال المساعد عن أموالك. حتى ذلك الحين يمكنك الاطلاع على أرقامك المحسوبة أدناه، وعلى التقارير ولوحة التحكم.
          </p>
        </Card>
      ) : !s.consented ? (
        <ConsentCard status={s} onAccepted={(next) => qc.setQueryData([KEY, 'status'], next)} />
      ) : (
        <>
          <Chat status={s} />
          <p className="text-center text-xs text-slate-500">
            الإجابات للمساعدة فقط وليست استشارة مالية مرخّصة · يُرسَل ملخص أرقامك إلى مزود الذكاء الاصطناعي مع كل سؤال ·{' '}
            <button type="button" className="font-semibold text-brand-700 hover:underline dark:text-brand-400" onClick={() => revoke.mutate()} disabled={revoke.isPending}>
              إيقاف المشاركة
            </button>
          </p>
        </>
      )}
      <SnapshotPanel />
    </div>
  );
}
