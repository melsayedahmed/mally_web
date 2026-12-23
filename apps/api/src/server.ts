/** Long-running local server (development, or self-hosting on one machine). Vercel uses src/vercel.ts. */
import { createApplication } from './bootstrap';
import { UserCache } from './lib/user-cache';
import { loadConfig } from './config';
import { enabledSources } from './market-data/news-sources';
import { startNewsSchedule } from './market-data/news-schedule';
import { RequestMetrics } from './lib/request-metrics';
import { startMonitoringSampler } from './services/monitoring.service';
import { startReleaseWatch } from './services/releases.service';
import { startUncleMoney } from './services/uncle-money.service';

const config = loadConfig();
// TRUST_PROXY=true only behind a reverse proxy that overwrites X-Forwarded-For (deploy/vps: Caddy),
// so req.ip (rate limits, security log) is the visitor and not the proxy.
const trustProxy = ['1', 'true'].includes(process.env.TRUST_PROXY?.trim().toLowerCase() ?? '');
// The API's own request metrics for the admin status page (in memory; sampled below).
const requestMetrics = new RequestMetrics();
// One process serves every request here, so it can keep a few expensive answers per account (lib/user-cache.ts).
const { app, db, migrations } = await createApplication(config, { trustProxy, requestMetrics, userCache: new UserCache() });
// With them, each window's event-loop delay and (PostgreSQL) the connection pool's busiest moments.
requestMetrics.measureEventLoop();
requestMetrics.measurePool(db.poolStats);

app.log.info(
  { database: config.databaseUrl ? 'postgres (DATABASE_URL)' : config.dataDir, timezone: config.timezone, applied: migrations.applied, email: config.mail.smtp ? `smtp (${config.mail.smtp.host}:${config.mail.smtp.port})` : config.mail.resendApiKey ? 'resend' : config.production ? 'disabled' : 'console' },
  'Database ready',
);

// Connected news sources every 20 minutes (NEWS_SOURCES=off disables them; NEWS_SCHEDULE=off keeps them readable
// but never fetched by this process). Writes only market_news and market_data_runs.
const sources = process.env.NEWS_SCHEDULE?.trim().toLowerCase() === 'off' ? [] : enabledSources(config.newsSources);
const news = startNewsSchedule(db, sources, {
  onRun: (o) => app.log.info({ news: o.skipped ?? o.sources.map((s) => `${s.source}:${s.status}:+${s.counts.new ?? 0}`) }, 'News sources refreshed'),
  onError: (err) => app.log.error({ err: err instanceof Error ? err.name : 'error' }, 'News sources refresh failed'),
});
if (sources.length) app.log.info({ sources: sources.map((s) => s.id) }, 'News schedule started (every 20 minutes)');

// Monitoring history for the admin status page: database counters and request metrics every few minutes, kept 30 days.
const sampler = startMonitoringSampler(db, { requestMetrics, onError: () => app.log.warn('Monitoring sample not recorded') });

// Latest updates on the VPS: once a deployment of this commit is recorded as successful, publish its release notes
// (the commit messages come from the host's monitoring folder; see services/releases.service.ts). Production only.
const releases = startReleaseWatch(db, { monitorDir: config.monitorDir, production: config.production, log: (msg) => app.log.info(msg) });

// «عم فلوس»: a comment on each expense a few minutes after it is recorded (accounts that turned it on).
const uncleMoney = startUncleMoney(
  { db, fcm: config.fcm, vapid: config.vapid, timezone: config.timezone },
  { onError: () => app.log.warn('Uncle money comments not sent') },
);

const shutdown = async () => {
  news.stop();
  uncleMoney.stop();
  sampler.stop();
  requestMetrics.stop();
  releases.stop();
  await app.close();
  await db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await app.listen({ port: config.port, host: config.host });
