/**
 * The VPS replacement for Vercel Cron: once a day at DAILY_JOBS_AT_UTC (default 05:00, the same
 * time as the Vercel schedule) it calls GET /api/internal/daily-jobs with the CRON_SECRET bearer,
 * and each evening at EVENING_JOBS_AT_UTC (default 17:00: 19:00 or 20:00 in Cairo) GET
 * /api/internal/evening-jobs (streaks that end tonight). The exchange rates, GET /api/internal/fx-rates,
 * at FX_RATES_AT_CAIRO (default 09:00 and 21:00, Cairo's own time, summer time included) and once at start. The gold
 * and silver prices, GET /api/internal/metal-prices, every 6 hours at METAL_PRICES_AT_CAIRO (default 03:00, 09:00,
 * 15:00 and 21:00 Cairo time) and once at start. The EGX prices, GET /api/internal/stock-prices, at STOCK_PRICES_AT_CAIRO
 * (default every 15 minutes from 10:15 to 14:45 during the session, then 15:00 and 17:00 for the close) on
 * STOCK_PRICES_DAYS (default 0-4: Sunday to Thursday, the trading week) and once at start.
 * Every endpoint is idempotent, so a failed run is retried a few times. Runs in the app image.
 */
const target = process.env.DAILY_JOBS_URL ?? 'http://app:4000/api/internal/daily-jobs';
const eveningTarget = target.replace(/daily-jobs$/, 'evening-jobs');
const fxTarget = target.replace(/daily-jobs$/, 'fx-rates');
const metalTarget = target.replace(/daily-jobs$/, 'metal-prices');
const stockTarget = target.replace(/daily-jobs$/, 'stock-prices');
const secret = process.env.CRON_SECRET?.trim();
const at = (value) => value.split(':').map(Number);
const hhmm = ([hh, mm]) => `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
/** Every 15 minutes of the session (the prices are 15 minutes late: 10:15 shows the open), then the close twice. */
const sessionTimes = () => {
  const out = [];
  for (let m = 10 * 60 + 15; m <= 14 * 60 + 45; m += 15) out.push(hhmm([Math.floor(m / 60), m % 60]));
  return [...out, '15:00', '17:00'].join(',');
};
const stockDays = (process.env.STOCK_PRICES_DAYS ?? '0,1,2,3,4').split(',').map(Number);
const jobs = [
  { name: 'daily jobs', url: target, time: at(process.env.DAILY_JOBS_AT_UTC ?? '05:00') },
  { name: 'evening jobs', url: eveningTarget, time: at(process.env.EVENING_JOBS_AT_UTC ?? '17:00') },
  ...(process.env.FX_RATES_AT_CAIRO ?? '09:00,21:00').split(',').map((t) => ({ name: `exchange rates ${t.trim()}`, url: fxTarget, time: at(t.trim()), zone: 'Africa/Cairo' })),
  ...(process.env.METAL_PRICES_AT_CAIRO ?? '03:00,09:00,15:00,21:00').split(',').map((t) => ({ name: `metal prices ${t.trim()}`, url: metalTarget, time: at(t.trim()), zone: 'Africa/Cairo' })),
  ...(process.env.STOCK_PRICES_AT_CAIRO ?? sessionTimes())
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => ({ name: `stock prices ${t}`, url: stockTarget, time: at(t), zone: 'Africa/Cairo', days: stockDays })),
];

if (!secret) {
  console.error('CRON_SECRET is not set; the daily jobs cannot run.');
  process.exit(1);
}

const log = (msg) => process.stdout.write(`${new Date().toISOString()} ${msg}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A zone's offset from UTC at an instant, in ms (Cairo: +2 h, +3 h in summer). */
function offsetMs(zone, instant) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(instant)
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** A zone's day of the week at an instant (0 = Sunday). */
function weekday(zone, instant) {
  const name = new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'short' }).format(instant);
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(name);
}

/** The next time a job is due (today's, or a later day's when it has passed or isn't one of its days): UTC, or a zone's wall clock. */
function nextAt([hh, mm], zone, weekdays) {
  const now = new Date();
  for (let days = 0; days <= 8; days++) {
    const day = new Date(now.getTime() + days * 86_400_000);
    let next;
    if (zone) {
      const local = new Date(day.getTime() + offsetMs(zone, day));
      const wall = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), hh, mm);
      next = new Date(wall - offsetMs(zone, new Date(wall)));
    } else {
      next = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hh, mm));
    }
    if (next > now && (!weekdays || weekdays.includes(weekday(zone ?? 'UTC', next)))) return next;
  }
  return new Date(now.getTime() + 86_400_000);
}

async function run(job) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(job.url, { headers: { authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(10 * 60_000) });
      const body = await res.text();
      if (res.ok) return log(`${job.name} ok: ${body.slice(0, 300)}`);
      log(`${job.name} failed (attempt ${attempt}): HTTP ${res.status}`);
    } catch (err) {
      log(`${job.name} failed (attempt ${attempt}): ${err instanceof Error ? err.name : 'error'}`);
    }
    await sleep(attempt * 60_000);
  }
}

// The process is the container's PID 1, which Linux shields from signals it has no handler for: without these,
// `docker stop` (every deployment) waits 10 s and kills it, an exit 137 the monitor counts as a failure. The endpoint
// is idempotent, so stopping during a run only means the next start's run does it again.
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    log(`daily jobs stopping (${sig})`);
    process.exit(0);
  });
}

log(jobs.map((j) => `${j.name} at ${hhmm(j.time)} ${j.zone ?? 'UTC'}`).join(', '));
// The rates and the metal prices once at start: a deployment never waits hours for them (both are idempotent).
await run({ name: 'exchange rates (start)', url: fxTarget });
await run({ name: 'metal prices (start)', url: metalTarget });
// At start the stock prices also read the six months of history of every stock still without it (once per stock).
await run({ name: 'stock prices (start)', url: `${stockTarget}?history=all` });
for (;;) {
  // Every job due soonest, in list order: the rates and the metal prices share 9:00 and 21:00, and a job planned
  // only after another one ran would find its time passed and wait a day.
  const plan = jobs.map((job) => ({ job, at: nextAt(job.time, job.zone, job.days).getTime() }));
  const first = Math.min(...plan.map((p) => p.at));
  await sleep(Math.max(0, first - Date.now()));
  for (const p of plan) if (p.at === first) await run(p.job);
}
