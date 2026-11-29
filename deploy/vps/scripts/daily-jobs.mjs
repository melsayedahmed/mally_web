/**
 * The VPS replacement for Vercel Cron: once a day at DAILY_JOBS_AT_UTC (default 05:00, the same
 * time as the Vercel schedule) it calls GET /api/internal/daily-jobs with the CRON_SECRET bearer.
 * The endpoint is idempotent, so a failed run is retried a few times. Runs in the app image.
 */
const target = process.env.DAILY_JOBS_URL ?? 'http://app:4000/api/internal/daily-jobs';
const secret = process.env.CRON_SECRET?.trim();
const [hh, mm] = (process.env.DAILY_JOBS_AT_UTC ?? '05:00').split(':').map(Number);

if (!secret) {
  console.error('CRON_SECRET is not set; the daily jobs cannot run.');
  process.exit(1);
}

const log = (msg) => process.stdout.write(`${new Date().toISOString()} ${msg}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function msUntilNext() {
  const now = new Date();
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hh, mm));
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
  return next - now;
}

async function run() {
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(target, { headers: { authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(10 * 60_000) });
      const body = await res.text();
      if (res.ok) return log(`daily jobs ok: ${body.slice(0, 300)}`);
      log(`daily jobs failed (attempt ${attempt}): HTTP ${res.status}`);
    } catch (err) {
      log(`daily jobs failed (attempt ${attempt}): ${err instanceof Error ? err.name : 'error'}`);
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

log(`daily jobs at ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')} UTC`);
for (;;) {
  await sleep(msUntilNext());
  await run();
}
