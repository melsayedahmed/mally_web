import { formatPercent } from '@pfm/shared';
import {
  AI_LIMITS,
  AI_SUGGESTED_PROMPTS,
  type AiAction,
  type AiAnswer,
  type AiConversation,
  type AiConversationDetail,
  type AiMessage,
  type AiStatus,
  type FinancialSnapshot,
} from '@pfm/shared';
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { AlertTriangle, ArrowLeft, Bot, Check, ChevronDown, Crown, Loader2, MessageSquarePlus, Send, ShieldCheck, Sparkles, Trash2, UserRound, X } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { Button, buttonClass } from '../components/ui/Button';
import { Card, CardHeader, MoneyText } from '../components/ui/Card';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { ApiError, api } from '../lib/api';
import { cn } from '../lib/cn';
import { DESKTOP_QUERY, useMediaQuery } from '../lib/media';
import { Modal } from '../components/ui/Modal';
import { formatShortDate } from '../lib/format';
import { newRequestId } from '../lib/request-id';
import { t } from '@pfm/shared';

const KEY = 'ai';
const errorText = (err: unknown) => (err instanceof ApiError ? err.message : t('حدث خطأ غير متوقع، حاول مرة أخرى'));

/** Examples of commands, shown when the provider can prepare operations. */
const ACTION_PROMPTS = [t('سجل مصروف 150 جنيه أكل من الكاش'), t('حول 500 جنيه من الكاش إلى إنستاباي'), t('أنا صرفت كام على الأكل الشهر ده؟')] as const;

/** An operation the assistant ran may have changed any balance or list: refresh everything but the chat itself. */
const refreshAppData = (qc: QueryClient) => qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== KEY });

const ACTION_STATUS: Record<AiAction['status'], { label: string; className: string }> = {
  pending: { label: t('بانتظار تأكيدك'), className: 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300' },
  executed: { label: t('تم التنفيذ'), className: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300' },
  cancelled: { label: t('أُلغيت'), className: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400' },
  failed: { label: t('لم تُنفَّذ'), className: 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300' },
  expired: { label: t('انتهت صلاحيتها'), className: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400' },
};

/**
 * A prepared operation: what it will do, worked out by the server from your own records.
 * Nothing runs until you confirm (or it already ran under your direct-execution setting).
 */
function ActionCard({ action, conversationId }: { action: AiAction; conversationId: number | null }) {
  const qc = useQueryClient();
  const toast = useToast();
  const p = action.preview;
  const decide = useMutation({
    mutationFn: (verb: 'confirm' | 'cancel') => api.post<{ action: AiAction }>(`/ai/actions/${action.id}/${verb}`, {}),
    onSuccess: async (res, verb) => {
      if (verb === 'confirm' && res.action.status === 'executed') toast.success(t('تم تنفيذ العملية'));
      if (verb === 'confirm' && res.action.status === 'failed') toast.error(res.action.error ?? t('لم تُنفَّذ العملية'));
      await Promise.all([qc.invalidateQueries({ queryKey: [KEY, 'conversation', conversationId] }), refreshAppData(qc)]);
    },
    onError: async (err) => {
      toast.error(errorText(err));
      await qc.invalidateQueries({ queryKey: [KEY, 'conversation', conversationId] });
    },
  });
  const status = ACTION_STATUS[action.status];
  return (
    <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-[13px] leading-6 dark:border-slate-700 dark:bg-slate-800/40" data-testid="ai-action">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="font-bold text-slate-900 dark:text-white">{p.title}</span>
        <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-semibold', status.className)}>
          {action.auto && action.status === 'executed' ? t('نُفذت مباشرة') : status.label}
        </span>
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
        <dt className="text-slate-500">{t('المبلغ')}</dt>
        <dd className="text-end font-semibold">
          <MoneyText value={p.amount} />
        </dd>
        <dt className="text-slate-500">{t('التاريخ')}</dt>
        <dd className="num text-end">{formatShortDate(p.date)}</dd>
        {p.rows.map((r) => (
          <div key={r.label} className="contents">
            <dt className="text-slate-500">{r.label}</dt>
            <dd className="min-w-0 break-words text-end">{r.money ? <MoneyText value={r.value} /> : r.value}</dd>
          </div>
        ))}
        {p.fee && (
          <>
            <dt className="text-slate-500">{t('الرسوم')}</dt>
            <dd className="text-end">
              <MoneyText value={p.fee} />
            </dd>
          </>
        )}
        {p.total && (
          <>
            <dt className="text-slate-500">{t('إجمالي الخصم')}</dt>
            <dd className="text-end font-semibold">
              <MoneyText value={p.total} />
            </dd>
          </>
        )}
      </dl>
      {p.impacts.length > 0 && (
        <ul className="mt-2 space-y-1 border-t border-slate-200 pt-2 dark:border-slate-700">
          {p.impacts.map((i) => (
            <li key={i.label} className="flex flex-wrap items-center justify-between gap-x-2">
              <span className="text-slate-500">{i.label}</span>
              <span className="flex items-center gap-1.5">
                <MoneyText value={i.before} className="text-slate-400" />
                <ArrowLeft className="size-3 text-slate-400" aria-label={t('يصبح')} />
                <MoneyText value={i.after} colored={i.after.startsWith('-')} className="font-semibold" />
              </span>
            </li>
          ))}
        </ul>
      )}
      {p.warnings.length > 0 && action.status === 'pending' && (
        <ul className="mt-2 space-y-1">
          {p.warnings.map((w) => (
            <li key={w} className="flex items-start gap-1.5 text-amber-800 dark:text-amber-300">
              <AlertTriangle className="mt-1 size-3.5 shrink-0" aria-hidden />
              {w}
            </li>
          ))}
        </ul>
      )}
      {action.status === 'failed' && action.error && <p className="mt-2 text-rose-700 dark:text-rose-300">{action.error}</p>}
      {action.status === 'pending' && (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button size="sm" icon={<Check className="size-4" />} loading={decide.isPending && decide.variables === 'confirm'} disabled={decide.isPending} onClick={() => decide.mutate('confirm')}>
            {t('تأكيد التنفيذ')}
          </Button>
          <Button size="sm" variant="secondary" icon={<X className="size-4" />} loading={decide.isPending && decide.variables === 'cancel'} disabled={decide.isPending} onClick={() => decide.mutate('cancel')}>
            {t('إلغاء')}
          </Button>
        </div>
      )}
    </div>
  );
}

/** Direct execution of complete, low-risk commands — off unless the user turns it on. */
function DirectExecutionToggle({ status }: { status: AiStatus }) {
  const qc = useQueryClient();
  const toast = useToast();
  // Shown at once; saved on the server, and put back if saving fails.
  const [on, setOn] = useState(status.directExecution);
  const save = useMutation({
    mutationFn: (value: boolean) => api.put<AiStatus>('/ai/settings', { directExecution: value }),
    onSuccess: (s) => {
      qc.setQueryData([KEY, 'status'], s);
      setOn(s.directExecution);
      toast.success(s.directExecution ? t('سيُنفَّذ المصروف والدخل والشراء بالبطاقة مباشرة عند اكتمال الأمر') : t('كل عملية ستنتظر تأكيدك'));
    },
    onError: (err) => {
      setOn(status.directExecution);
      toast.error(errorText(err));
    },
  });
  return (
    <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-white p-3 text-sm dark:border-slate-700 dark:bg-slate-900">
      <input
        type="checkbox"
        className="mt-0.5 size-4 shrink-0 accent-brand-600"
        checked={on}
        disabled={save.isPending}
        onChange={(e) => {
          setOn(e.target.checked);
          save.mutate(e.target.checked);
        }}
      />
      <span>
        <span className="block font-semibold text-slate-800 dark:text-slate-100">{t('تنفيذ مباشر للعمليات البسيطة')}</span>
        <span className="block text-xs leading-5 text-slate-500">
          {t('المصروف والدخل والشراء بالبطاقة تُنفَّذ فوراً عندما يكون الأمر كاملاً وواضحاً. التحويلات والديون والسلف وسداد البطاقات تنتظر تأكيدك دائماً.')}
        </span>
      </span>
    </label>
  );
}

/** The figures the assistant works from — exactly what the server calculated. */
function SnapshotPanel() {
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: [KEY, 'snapshot'], queryFn: () => api.get<FinancialSnapshot>('/ai/snapshot'), enabled: open });
  const s = q.data;
  return (
    <Card>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-center justify-between gap-3 px-5 py-4 text-start">
        <span>
          <span className="block text-sm font-bold text-slate-900 dark:text-white">{t('الأرقام التي يعتمد عليها المساعد')}</span>
          <span className="text-xs text-slate-500">{t('محسوبة بدقة من بياناتك على الخادم — بدون ذكاء اصطناعي')}</span>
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
                  [t('دخل هذا الشهر'), <MoneyText key="i" value={s.currentMonth.income} />],
                  [t('مصروفات هذا الشهر'), <MoneyText key="e" value={s.currentMonth.expenses} />],
                  [t('الصافي'), <MoneyText key="n" value={s.currentMonth.net} colored />],
                  [t('نسبة الادخار'), formatPercent(s.currentMonth.savingsRatePercent, { keepDecimals: true })],
                  [t('إجمالي الأرصدة'), <MoneyText key="b" value={s.totalBalance} />],
                  [t('مديونية البطاقات'), <MoneyText key="c" value={s.creditCardDebt} />],
                  [t('متوقع صرفه هذا الشهر'), <MoneyText key="p" value={s.currentMonth.projectedMonthExpenses} />],
                  [t('متكررة خلال 30 يوماً'), t('{0} موعد', [s.recurring.next30Days.count])],
                  [t('استخدام الميزانية'), s.budget?.usagePercent ? formatPercent(s.budget.usagePercent, { keepDecimals: true }) : t('لا توجد ميزانية')],
                  [t('سلف مستحقة لك'), <MoneyText key="l" value={s.loans.outstanding} />],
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
      <CardHeader title={t('قبل أن تبدأ')} subtitle={t('المساعد يحتاج موافقتك لاستخدام أرقامك')} icon={<ShieldCheck className="size-4" />} />
      <div className="flex flex-col gap-4 p-5 text-sm leading-7 text-slate-600 dark:text-slate-300">
        <p>{t('للإجابة على أسئلتك، يُرسَل ملخص لأرقامك إلى مزود الذكاء الاصطناعي ({0}) مع كل سؤال:', [status.model])}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
            <p className="mb-1 font-semibold text-slate-800 dark:text-slate-100">{t('ما يُرسَل')}</p>
            <ul className="list-disc ps-5 text-[13px]">
              <li>{t('إجماليات الدخل والمصروفات لآخر 12 شهراً')}</li>
              <li>{t('أسماء تصنيفاتك ومصادر دخلك ومحافظك وبطاقاتك وأرصدتها')}</li>
              <li>{t('الميزانية والمعاملات المتكررة، والمتبقي من كل دين وسلفة وموعده (بلا أسماء)')}</li>
              <li>{t('سؤالك وآخر رسائل المحادثة (ومنها أوامر العمليات التي تكتبها)')}</li>
            </ul>
          </div>
          <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
            <p className="mb-1 font-semibold text-slate-800 dark:text-slate-100">{t('ما لا يُرسَل أبداً')}</p>
            <ul className="list-disc ps-5 text-[13px]">
              <li>{t('بريدك الإلكتروني ورقم موبايلك وكلمة المرور')}</li>
              <li>{t('الملاحظات والأوصاف وتفاصيل معاملاتك الفردية')}</li>
              <li>{t('أسماء الأشخاص في ديونك وسلفك')}</li>
              <li>{t('أي بيانات لمستخدمين آخرين')}</li>
            </ul>
          </div>
        </div>
        {status.freeTier && (
          <p className="rounded-xl bg-amber-50 px-3 py-2 text-[13px] leading-6 text-amber-800 ring-1 ring-amber-200/70 dark:bg-amber-950/30 dark:text-amber-200 dark:ring-amber-900/50" data-ai-free-tier>
            {t('يعمل المساعد حالياً على الباقة المجانية من المزود: قد يستخدم المزود سؤالك والإجابة وملخص أرقامك لتحسين منتجاته، وقد يقرؤها موظفون لديه. لا تكتب في أسئلتك ما لا تريد مشاركته.')}
          </p>
        )}
        <p className="text-xs text-slate-500">
          {t('الإجابات للمساعدة والتوعية فقط وليست استشارة مالية مرخّصة. يمكنك إيقاف المشاركة في أي وقت.')}{' '}
          <Link to="/privacy#ai" className="font-semibold text-brand-700 hover:underline dark:text-brand-300">
            {t('التفاصيل في سياسة الخصوصية')}
          </Link>
        </p>
        <div>
          <Button icon={<Sparkles className="size-4" />} loading={accept.isPending} onClick={() => accept.mutate()}>
            {t('أوافق وأبدأ')}
          </Button>
        </div>
      </div>
    </Card>
  );
}

function Bubble({ message, conversationId, onChoose, choosing }: { message: Pick<AiMessage, 'role' | 'content' | 'meta'>; conversationId?: number | null; onChoose?: (text: string) => void; choosing?: boolean }) {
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
        <span className="sr-only">{mine ? t('أنت: ') : t('المساعد: ')}</span>
        {message.content}
        {message.meta?.type === 'action' && <ActionCard action={message.meta.action} conversationId={conversationId ?? null} />}
        {message.meta?.type === 'clarify' && onChoose && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {message.meta.options.map((o) => (
              <button
                key={o}
                type="button"
                disabled={choosing}
                onClick={() => onChoose(`${message.meta?.type === 'clarify' ? message.meta.label : ''}: ${o}`)}
                className="rounded-full border border-brand-300 bg-brand-50 px-3 py-1 text-[13px] text-brand-800 transition-colors hover:bg-brand-100 disabled:opacity-50 dark:border-brand-500/40 dark:bg-brand-500/10 dark:text-brand-300"
              >
                {o}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** The assistant is for Pro: what it does and where to subscribe; earlier conversations stay readable below. */
function ProCard({ hasHistory }: { hasHistory: boolean }) {
  return (
    <Card>
      <div data-ai-pro-only>
        <EmptyState
          icon={<Crown />}
          title={t('المساعد الذكي — لمشتركي Pro')}
          description={
            hasHistory
              ? t('محادثاتك السابقة محفوظة: يمكنك قراءتها أو حذفها. اشترك في Pro لتسأل من جديد.')
              : t('اسأل عن أموالك بكلماتك واحصل على إجابة من أرقامك، أو اطلب منه تجهيز عملية لتراجعها وتؤكدها. متاح لمشتركي Pro وفي التجربة المجانية.')
          }
          action={
            <Link to="/subscription" className={buttonClass('primary')}>
              <Crown className="size-4" aria-hidden />
              {t('الترقية إلى Pro')}
            </Link>
          }
        />
      </div>
    </Card>
  );
}

/** The conversations and the open one. `readOnly`: an account whose Pro ended reads and deletes them, and asks nothing. */
function Chat({ status, readOnly = false }: { status: AiStatus; readOnly?: boolean }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [conversationId, setConversationId] = useState<number | null>(null);
  const [question, setQuestion] = useState('');
  const [optimistic, setOptimistic] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<AiConversation | null>(null);
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const [listOpen, setListOpen] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  const conversations = useQuery({ queryKey: [KEY, 'conversations'], queryFn: () => api.get<AiConversation[]>('/ai/conversations') });
  const detail = useQuery({
    queryKey: [KEY, 'conversation', conversationId],
    queryFn: () => api.get<AiConversationDetail>(`/ai/conversations/${conversationId}`),
    enabled: conversationId !== null,
  });

  const askMutation = useMutation({
    // One request id per question: a retried request returns the same answer (never a second operation).
    mutationFn: (q: string) => api.post<AiAnswer>('/ai/ask', { question: q, conversationId, requestId: newRequestId() }),
    onMutate: (q) => setOptimistic(q),
    onSuccess: async (res) => {
      setQuestion('');
      setConversationId(res.conversationId);
      const ran = res.answer.meta?.type === 'action' && res.answer.meta.action.status === 'executed';
      await Promise.all([
        qc.invalidateQueries({ queryKey: [KEY, 'conversation', res.conversationId] }),
        qc.invalidateQueries({ queryKey: [KEY, 'conversations'] }),
        qc.invalidateQueries({ queryKey: [KEY, 'status'] }),
        ran ? refreshAppData(qc) : Promise.resolve(),
      ]);
    },
    onError: (err) => toast.error(errorText(err)),
    onSettled: () => setOptimistic(null),
  });
  const remove = useMutation({
    mutationFn: (id: number) => api.delete(`/ai/conversations/${id}`),
    onSuccess: (_d, id) => {
      if (id === conversationId) setConversationId(null);
      void qc.invalidateQueries({ queryKey: [KEY, 'conversations'] });
      toast.success(t('تم حذف المحادثة'));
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
  const conversationList = (
    <ul className={cn('overflow-y-auto p-2', desktop && 'max-h-72 lg:max-h-[28rem]')}>
      {(conversations.data ?? []).length === 0 && <li className="px-2 py-3 text-xs text-slate-500">{t('لا توجد محادثات بعد.')}</li>}
      {(conversations.data ?? []).map((c) => (
        <li key={c.id} className="group flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
            setConversationId(c.id);
            setListOpen(false);
          }}
            className={cn(
              'min-w-0 flex-1 truncate rounded-lg px-2.5 py-2 text-start text-[13px]',
              c.id === conversationId ? 'bg-brand-50 font-semibold text-brand-800 dark:bg-brand-500/10 dark:text-brand-300' : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800',
            )}
          >
            {c.title}
          </button>
          <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} aria-label={t('حذف {0}', [c.title])} title={t('حذف')} onClick={() => setConfirmDelete(c)} />
        </li>
      ))}
    </ul>
  );
  const over = question.length > AI_LIMITS.maxQuestionChars;
  if (readOnly && (conversations.data ?? []).length === 0) return null;

  return (
    <div className="grid gap-4 lg:grid-cols-[16rem_1fr]">
      {!desktop && (
        // Phones and tablets: the conversations in a sheet (Claude Design) — the chat takes the screen.
        <div className="flex items-center justify-between gap-2">
          <Button variant="secondary" size="sm" onClick={() => setListOpen(true)} aria-haspopup="dialog">
            {t('المحادثات')} ({(conversations.data ?? []).length})
          </Button>
          {!readOnly && (
            <Button size="sm" variant="ghost" icon={<MessageSquarePlus className="size-4" />} onClick={() => setConversationId(null)}>
              {t('محادثة جديدة')}
            </Button>
          )}
        </div>
      )}
      {!desktop && (
        <Modal open={listOpen} onClose={() => setListOpen(false)} title={t('المحادثات')} guard={false}>
          {conversationList}
        </Modal>
      )}
      <Card className={cn('h-fit', !desktop && 'hidden')}>
        <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 dark:border-slate-800">
          <span className="text-sm font-bold text-slate-800 dark:text-slate-100">{t('المحادثات')}</span>
          {!readOnly && (
            <Button size="sm" variant="ghost" icon={<MessageSquarePlus className="size-4" />} onClick={() => setConversationId(null)} aria-label={t('محادثة جديدة')} title={t('محادثة جديدة')} />
          )}
        </div>
        {conversationList}
      </Card>

      <Card className="flex min-h-[28rem] flex-col">
        <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-5" aria-live="polite">
          {empty && readOnly && conversationId === null ? (
            <p className="py-8 text-center text-sm text-slate-500">{t('اختر محادثة لقراءتها.')}</p>
          ) : empty && !readOnly ? (
            <div className="flex flex-col items-center gap-4 py-8 text-center">
              <span className="grid size-12 place-items-center rounded-2xl bg-brand-600 text-white">
                <Bot className="size-6" aria-hidden />
              </span>
              <div>
                <p className="font-bold text-slate-900 dark:text-white">{t('اسأل عن أموالك')}</p>
                <p className="mt-1 text-sm text-slate-500">
                  {status.actionsAvailable ? t('يجيب من أرقامك المسجلة، ويجهّز العمليات التي تطلبها لتراجعها وتؤكدها.') : t('يجيب من أرقامك المسجلة في التطبيق فقط.')}
                </p>
              </div>
              <div className="flex max-w-xl flex-wrap justify-center gap-2">
                {[...(status.actionsAvailable ? ACTION_PROMPTS : []), ...AI_SUGGESTED_PROMPTS].map((p) => (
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
              {messages.map((m, i) => (
                <Bubble key={m.id} message={m} conversationId={conversationId} onChoose={i === messages.length - 1 && !readOnly ? send : undefined} choosing={askMutation.isPending} />
              ))}
              {optimistic && (
                <>
                  <Bubble message={{ role: 'user', content: optimistic }} />
                  <div className="flex items-center gap-2 ps-10 text-sm text-slate-500" role="status">
                    <Loader2 className="size-4 animate-spin" aria-hidden />
                    {t('المساعد يراجع أرقامك…')}
                  </div>
                </>
              )}
            </>
          )}
          <div ref={endRef} />
        </div>
        {!readOnly && (
        <form
          onSubmit={onSubmit}
          className="border-t border-slate-100 p-3 max-lg:sticky max-lg:bottom-[calc(var(--mobile-nav-h)+env(safe-area-inset-bottom))] max-lg:z-10 max-lg:rounded-b-2xl max-lg:bg-white dark:border-slate-800 max-lg:dark:bg-slate-900"
        >
          <div className="flex items-end gap-2">
            <textarea
              aria-label={t('سؤالك')}
              rows={2}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  send(question);
                }
              }}
              placeholder={status.actionsAvailable ? t('اكتب سؤالك أو أمراً… مثال: سجل مصروف 150 جنيه أكل من الكاش') : t('اكتب سؤالك… مثال: إزاي أقلل مصاريف الأكل؟')}
              className="min-h-11 flex-1 resize-none rounded-xl border border-slate-200 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
            <Button type="submit" icon={<Send className="size-4 rtl:-scale-x-100" />} loading={askMutation.isPending} disabled={question.trim().length < 2 || over} aria-label={t('إرسال')}>
              {t('إرسال')}
            </Button>
          </div>
          <p className={cn('mt-1.5 flex justify-between text-[11px]', over ? 'text-rose-600' : 'text-slate-400')}>
            <span>
              {t('أسئلة اليوم: {0} من {1}', [status.usageToday.questions, status.limits.perDay])}
            </span>
            <span className="num">
              {question.length}/{AI_LIMITS.maxQuestionChars}
            </span>
          </p>
        </form>
        )}
      </Card>
      <ConfirmDialog
        open={!!confirmDelete}
        title={t('حذف المحادثة')}
        message={confirmDelete ? t('سيتم حذف «{0}» وكل رسائلها.', [confirmDelete.title]) : ''}
        confirmLabel={t('حذف')}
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
      toast.success(t('تم إيقاف مشاركة بياناتك مع المساعد'));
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
  const stopSharing = (
    <button type="button" className="font-semibold text-brand-700 hover:underline dark:text-brand-400" onClick={() => revoke.mutate()} disabled={revoke.isPending}>
      {t('إيقاف المشاركة')}
    </button>
  );
  return (
    <div className="flex flex-col gap-4">
      {!s.available ? (
        <Card>
          <CardHeader title={t('المساعد الذكي غير مفعّل بعد')} subtitle={t('لم يُضبط مزود ذكاء اصطناعي على الخادم')} icon={<Bot className="size-4" />} />
          <p className="p-5 text-sm leading-7 text-slate-600 dark:text-slate-300">
            {t('عند تفعيله من إدارة المنصة ستتمكن من سؤال المساعد عن أموالك. حتى ذلك الحين يمكنك الاطلاع على أرقامك المحسوبة أدناه، وعلى التقارير ولوحة التحكم.')}
          </p>
        </Card>
      ) : s.requiresPro ? (
        <>
          <ProCard hasHistory={s.consented} />
          {s.consented && (
            <>
              <Chat status={s} readOnly />
              <p className="text-center text-xs text-slate-500">
                {t('لا يُرسَل شيء إلى مزود الذكاء الاصطناعي ما لم تسأل. موافقتك السابقة ما زالت مسجلة ·{0}', [' '])}
                {stopSharing}
              </p>
            </>
          )}
        </>
      ) : !s.consented ? (
        <ConsentCard status={s} onAccepted={(next) => qc.setQueryData([KEY, 'status'], next)} />
      ) : (
        <>
          {s.actionsAvailable && <DirectExecutionToggle status={s} />}
          <Chat status={s} />
          <p className="text-center text-xs text-slate-500">
            {t('الإجابات للمساعدة فقط وليست استشارة مالية مرخّصة · يُرسَل ملخص أرقامك إلى مزود الذكاء الاصطناعي مع كل سؤال ·{0}', [' '])}
            {stopSharing}
          </p>
        </>
      )}
      <SnapshotPanel />
    </div>
  );
}
