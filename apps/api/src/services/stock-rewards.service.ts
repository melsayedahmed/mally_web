/**
 * Stock-market tasks, challenges and achievements: evaluation and awards.
 *
 * evaluate() reads the user's own evidence (Row Level Security scope):
 * - stored records with their creation time — trades (buy / sell /
 *   dividend, reversed ones excluded), meaningful journal entries (copies
 *   excluded), saved what-if scenarios (empty or repeated ones excluded),
 *   rebalancing targets, price alerts, manual prices, goals and corporate
 *   actions (cancelled excluded). These exist from before the feature, so
 *   history is recognised with the record's own date;
 * - subscriptions, each with the time of the step itself: offerings followed,
 *   rights entitlements, eligibility checks, applications the user marked
 *   submitted (one per offering), final allocation results, applications
 *   completed with every amount reconciled (and some money or a linked
 *   purchase behind them) and their outcome reviews — never the amounts;
 * - interactions the API recorded when it served an analysis with real data
 *   (stock_interactions, from launch on — past views were never stored).
 * It computes every task, challenge (lifetime, and each weekly / monthly
 * window in the app's timezone) and achievement, then awards whatever is
 * complete and not yet in the ledger through award_stock_points() — the
 * points come from the global xp_rules (rules stock_<id>) and land in the
 * app's one points ledger (xp_transactions), the award key makes each one
 * once. The stock page reads its part of that ledger (stock_points_awards):
 * there is no separate stock balance.
 * Running it again (or concurrently) awards nothing new. Nothing here reads
 * or writes money, wallets, holdings or XP.
 */
import {
  ANALYSIS_INTERACTIONS,
  type IsoDate,
  NEWS_INTERACTIONS,
  PROVIDER_INTERACTIONS,
  REVIEW_INTERACTIONS,
  STOCK_ACHIEVEMENTS,
  STOCK_CHALLENGES,
  STOCK_REWARD_TARGETS as T,
  STOCK_TASKS,
  type StockAchievementView,
  type StockChallengeView,
  type StockDateBasis,
  type StockInteraction,
  type StockPointsEntry,
  type StockPointsHistory,
  type StockRecordEvidence,
  type StockRewardAward,
  type StockRewardsView,
  type StockTaskView,
  appTimeZone,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { runAsTenant } from '../db/tenant';
import { weekStart } from '../gamification/engine';

export interface RewardAvailability {
  /** A licensed market-data provider is active (benchmarks, indices). */
  prices: boolean;
  /** A licensed news source is active. */
  news: boolean;
}

// ---------------------------------------------------------------- interactions (recorded by routes)

/**
 * Record that the API served `kind` with real data to the signed-in user.
 * Once per kind, reference and day; a failure never affects the request
 * (it runs in a savepoint and is swallowed).
 */
export async function recordInteraction(db: Database, kind: StockInteraction, ref: string | number = ''): Promise<void> {
  await db.transaction((tx) => tx.query('SELECT record_stock_interaction($1, $2)', [kind, String(ref)])).catch(() => undefined);
}

// ---------------------------------------------------------------- evidence

interface Ev {
  at: Date;
  ref: string;
  basis: StockDateBasis;
}
interface Interaction {
  kind: StockInteraction;
  ref: string;
  day: IsoDate;
  at: Date;
}
interface Evidence {
  records: Record<StockRecordEvidence, Ev[]>;
  interactions: Interaction[];
}

const byTime = (a: { at: Date }, b: { at: Date }) => a.at.getTime() - b.at.getTime();
const norm = (s: string | null | undefined) => (s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

async function loadEvidence(q: Queryable): Promise<Evidence> {
  const records: Evidence['records'] = {
    buy: [],
    sell: [],
    dividend: [],
    journal: [],
    decision_review: [],
    scenario: [],
    targets: [],
    alert: [],
    price: [],
    goal: [],
    corporate_action: [],
    offering: [],
    rights_entitlement: [],
    eligibility_review: [],
    application: [],
    allocation_result: [],
    subscription_reconciled: [],
    subscription_review: [],
  };
  const push = (k: StockRecordEvidence, id: number, at: Date, basis: StockDateBasis = 'record') => records[k].push({ at: new Date(at), ref: String(id), basis });

  const { rows: trades } = await q.query<{ id: number; type: 'buy' | 'sell' | 'dividend'; created_at: Date }>(
    `SELECT id, type, created_at FROM investment_transactions WHERE reversed_at IS NULL AND type IN ('buy', 'sell', 'dividend') ORDER BY created_at, id`,
  );
  for (const t of trades) push(t.type, t.id, t.created_at);

  const { rows: journal } = await q.query<{ id: number; title: string | null; thesis: string | null; risks: string | null; assumptions: string | null; follow_up: string | null; outcome: string | null; lessons: string | null; created_at: Date; updated_at: Date }>(
    'SELECT id, title, thesis, risks, assumptions, follow_up, outcome, lessons, created_at, updated_at FROM investment_journal_entries ORDER BY created_at, id',
  );
  const seenJournal = new Set<string>();
  for (const j of journal) {
    const texts = [j.thesis, j.risks, j.assumptions, j.follow_up, j.outcome, j.lessons];
    if (!texts.some((t) => norm(t).length >= T.journalMinChars)) continue;
    const signature = [j.title, ...texts].map(norm).join('|');
    if (seenJournal.has(signature)) continue; // a copy of an earlier entry
    seenJournal.add(signature);
    push('journal', j.id, j.created_at);
    if (norm(j.outcome).length >= 10 || norm(j.lessons).length >= 10) {
      // When the outcome / lessons were added isn't stored: the entry's last update is the best known date.
      const edited = new Date(j.updated_at).getTime() !== new Date(j.created_at).getTime();
      push('decision_review', j.id, edited ? j.updated_at : j.created_at, edited ? 'record_updated' : 'record');
    }
  }

  const { rows: scenarios } = await q.query<{ id: number; portfolio_id: number; global_percent: string | null; items: unknown; created_at: Date }>(
    'SELECT id, portfolio_id, global_percent::text, items, created_at FROM investment_scenarios ORDER BY created_at, id',
  );
  const seenScenario = new Set<string>();
  for (const s of scenarios) {
    const items = Array.isArray(s.items) ? s.items : [];
    if ((s.global_percent === null || Number(s.global_percent) === 0) && items.length === 0) continue; // nothing simulated
    const signature = `${s.portfolio_id}|${s.global_percent}|${JSON.stringify(items)}`;
    if (seenScenario.has(signature)) continue;
    seenScenario.add(signature);
    push('scenario', s.id, s.created_at);
  }

  const { rows: plans } = await q.query<{ id: number; targets: unknown; cash_percent: string | null; created_at: Date }>(
    'SELECT id, targets, cash_percent::text, created_at FROM investment_rebalance_plans ORDER BY created_at, id',
  );
  for (const p of plans) if ((Array.isArray(p.targets) && p.targets.length > 0) || p.cash_percent !== null) push('targets', p.id, p.created_at);

  const simple: [StockRecordEvidence, string][] = [
    ['alert', 'SELECT id, created_at FROM investment_alerts ORDER BY created_at, id'],
    // Prices you recorded (automatic ones are not an activity of yours).
    ['price', "SELECT id, created_at FROM investment_prices WHERE entry_method <> 'auto' ORDER BY created_at, id"],
    ['goal', 'SELECT id, created_at FROM investment_goals ORDER BY created_at, id'],
    ['corporate_action', `SELECT id, created_at FROM investment_corporate_actions WHERE status <> 'cancelled' ORDER BY created_at, id`],
    // Subscriptions: the time each step was recorded (the offering's / application's own timestamps).
    ['offering', `SELECT id, created_at FROM investment_offerings WHERE phase <> 'cancelled' ORDER BY created_at, id`],
    ['rights_entitlement', `SELECT id, created_at FROM investment_corporate_actions WHERE action_type = 'rights' AND status <> 'cancelled' ORDER BY created_at, id`],
    [
      'eligibility_review',
      `SELECT id, eligibility_checked_at AS created_at FROM investment_corporate_actions WHERE action_type = 'rights' AND status <> 'cancelled' AND eligibility_status <> 'unverified' ORDER BY eligibility_checked_at, id`,
    ],
    // One per offering: applying twice for the same offering is not two activities.
    [
      'application',
      `SELECT id, created_at FROM (SELECT DISTINCT ON (offering_id) id, submitted_at AS created_at FROM investment_subscription_applications
         WHERE submitted_at IS NOT NULL AND status <> 'cancelled' ORDER BY offering_id, submitted_at, id) a ORDER BY created_at, id`,
    ],
    ['allocation_result', `SELECT id, allocation_final_at AS created_at FROM investment_subscription_applications WHERE allocation_final_at IS NOT NULL AND status <> 'cancelled' ORDER BY allocation_final_at, id`],
    [
      'subscription_reconciled',
      `SELECT a.id, a.completed_at AS created_at FROM investment_subscription_applications a
        WHERE a.status = 'completed'
          AND (EXISTS (SELECT 1 FROM investment_transactions t WHERE t.subscription_id = a.id AND t.type = 'subscription_payment' AND t.reversed_at IS NULL)
            OR EXISTS (SELECT 1 FROM investment_subscription_allocations l WHERE l.application_id = a.id AND l.linked_existing AND l.voided_at IS NULL))
        ORDER BY a.completed_at, a.id`,
    ],
    [
      'subscription_review',
      `SELECT id, reviewed_at AS created_at FROM investment_subscription_applications WHERE status = 'completed' AND length(btrim(outcome_review)) >= ${T.journalMinChars} ORDER BY reviewed_at, id`,
    ],
  ];
  for (const [k, sql] of simple) for (const r of (await q.query<{ id: number; created_at: Date }>(sql)).rows) push(k, r.id, r.created_at);

  const { rows: inter } = await q.query<{ kind: StockInteraction; ref: string; day: string; created_at: Date }>(
    'SELECT kind, ref, day::text AS day, created_at FROM stock_interactions ORDER BY created_at, kind, ref',
  );
  return { records, interactions: inter.map((i) => ({ kind: i.kind, ref: i.ref, day: i.day, at: new Date(i.created_at) })) };
}

// ---------------------------------------------------------------- computing

interface Candidate {
  rule: string;
  key: string;
  at: Date;
  basis: StockDateBasis;
  detail: Record<string, string | number>;
}

/** The Nth (1-based) item in time order, or null. */
const nth = <E extends { at: Date }>(items: E[], n: number) => [...items].sort(byTime)[n - 1] ?? null;
const latest = (...dates: (Date | null | undefined)[]) => (dates.some((d) => !d) ? null : new Date(Math.max(...dates.map((d) => d!.getTime()))));

function firstInteraction(ev: Evidence, kinds: readonly StockInteraction[]): Interaction | null {
  return ev.interactions.find((i) => kinds.includes(i.kind)) ?? null;
}
/** First use of each distinct value of `key` among the interactions of `kinds`, in time order. */
function distinctFirsts(ev: Evidence, kinds: readonly StockInteraction[], key: (i: Interaction) => string): Interaction[] {
  const seen = new Map<string, Interaction>();
  for (const i of ev.interactions) if (kinds.includes(i.kind) && !seen.has(key(i))) seen.set(key(i), i);
  return [...seen.values()].sort(byTime);
}

const RECORD_ACTIVITY_KINDS: StockRecordEvidence[] = ['buy', 'sell', 'dividend', 'journal', 'scenario', 'targets', 'alert', 'price', 'goal', 'corporate_action', 'offering', 'application', 'allocation_result'];

/** Verified activities: every qualifying record, plus each distinct analysis (kind and reference) once. */
function activities(ev: Evidence): Ev[] {
  const recs = RECORD_ACTIVITY_KINDS.flatMap((k) => ev.records[k].map((r) => ({ ...r, ref: `${k}:${r.ref}` })));
  const inter = distinctFirsts(ev, ev.interactions.map((i) => i.kind), (i) => `${i.kind}:${i.ref}`).map((i) => ({ at: i.at, ref: `${i.kind}:${i.ref}`, basis: 'interaction' as const }));
  return [...recs, ...inter].sort(byTime);
}

function interactionAvailable(kind: StockInteraction, a: RewardAvailability): boolean {
  if (PROVIDER_INTERACTIONS.includes(kind)) return a.prices;
  if (NEWS_INTERACTIONS.includes(kind)) return a.news;
  return true;
}

interface Window {
  key: string;
  startsOn: IsoDate;
  endsOn: IsoDate;
  /** When the requirement was met inside the window, or null. */
  doneAt: Date | null;
  progress: number;
}

const addDays = (day: IsoDate, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const monthEnd = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

/** Weekly review windows (Saturday – Friday) that have any review, plus the current one. */
function weeklyWindows(ev: Evidence, today: IsoDate): Window[] {
  const byWeek = new Map<string, Interaction[]>();
  for (const i of ev.interactions) if (REVIEW_INTERACTIONS.includes(i.kind)) byWeek.set(weekStart(i.day), [...(byWeek.get(weekStart(i.day)) ?? []), i]);
  const current = weekStart(today);
  if (!byWeek.has(current)) byWeek.set(current, []);
  return [...byWeek.entries()]
    .map(([start, items]) => {
      const kinds = distinctFirsts({ ...ev, interactions: items }, REVIEW_INTERACTIONS, (i) => i.kind);
      return { key: start, startsOn: start, endsOn: addDays(start, 6), progress: Math.min(kinds.length, T.weeklyKinds), doneAt: kinds[T.weeklyKinds - 1]?.at ?? null };
    })
    .sort((a, b) => a.key.localeCompare(b.key));
}

/** Monthly review windows (calendar months) that have any review, plus the current one. */
function monthlyWindows(ev: Evidence, today: IsoDate): Window[] {
  const groups: StockInteraction[][] = [['performance_review', 'risk_review'], ['pl_review'], ['allocation_review', 'rebalance_review']];
  const months = new Set(ev.interactions.filter((i) => groups.flat().includes(i.kind)).map((i) => i.day.slice(0, 7)));
  months.add(today.slice(0, 7));
  return [...months].sort().map((month) => {
    const inMonth = ev.interactions.filter((i) => i.day.startsWith(month));
    const firsts = groups.map((g) => inMonth.find((i) => g.includes(i.kind))?.at ?? null);
    const done = firsts.filter(Boolean).length;
    return { key: month, startsOn: `${month}-01`, endsOn: monthEnd(month), progress: done, doneAt: done === groups.length ? latest(...firsts) : null };
  });
}

interface Computed {
  tasks: { id: string; doneAt: Ev | null; available: boolean }[];
  challenges: { id: string; progress: number; target: number; doneAt: Date | null; windows?: Window[] }[];
  achievements: { id: string; doneAt: Date | null; progress: { current: number; target: number } | null }[];
  activityCount: number;
  candidates: Candidate[];
}

function compute(ev: Evidence, today: IsoDate, availability: RewardAvailability): Computed {
  const candidates: Candidate[] = [];
  const add = (rule: string, key: string, at: Date, basis: StockDateBasis, detail: Candidate['detail'] = {}) => candidates.push({ rule, key, at, basis, detail });

  // Tasks
  const tasks = STOCK_TASKS.map((t) => {
    let doneAt: Ev | null = null;
    if (t.evidence.kind === 'record') doneAt = ev.records[t.evidence.record][0] ?? null;
    else {
      const i = firstInteraction(ev, [t.evidence.interaction]);
      doneAt = i ? { at: i.at, ref: `${i.kind}:${i.ref}`, basis: 'interaction' } : null;
    }
    if (doneAt) add(t.id, t.id, doneAt.at, doneAt.basis, { evidence: doneAt.ref });
    return { id: t.id, doneAt, available: t.evidence.kind === 'record' || interactionAvailable(t.evidence.interaction, availability) };
  });

  // Lifetime challenges
  const challenges: Computed['challenges'] = [];
  const lifetime = (id: string, items: { at: Date }[], target: number) => {
    const done = items.length >= target ? nth(items, target)!.at : null;
    challenges.push({ id, progress: Math.min(items.length, target), target, doneAt: done });
    if (done) add(id, id, done, 'record', { count: target });
  };
  const steps = (id: string, firsts: (Date | null)[]) => {
    const done = latest(...firsts);
    challenges.push({ id, progress: firsts.filter(Boolean).length, target: firsts.length, doneAt: done });
    if (done) add(id, id, done, 'record', { steps: firsts.length });
  };
  const analysisKinds = distinctFirsts(ev, ANALYSIS_INTERACTIONS, (i) => i.kind);
  lifetime('c_analysis_explorer', analysisKinds, T.analysisExplorer);
  lifetime('c_three_stocks', distinctFirsts(ev, ['price_chart'], (i) => i.ref), T.threeStocks);
  lifetime('c_journal_three', ev.records.journal, T.journalThree);
  steps('c_dividend_cycle', [ev.records.dividend[0]?.at ?? null, firstInteraction(ev, ['dividend_history'])?.at ?? null]);
  const simulations = [...ev.records.scenario, ...distinctFirsts(ev, ['reinvestment_sim'], (i) => i.day)].sort(byTime);
  lifetime('c_simulations', simulations, T.simulations);
  steps('c_allocation_plan', [firstInteraction(ev, ['allocation_review'])?.at ?? null, ev.records.targets[0]?.at ?? null]);
  const availableTools = ANALYSIS_INTERACTIONS.filter((k) => interactionAvailable(k, availability));
  lifetime('c_all_tools', analysisKinds.filter((i) => availableTools.includes(i.kind)), availableTools.length);
  const acts = activities(ev);
  lifetime('c_record_keeping', acts.filter((a) => a.basis !== 'interaction'), T.recordKeeping);

  // Recurring challenges: every window with evidence (weeks Saturday – Friday, calendar months, app timezone)
  const weeks = weeklyWindows(ev, today);
  const months = monthlyWindows(ev, today);
  for (const [id, windows, target] of [
    ['c_weekly_review', weeks, T.weeklyKinds],
    ['c_monthly_review', months, 3],
  ] as const) {
    const current = windows[windows.length - 1]!;
    challenges.push({ id, progress: current.progress, target, doneAt: current.doneAt, windows });
    for (const w of windows) if (w.doneAt) add(id, `${id}:${w.key}`, w.doneAt, 'interaction', { period: w.key });
  }

  // Achievements
  const achievements: Computed['achievements'] = [];
  const once = (id: string, at: Date | null | undefined, basis: StockDateBasis, progress: Computed['achievements'][number]['progress'] = null) => {
    achievements.push({ id, doneAt: at ?? null, progress });
    if (at) add(id, id, at, basis);
  };
  once('a_first_trade', [...ev.records.buy, ...ev.records.sell].sort(byTime)[0]?.at, 'record');
  once('a_first_journal', ev.records.journal[0]?.at, 'record');
  once('a_first_dividend', ev.records.dividend[0]?.at, 'record');
  once('a_first_analysis', firstInteraction(ev, ANALYSIS_INTERACTIONS)?.at, 'interaction');
  once('a_first_benchmark', firstInteraction(ev, ['benchmark_compare'])?.at, 'interaction');
  once('a_first_risk', firstInteraction(ev, ['risk_review'])?.at, 'interaction');
  const firstSim = simulations[0];
  once('a_first_simulation', firstSim?.at, firstSim && 'basis' in firstSim ? (firstSim as Ev).basis : 'interaction');
  once('a_first_rebalance', ev.records.targets[0]?.at, 'record');
  for (const [id, target] of Object.entries(T.activities)) {
    const hit = nth(acts, target);
    once(id, hit?.at, hit?.basis ?? 'record', { current: Math.min(acts.length, target), target });
  }
  // Four consecutive completed weeks; three completed months.
  const doneWeeks = weeks.filter((w) => w.doneAt);
  let run = 0;
  let streakAt: Date | null = null;
  for (let i = 0; i < doneWeeks.length && !streakAt; i++) {
    run = i > 0 && addDays(doneWeeks[i - 1]!.key, 7) === doneWeeks[i]!.key ? run + 1 : 1;
    if (run >= T.reviewStreakWeeks) streakAt = doneWeeks[i]!.doneAt;
  }
  let best = 0;
  run = 0;
  for (let i = 0; i < doneWeeks.length; i++) best = Math.max(best, (run = i > 0 && addDays(doneWeeks[i - 1]!.key, 7) === doneWeeks[i]!.key ? run + 1 : 1));
  once('a_review_streak_4', streakAt, 'period', { current: Math.min(best, T.reviewStreakWeeks), target: T.reviewStreakWeeks });
  const doneMonths = months.filter((m) => m.doneAt);
  once('a_monthly_regular', doneMonths[T.monthlyRegular - 1]?.doneAt, 'period', { current: Math.min(doneMonths.length, T.monthlyRegular), target: T.monthlyRegular });
  const learning = tasks.filter((t) => STOCK_TASKS.find((d) => d.id === t.id)!.group === 'analysis' && t.available);
  const learnedAt = learning.every((t) => t.doneAt) ? latest(...learning.map((t) => t.doneAt!.at)) : null;
  once('a_learning_path', learnedAt, 'record', { current: learning.filter((t) => t.doneAt).length, target: learning.length });
  // The same application completed (reconciled) and reviewed: the later of the two steps.
  const cycles = ev.records.subscription_reconciled
    .map((r) => latest(r.at, ev.records.subscription_review.find((v) => v.ref === r.ref)?.at))
    .filter((d): d is Date => d !== null)
    .sort((a, b) => a.getTime() - b.getTime());
  once('a_subscription_cycle', cycles[0], 'record');

  return { tasks, challenges, achievements, activityCount: acts.length, candidates };
}

// ---------------------------------------------------------------- ledger

interface LedgerRow {
  id: number;
  rule: string;
  award_key: string;
  points: number;
  occurred_at: Date;
  awarded_at: Date;
  date_basis: StockDateBasis;
}

const TITLES = new Map<string, { title: string; kind: StockPointsEntry['kind'] }>([
  ...STOCK_TASKS.map((t) => [t.id, { title: t.title, kind: 'task' as const }] as const),
  ...STOCK_CHALLENGES.map((c) => [c.id, { title: c.title, kind: 'challenge' as const }] as const),
  ...STOCK_ACHIEVEMENTS.map((a) => [a.id, { title: a.title, kind: 'achievement' as const }] as const),
]);

function toEntry(r: LedgerRow, launchedAt: Date): StockPointsEntry {
  const meta = TITLES.get(r.rule) ?? { title: r.rule, kind: 'task' as const };
  const occurred = new Date(r.occurred_at);
  return {
    id: Number(r.id),
    rule: r.rule,
    kind: meta.kind,
    title: meta.title,
    period: r.award_key.includes(':') ? r.award_key.slice(r.award_key.indexOf(':') + 1) : null,
    points: r.points,
    occurredAt: occurred.toISOString(),
    awardedAt: new Date(r.awarded_at).toISOString(),
    historical: occurred < launchedAt,
    dateBasis: r.date_basis,
  };
}
const toAward = (e: StockPointsEntry | undefined): StockRewardAward | null =>
  e ? { points: e.points, occurredAt: e.occurredAt, awardedAt: e.awardedAt, historical: e.historical, dateBasis: e.dateBasis } : null;

/** The calendar day of a timestamp in the app's timezone. */
const localDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: appTimeZone(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));

const LEDGER = 'SELECT id, rule, award_key, points, occurred_at, awarded_at, date_basis FROM stock_points_awards';
/** The one points balance (the global profile; 0 before the first award). */
const globalTotal = async (q: Queryable) => (await q.query<{ total: number }>('SELECT coalesce(max(total_xp), 0)::int AS total FROM gamification_profiles')).rows[0]!.total;
/** Stock rules as configured in the global points rules. */
const RULES = `SELECT substring(action FROM 7) AS rule, xp AS points, enabled FROM xp_rules WHERE action LIKE 'stock\\_%'`;

async function launchedAt(q: Queryable): Promise<Date> {
  const { rows } = await q.query<{ launched_at: Date }>('SELECT launched_at FROM stock_rewards_settings');
  return new Date(rows[0]!.launched_at);
}

export interface EvaluationResult {
  /** Awards written by this run (or that would be, in a dry run). */
  awarded: { rule: string; key: string; points: number; occurredAt: string; historical: boolean }[];
}

/** Award whatever is complete and not yet in the ledger. Idempotent; safe to run concurrently (unique award key + per-user lock). */
async function awardMissing(q: Queryable, c: Computed, launched: Date, dryRun: boolean): Promise<EvaluationResult> {
  const { rows } = await q.query<{ award_key: string }>('SELECT award_key FROM stock_points_awards');
  const have = new Set(rows.map((r) => r.award_key));
  const { rows: rules } = await q.query<{ rule: string; points: number; enabled: boolean }>(RULES);
  const points = new Map(rules.filter((r) => r.enabled).map((r) => [r.rule, r.points]));
  const awarded: EvaluationResult['awarded'] = [];
  for (const cand of c.candidates) {
    if (have.has(cand.key) || !points.has(cand.rule)) continue;
    let got = points.get(cand.rule)!;
    if (!dryRun) {
      const { rows: r } = await q.query<{ points: number }>('SELECT award_stock_points($1, $2, $3, $4, $5::jsonb) AS points', [cand.rule, cand.key, cand.at.toISOString(), cand.basis, JSON.stringify(cand.detail)]);
      got = r[0]!.points;
    }
    if (got > 0) awarded.push({ rule: cand.rule, key: cand.key, points: got, occurredAt: cand.at.toISOString(), historical: cand.at < launched });
    have.add(cand.key);
  }
  return { awarded };
}

/** Evaluate and award for the signed-in user (tenant scope). */
export async function evaluate(q: Queryable, today: IsoDate, availability: RewardAvailability, { dryRun = false } = {}): Promise<{ computed: Computed; result: EvaluationResult; launched: Date }> {
  const launched = await launchedAt(q);
  const computed = compute(await loadEvidence(q), today, availability);
  return { computed, result: await awardMissing(q, computed, launched, dryRun), launched };
}

// ---------------------------------------------------------------- views

const HOW: Record<string, string> = {
  a_first_trade: 'أول عملية شراء أو بيع غير محذوفة',
  a_first_journal: 'أول ملاحظة قرار فيها 20 حرفاً على الأقل',
  a_first_dividend: 'أول توزيعات مستلمة مسجلة',
  a_first_analysis: 'أول أداة تحليل فُتحت ببيانات فعلية',
  a_first_benchmark: 'أول مقارنة بالمؤشر (مزود مرخص)',
  a_first_risk: 'أول مراجعة لتحليل المخاطر',
  a_first_simulation: 'أول سيناريو محفوظ أو محاكاة إعادة استثمار',
  a_first_rebalance: 'أول أوزان مستهدفة محفوظة',
  a_activities_5: 'كل سجل استثماري موثق، وكل أداة تحليل لكل محفظة / سهم مرة واحدة',
  a_activities_10: 'كل سجل استثماري موثق، وكل أداة تحليل لكل محفظة / سهم مرة واحدة',
  a_activities_20: 'كل سجل استثماري موثق، وكل أداة تحليل لكل محفظة / سهم مرة واحدة',
  a_review_streak_4: 'أربعة أسابيع متتالية اكتملت فيها مراجعة الأسبوع',
  a_monthly_regular: 'ثلاثة أشهر اكتملت فيها مراجعة الشهر',
  a_learning_path: 'كل مهام «التحليل والمعرفة» المتاحة',
  a_subscription_cycle: 'طلب اكتتاب مكتمل (مدفوعاته متطابقة) ومراجعة مكتوبة لنتيجته',
};

/** GET /api/investments/rewards: evaluate (awards anything due, history included) and describe everything. */
export async function rewardsView(q: Queryable, today: IsoDate, availability: RewardAvailability): Promise<StockRewardsView> {
  const { computed: c, result, launched } = await evaluate(q, today, availability);
  const { rows: ledgerRows } = await q.query<LedgerRow>(`${LEDGER} ORDER BY id DESC`);
  const entries = ledgerRows.map((r) => toEntry(r, launched));
  const byKey = new Map(ledgerRows.map((r, i) => [r.award_key, entries[i]!]));
  const { rows: rules } = await q.query<{ rule: string; points: number; enabled: boolean }>(RULES);
  const pointsOf = (rule: string) => rules.find((r) => r.rule === rule && r.enabled)?.points ?? 0;

  const tasks: StockTaskView[] = STOCK_TASKS.map((t) => {
    const s = c.tasks.find((x) => x.id === t.id)!;
    const award = toAward(byKey.get(t.id));
    return { ...t, points: pointsOf(t.id), award, status: award || s.doneAt ? 'completed' : s.available ? 'not_started' : 'unavailable' };
  });

  const challenges: StockChallengeView[] = STOCK_CHALLENGES.map((d) => {
    const s = c.challenges.find((x) => x.id === d.id)!;
    if (!s.windows) {
      const award = toAward(byKey.get(d.id));
      return { ...d, points: pointsOf(d.id), progress: s.progress, target: s.target, startsOn: null, endsOn: null, award, past: [], status: award || s.doneAt ? 'completed' : s.progress > 0 ? 'in_progress' : 'not_started' };
    }
    const current = s.windows[s.windows.length - 1]!;
    const award = toAward(byKey.get(`${d.id}:${current.key}`));
    const past = s.windows
      .slice(0, -1)
      .slice(-6)
      .reverse()
      .map((w) => ({ startsOn: w.startsOn, endsOn: w.endsOn, status: w.doneAt ? ('completed' as const) : ('expired' as const), points: byKey.get(`${d.id}:${w.key}`)?.points ?? 0 }));
    return {
      ...d,
      points: pointsOf(d.id),
      progress: s.progress,
      target: s.target,
      startsOn: current.startsOn,
      endsOn: current.endsOn,
      award,
      past,
      status: award || current.doneAt ? 'completed' : current.progress > 0 ? 'in_progress' : 'not_started',
    };
  });

  const achievements: StockAchievementView[] = STOCK_ACHIEVEMENTS.map((d) => {
    const s = c.achievements.find((x) => x.id === d.id)!;
    const award = toAward(byKey.get(d.id));
    return { ...d, points: pointsOf(d.id), earned: Boolean(award || s.doneAt), award, progress: s.progress, how: HOW[d.id] ?? d.description };
  });

  const month = today.slice(0, 7);
  const nextAch = achievements.filter((a) => !a.earned && a.progress).sort((a, b) => a.progress!.target - a.progress!.current - (b.progress!.target - b.progress!.current))[0];
  const newKeys = new Set(result.awarded.map((a) => a.key));
  return {
    asOf: today,
    timezone: appTimeZone(),
    launchedAt: launched.toISOString(),
    summary: {
      totalPoints: entries.reduce((s, e) => s + e.points, 0),
      globalPoints: await globalTotal(q),
      pointsThisMonth: entries.filter((e) => localDay(e.occurredAt).slice(0, 7) === month).reduce((s, e) => s + e.points, 0),
      tasksCompleted: tasks.filter((t) => t.status === 'completed').length,
      tasksAvailable: tasks.filter((t) => t.status !== 'unavailable').length,
      activeChallenges: challenges.filter((x) => x.status === 'in_progress' || (x.status === 'not_started' && x.cadence !== 'lifetime')).length,
      challengesCompleted: entries.filter((e) => e.kind === 'challenge').length,
      achievementsEarned: achievements.filter((a) => a.earned).length,
      achievementsTotal: achievements.length,
      verifiedActivities: c.activityCount,
      next: nextAch ? { id: nextAch.id, title: nextAch.title, current: nextAch.progress!.current, target: nextAch.progress!.target } : null,
    },
    tasks,
    challenges,
    achievements,
    recent: entries.slice(0, 8),
    newlyAwarded: ledgerRows.filter((r) => newKeys.has(r.award_key)).map((r) => byKey.get(r.award_key)!),
  };
}

/** The points ledger, newest first (cursor = last id seen). */
export async function pointsHistory(q: Queryable, { before, limit }: { before?: number; limit: number }): Promise<StockPointsHistory> {
  const launched = await launchedAt(q);
  const { rows } = await q.query<LedgerRow>(`${LEDGER} WHERE ($1::bigint IS NULL OR id < $1) ORDER BY id DESC LIMIT $2`, [before ?? null, limit + 1]);
  const items = rows.slice(0, limit).map((r) => toEntry(r, launched));
  return { items, nextBefore: rows.length > limit ? items[items.length - 1]!.id : null };
}

/** A compact summary for the dashboard (evaluates too, so history is recognised there as well). */
export async function rewardsSummary(q: Queryable, today: IsoDate, availability: RewardAvailability) {
  const v = await rewardsView(q, today, availability);
  return { summary: v.summary, recentAchievements: v.achievements.filter((a) => a.award).sort((a, b) => b.award!.occurredAt.localeCompare(a.award!.occurredAt)).slice(0, 3).map((a) => ({ id: a.id, title: a.title, icon: a.icon, occurredAt: a.award!.occurredAt })), newlyAwarded: v.newlyAwarded };
}

// ---------------------------------------------------------------- backfill (all accounts)

export interface BackfillSummary {
  dryRun: boolean;
  accounts: number;
  accountsAwarded: number;
  failed: number;
  awards: { task: number; challenge: number; achievement: number };
  historicalAwards: number;
  points: number;
}

/**
 * Evaluate every account with investment data, each in its own transaction
 * under that account's Row Level Security scope. Idempotent: a second run
 * (or one after an interruption) awards only what is still missing.
 * dryRun: compute what would be awarded and roll each account back.
 */
export async function backfillAll(db: Database, today: IsoDate, availability: RewardAvailability, { dryRun = false, onError }: { dryRun?: boolean; onError?: (userId: number, err: unknown) => void } = {}): Promise<BackfillSummary> {
  const { rows } = await db.query<{ user_id: number }>(
    `SELECT user_id FROM investment_portfolios UNION SELECT user_id FROM investment_goals UNION SELECT user_id FROM stock_interactions ORDER BY 1`,
  );
  const out: BackfillSummary = { dryRun, accounts: rows.length, accountsAwarded: 0, failed: 0, awards: { task: 0, challenge: 0, achievement: 0 }, historicalAwards: 0, points: 0 };
  for (const { user_id } of rows) {
    try {
      // A dry run only reads: it computes what is missing and writes nothing.
      const r = await runAsTenant(db, user_id, async (t) => (await evaluate(t, today, availability, { dryRun })).result);
      if (r.awarded.length) out.accountsAwarded++;
      for (const a of r.awarded) {
        out.awards[a.rule.startsWith('t_') ? 'task' : a.rule.startsWith('c_') ? 'challenge' : 'achievement']++;
        out.points += a.points;
        if (a.historical) out.historicalAwards++;
      }
    } catch (err) {
      out.failed++;
      onError?.(user_id, err);
    }
  }
  return out;
}
