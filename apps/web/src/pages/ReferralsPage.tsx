import {
  type MyReferrals,
  REFERRAL_MILESTONE_LABELS,
  REFERRAL_STATUS_LABELS,
  type ReferralLeaderboardEntry,
  type ReferralStatus,
  t,
} from '@pfm/shared';
import { Copy, Crown, Gift, Link2, Medal, Share2, Trophy, UserCheck, UserRound, Users } from 'lucide-react';
import { Badge, type BadgeTone, Card, CardHeader } from '../components/ui/Card';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { COPY_FAILED, COPY_SUCCESS, copyText } from '../features/billing/checkout';
import { useMyReferrals, useReferralLeaderboard, useReferralSettings } from '../features/referrals/hooks';
import { MemberPhoto } from '../features/settings/avatar';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { formatDate, formatTimestamp } from '../lib/format';

/**
 * /referrals — «ادعُ أصدقاءك»: the account's code and link, its counts and
 * progress toward each reward, the rewards it got, and the referral
 * leaderboard. Every number comes from the server; a referred account is
 * shown only by its order and status, never by who it is.
 */
export function ReferralsPage() {
  const q = useMyReferrals();
  if (q.isError) return <ErrorState message={t('تعذر تحميل الإحالات')} onRetry={() => q.refetch()} />;
  if (q.isPending) {
    return (
      <div className="mx-auto flex max-w-5xl flex-col gap-4" aria-busy>
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-36" />
        ))}
      </div>
    );
  }
  const r = q.data;
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-5">
      <p className="text-sm text-slate-500">{t('شارك رابطك: كل 5 أصدقاء يسجّلون ويؤكدون بريدهم = شهر Pro لك، ومع الاشتراكات المدفوعة تكبر مكافأتك: 2 = شهر، 5 = 3 أشهر، 10 = 6 أشهر، 20 = سنة، ثم سنة عند كل مضاعفة.')}</p>
      <ShareCard r={r} />
      <Numbers r={r} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Progress
          icon={<UserCheck className="size-4" />}
          title={t('مكافأة التسجيلات')}
          hint={t('شهر Pro لكل 5 تسجيلات ناجحة')}
          current={r.registrationProgress.current}
          per={r.registrationProgress.per}
          earned={r.registrationProgress.earned}
          kind="registrations"
        />
        <PaidLadder r={r} />
      </div>
      <Leaderboard hidden={r.leaderboardHidden} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Invites r={r} />
        <Rewards r={r} />
      </div>
    </div>
  );
}

function ShareCard({ r }: { r: MyReferrals }) {
  const toast = useToast();
  const copy = async (v: string) => (await copyText(v) ? toast.success(COPY_SUCCESS()) : toast.error(COPY_FAILED()));
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const share = async () => {
    try {
      await navigator.share({ title: t('مالي'), text: t('سجّل في مالي برابطي ونظّم فلوسك في مكان واحد:'), url: r.link });
    } catch {
      /* the person closed the share sheet */
    }
  };
  return (
    <Card className="overflow-hidden" data-share>
      <div className="flex flex-col gap-4 bg-gradient-to-br from-brand-500/10 via-transparent to-transparent p-5 sm:flex-row sm:items-center">
        <span className="grid size-12 shrink-0 place-items-center rounded-2xl bg-brand-600 text-white shadow-sm" aria-hidden>
          <Gift className="size-6" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-lg font-bold text-slate-900 dark:text-white">{t('ادعُ أصدقاءك واكسب Pro')}</p>
          <p className="text-sm text-slate-500">{t('الرابط متاح لكل الحسابات، حتى المجانية.')}</p>
        </div>
      </div>
      <div className="grid gap-3 border-t border-slate-100 p-5 sm:grid-cols-[auto_1fr] dark:border-slate-800">
        <div>
          <p className="text-xs text-slate-500">{t('كود الإحالة')}</p>
          <div className="mt-1 flex items-center gap-1">
            <span className="num rounded-lg bg-slate-100 px-3 py-1.5 text-lg font-bold tracking-widest text-slate-900 dark:bg-slate-800 dark:text-white" dir="ltr" data-code>
              {r.code}
            </span>
            <IconButton label={t('نسخ الكود')} onClick={() => copy(r.code)} icon={<Copy className="size-4" />} />
          </div>
        </div>
        <div className="min-w-0">
          <p className="text-xs text-slate-500">{t('رابط الإحالة')}</p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <span className="num min-w-0 basis-full truncate rounded-lg border sm:flex-1 sm:basis-0 border-slate-200 px-3 py-2 text-sm text-slate-700 dark:border-slate-700 dark:text-slate-300" dir="ltr" data-link>
              {r.link}
            </span>
            <button type="button" onClick={() => copy(r.link)} className={BTN}>
              <Link2 className="size-4" aria-hidden />
              {t('نسخ الرابط')}
            </button>
            {canShare && (
              <button type="button" onClick={share} className={cn(BTN, 'bg-brand-600 text-white hover:bg-brand-700 dark:bg-brand-600 dark:text-white')}>
                <Share2 className="size-4" aria-hidden />
                {t('مشاركة الرابط')}
              </button>
            )}
          </div>
        </div>
      </div>
    </Card>
  );
}

const BTN =
  'inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800';

function IconButton({ label, onClick, icon }: { label: string; onClick: () => void; icon: React.ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className="grid size-9 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 dark:hover:bg-slate-800 dark:hover:text-slate-200"
    >
      {icon}
    </button>
  );
}

function Numbers({ r }: { r: MyReferrals }) {
  const items: [string, string | number, string?][] = [
    [t('تسجيلات ناجحة'), r.registrations, r.awaitingEmail ? t('+{0} بانتظار تأكيد البريد', [r.awaitingEmail]) : undefined],
    [t('اشتراكات Pro مدفوعة مؤهلة'), r.paidLadder.eligible, r.paid > r.paidLadder.eligible ? t('{0} لا تُحتسب (اشتراك ملغى)', [r.paid - r.paidLadder.eligible]) : undefined],
    [t('شهور Pro كسبتها'), r.rewardMonths, t('{0} من التسجيلات · {1} من الاشتراكات', [r.registrationProgress.earned, r.paidLadder.months])],
    [t('Pro حتى'), r.proUntil ? formatDate(new Date(r.proUntil).toLocaleDateString('en-CA')) : t('غير مشترك')],
  ];
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {items.map(([label, value, hint]) => (
        <Card key={label} className="p-4">
          <p className="text-xs text-slate-500">{label}</p>
          <p className="num mt-1 text-xl font-bold text-slate-900 dark:text-white">{value}</p>
          {hint && <p className="mt-0.5 text-xs text-slate-500">{hint}</p>}
        </Card>
      ))}
    </div>
  );
}

function Progress({ icon, title, hint, current, per, earned, kind }: { icon: React.ReactNode; title: string; hint: string; current: number; per: number; earned: number; kind: string }) {
  return (
    <Card data-progress={kind}>
      <CardHeader title={title} subtitle={hint} icon={icon} />
      <div className="flex flex-col gap-2 p-5 pt-0">
        <div className="flex items-baseline justify-between">
          <span className="num text-2xl font-bold text-slate-900 dark:text-white" dir="ltr">
            {current} / {per}
          </span>
          <span className="text-xs text-slate-500">{t('مكافآت حصلت عليها: {0}', [earned])}</span>
        </div>
        <div className="flex gap-1.5" role="progressbar" aria-valuemin={0} aria-valuemax={per} aria-valuenow={current} aria-label={title}>
          {Array.from({ length: per }, (_, i) => (
            <span key={i} className={cn('h-2 flex-1 rounded-full', i < current ? 'bg-brand-500' : 'bg-slate-200 dark:bg-slate-800')} />
          ))}
        </div>
        <p className="text-xs text-slate-500">{t('باقي {0} للمكافأة التالية', [per - current])}</p>
      </div>
    </Card>
  );
}

/** The paid ladder: rungs reached, the next one and how far it is (rewards add up; earlier paid rewards count toward it). */
function PaidLadder({ r }: { r: MyReferrals }) {
  const l = r.paidLadder;
  const from = l.rungsReached === 0 ? 0 : l.rungs[l.rungsReached - 1]!.threshold;
  const span = l.next.threshold - from;
  const done = Math.min(span, Math.max(0, l.eligible - from));
  const months = (m: number) => (m === 12 ? t('سنة Pro') : m === 1 ? t('شهر Pro') : t('{0} أشهر Pro', [m]));
  return (
    <Card data-progress="paid">
      <CardHeader title={t('مكافأة الاشتراكات المدفوعة')} subtitle={t('مكافآت تراكمية: كلما زاد عدد المشتركين زادت المكافأة')} icon={<Crown className="size-4" />} />
      <div className="flex flex-col gap-3 p-5 pt-0">
        <div className="flex items-baseline justify-between gap-2">
          <span className="num text-2xl font-bold text-slate-900 dark:text-white" dir="ltr">
            {l.eligible} / {l.next.threshold}
          </span>
          <span className="text-xs text-slate-500">{t('شهور Pro من الاشتراكات: {0}', [l.months])}</span>
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800" role="progressbar" aria-valuemin={0} aria-valuemax={span} aria-valuenow={done} aria-label={t('مكافأة الاشتراكات المدفوعة')}>
          <span className="block h-full rounded-full bg-brand-500" style={{ width: `${(done / span) * 100}%` }} />
        </div>
        <p className="text-xs text-slate-500" data-ladder-next>
          {t('باقي {0} للمكافأة التالية: {1}', [l.next.remaining, months(l.next.months)])}
        </p>
        <ol className="flex flex-wrap gap-1.5" aria-label={t('مراحل المكافأة')}>
          {l.rungs.map((g) => (
            <li key={g.threshold} data-rung={g.threshold} data-reached={g.reached || undefined}>
              <Badge tone={g.reached ? 'success' : 'neutral'} dot={g.reached}>
                {t('{0} مشتركين ← {1}', [g.threshold, months(g.months)])}
              </Badge>
            </li>
          ))}
        </ol>
      </div>
    </Card>
  );
}

/** «عضو #XXXX» (an account with no name) in the reader's language; a hidden account as an anonymous member. */
const entryName = (e: ReferralLeaderboardEntry) => (e.name === null ? t('عضو مجهول') : e.name.startsWith('عضو #') ? t('عضو #{0}', [e.name.slice(5)]) : e.name);

function Leaderboard({ hidden }: { hidden: boolean }) {
  const q = useReferralLeaderboard();
  const settings = useReferralSettings();
  const toast = useToast();
  const toggle = (v: boolean) =>
    settings.mutateAsync(v).then(
      () => toast.success(v ? t('ستظهر كعضو مجهول في لوحة المتصدرين') : t('سيظهر اسمك في لوحة المتصدرين')),
      (e) => toast.error(e instanceof ApiError ? e.message : t('تعذر الحفظ')),
    );
  return (
    <Card data-leaderboard>
      <CardHeader title={t('لوحة المتصدرين')} subtitle={t('الترتيب بعدد التسجيلات الناجحة؛ عند التساوي يتقدم من وصل للعدد أولاً. للعرض فقط ولا تمنح مكافآت.')} icon={<Trophy className="size-4" />} />
      <div className="flex flex-col gap-4 p-5 pt-0">
        {q.isError ? (
          <ErrorState message={t('تعذر تحميل لوحة المتصدرين')} onRetry={() => q.refetch()} />
        ) : q.isPending ? (
          <Skeleton className="h-48" />
        ) : q.data.entries.length === 0 ? (
          <EmptyState compact icon={<Trophy />} title={t('لا يوجد متصدرون بعد')} description={t('كن أول من يدعو أصدقاءه.')} />
        ) : (
          <>
            <Podium entries={q.data.entries.slice(0, 3)} />
            {q.data.entries.length > 3 && (
              <ol className="flex flex-col divide-y divide-slate-100 rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                {q.data.entries.slice(3).map((e) => (
                  <Row key={e.rank} e={e} />
                ))}
              </ol>
            )}
            {q.data.me && (
              <div>
                <p className="mb-1 text-xs text-slate-500">{t('ترتيبك')}</p>
                <ol className="rounded-xl border border-brand-500/40">
                  <Row e={q.data.me} />
                </ol>
              </div>
            )}
          </>
        )}
        <label className="flex items-start gap-2 text-sm text-slate-600 dark:text-slate-300">
          <input type="checkbox" className="mt-0.5 size-4 accent-brand-600" checked={hidden} disabled={settings.isPending} onChange={(e) => toggle(e.target.checked)} />
          <span>
            {t('أظهرني كعضو مجهول في لوحة المتصدرين')}
            <span className="block text-xs text-slate-500">{t('لا يؤثر على ترتيبك أو مكافآتك.')}</span>
          </span>
        </label>
      </div>
    </Card>
  );
}

const PLACE = [
  { tone: 'from-amber-400/25 border-amber-400/50 text-amber-600 dark:text-amber-400', label: () => t('المركز الأول') },
  { tone: 'from-slate-300/30 border-slate-400/50 text-slate-500 dark:text-slate-300', label: () => t('المركز الثاني') },
  { tone: 'from-orange-400/20 border-orange-400/40 text-orange-700 dark:text-orange-400', label: () => t('المركز الثالث') },
];

/** The top three: a podium (2 · 1 · 3) on wide screens, a ranked stack on phones. */
function Podium({ entries }: { entries: ReferralLeaderboardEntry[] }) {
  const order = entries.length === 3 ? [entries[1]!, entries[0]!, entries[2]!] : entries;
  return (
    <ol className="grid gap-2 sm:grid-cols-3 sm:items-end" data-podium>
      {order.map((e) => {
        const p = PLACE[e.rank - 1]!;
        return (
          <li
            key={e.rank}
            className={cn(
              'flex items-center gap-3 rounded-2xl border bg-gradient-to-b to-transparent p-4 sm:flex-col sm:text-center',
              p.tone,
              e.rank === 1 ? 'order-first sm:order-none sm:pb-8 sm:pt-6' : e.rank === 2 ? 'sm:pb-5' : 'sm:pb-3',
              e.isMe && 'ring-2 ring-brand-500',
            )}
            data-rank={e.rank}
          >
            <span className="relative grid size-10 shrink-0 place-items-center overflow-hidden rounded-full bg-white/60 dark:bg-slate-900/60" aria-label={p.label()}>
              {e.rank === 1 ? <Crown className="size-5" aria-hidden /> : <Medal className="size-5" aria-hidden />}
              <MemberPhoto avatarKey={e.avatarKey} />
            </span>
            <div className="min-w-0 flex-1 sm:flex-none">
              <p className="truncate font-semibold text-slate-900 dark:text-white">
                {entryName(e)}
                {e.isMe && <span className="ms-1 text-xs text-brand-600 dark:text-brand-400">{t('(أنت)')}</span>}
              </p>
              <p className="text-xs text-slate-500">{p.label()}</p>
            </div>
            <p className="num text-lg font-bold text-slate-900 dark:text-white">
              {e.registrations}
              <span className="ms-1 text-xs font-normal text-slate-500">{t('مسجّل')}</span>
            </p>
          </li>
        );
      })}
    </ol>
  );
}

function Row({ e }: { e: ReferralLeaderboardEntry }) {
  return (
    <li className={cn('flex items-center gap-3 px-4 py-2.5 text-sm', e.isMe && 'bg-brand-50/60 dark:bg-brand-500/10')} data-rank={e.rank}>
      <span className="num w-8 shrink-0 text-center font-bold text-slate-500">{e.rank}</span>
      <span aria-hidden className={cn('relative grid size-7 shrink-0 place-items-center overflow-hidden rounded-full text-xs font-bold', e.anonymous ? 'bg-slate-100 text-slate-400 dark:bg-slate-800' : 'bg-brand-100 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300')}>
        {e.anonymous ? <UserRound className="size-3.5" /> : entryName(e).slice(0, 1)}
        <MemberPhoto avatarKey={e.avatarKey} />
      </span>
      <span className="min-w-0 flex-1 truncate text-slate-800 dark:text-slate-100">
        {entryName(e)}
        {e.isMe && <span className="ms-1 text-xs text-brand-600 dark:text-brand-400">{t('(أنت)')}</span>}
      </span>
      {e.paid > 0 && <span className="text-xs text-slate-500">{t('{0} مدفوع', [e.paid])}</span>}
      <span className="num font-semibold text-slate-900 dark:text-white">{e.registrations}</span>
    </li>
  );
}

const STATUS_TONE: Record<ReferralStatus, BadgeTone> = { awaiting_email: 'neutral', registered: 'brand', paid: 'success' };

function Invites({ r }: { r: MyReferrals }) {
  return (
    <Card>
      <CardHeader title={t('دعواتك')} subtitle={t('حالة كل دعوة دون أي بيانات عن صاحبها')} icon={<Users className="size-4" />} />
      {r.referrals.length === 0 ? (
        <EmptyState compact icon={<Users />} title={t('لا توجد دعوات بعد')} description={t('شارك رابطك لتبدأ.')} />
      ) : (
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {[...r.referrals].reverse().map((x) => (
            <li key={x.n} className="flex items-center gap-3 px-5 py-2.5 text-sm" data-invite={x.status}>
              <span className="num text-slate-500">{t('دعوة #{0}', [x.n])}</span>
              <Badge tone={STATUS_TONE[x.status]}>{t(REFERRAL_STATUS_LABELS[x.status])}</Badge>
              <span className="ms-auto text-xs text-slate-500">{formatTimestamp(x.joinedAt)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Rewards({ r }: { r: MyReferrals }) {
  return (
    <Card>
      <CardHeader title={t('سجل المكافآت')} subtitle={t('كل مكافأة تُضاف بعد نهاية اشتراكك الحالي')} icon={<Gift className="size-4" />} />
      {r.rewards.length === 0 ? (
        <EmptyState compact icon={<Gift />} title={t('لا توجد مكافآت بعد')} description={t('أول مكافأة عند 5 تسجيلات ناجحة أو 2 اشتراك مدفوع.')} />
      ) : (
        <ul className="divide-y divide-slate-100 dark:divide-slate-800">
          {r.rewards.map((w) => (
            <li key={`${w.milestone}-${w.milestoneNumber}`} className="flex flex-col gap-0.5 px-5 py-2.5 text-sm" data-reward={w.milestone}>
              <div className="flex items-center gap-2">
                <span className="font-semibold text-slate-900 dark:text-white">
                  {w.months === 0 ? t('مرحلة محققة') : w.months === 1 ? t('شهر Pro') : w.months === 12 ? t('سنة Pro') : t('{0} أشهر Pro', [w.months])}
                </span>
                <Badge tone="brand">{t(REFERRAL_MILESTONE_LABELS[w.milestone])}</Badge>
                <span className="ms-auto text-xs text-slate-500">{formatTimestamp(w.grantedAt)}</span>
              </div>
              <p className="text-xs text-slate-500">
                {w.milestone === 'registrations' ? t('عند {0} تسجيلات ناجحة', [w.threshold]) : t('عند {0} اشتراكات مدفوعة', [w.threshold])}
                {' · '}
                {w.startsAt && w.endsAt ? t('من {0} إلى {1}', [formatTimestamp(w.startsAt), formatTimestamp(w.endsAt)]) : t('مغطاة بمكافآتك السابقة')}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
