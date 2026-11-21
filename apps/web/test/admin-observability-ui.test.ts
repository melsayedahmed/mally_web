/**
 * The status page's phase 2/3 sections: the history charts follow the reading direction (Arabic: oldest on the
 * right; English: on the left) and leave gaps where nothing was read; the live request figures, the containers,
 * the slowest endpoints and the latest server errors in Arabic and English; empty and unavailable states say so
 * (never zero, never healthy); the error table shows route, status and code only.
 */
import { type AdminSystemStatus, type MonitoringCheck, type MonitoringHistory, registerTranslations, setMoneyDisplayResolver } from '@pfm/shared';
import { en } from '@pfm/shared/i18n/en';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { MetricLine } from '../src/features/admin/charts';
import { CheckRow, valueText } from '../src/features/admin/monitoring';
import { ErrorHistory, JobsDetails, LiveRequests, PerformanceHistory, ServerDetails, ServerHistory } from '../src/features/admin/observability';

const lang = (l: 'ar' | 'en') => {
  if (l === 'en') registerTranslations('en', en);
  setMoneyDisplayResolver(() => ({ currency: 'EGP', lang: l }));
};
afterEach(() => lang('ar'));
const render = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el).replace(/<!-- -->/g, '');
const now = new Date().toISOString();
const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();

const details = (over: Partial<AdminSystemStatus['details']> = {}): AdminSystemStatus['details'] => ({
  containers: [
    { name: 'mally-app-1', status: 'running', health: 'healthy', restarts: 0, image: 'mally-app:latest', startedAt: ago(3600), cpuPct: 1.2, memUsedBytes: 200 * 1024 ** 2, memLimitBytes: 1536 * 1024 ** 2, failingStreak: 0, oomKilled: false, exitCode: 0 },
    { name: 'mally-cron-1', status: 'exited', health: null, restarts: 3, image: 'mally-app:latest', startedAt: null, cpuPct: null, memUsedBytes: null, memLimitBytes: null, failingStreak: null, oomKilled: false, exitCode: 1 },
  ],
  network: [{ name: 'eth0', rxBytes: 1, txBytes: 1, rxBps: 2048, txBps: 3 * 1024 ** 2, errors: 0, drops: 0, newProblems: 0 }],
  diskIo: [{ name: 'sda', readBps: 0, writeBps: 512, utilPct: 1.5 }],
  os: { name: 'Ubuntu 24.04.3 LTS', kernel: '6.8.0-90-generic', arch: 'x86_64' },
  docker: null,
  timers: [{ unit: 'mally-monitor', active: true, lastRunAt: ago(120), result: 'success' }, { unit: 'mally-backup-encrypt', active: false, lastRunAt: null, result: null }],
  providers: [{ provider: 'egx', kind: 'quotes', status: 'failed', at: ago(600) }],
  http: {
    checkedAt: now,
    windowMinutes: 60,
    requests: 1234,
    perMinute: 20.6,
    byClass: { '2xx': 1200, '3xx': 0, '4xx': 30, '5xx': 4 },
    codes: { '200': 1200, '401': 30, '500': 4 },
    avgMs: 41.5,
    p50Ms: 18,
    p95Ms: 230,
    p99Ms: 900,
    maxMs: 2100,
    rate4xxPct: 2.4,
    rate5xxPct: 0.3,
    aborted: 1,
    timeouts: 0,
    exceptions: 4,
    recentErrors: [],
  },
  ...over,
});
const status = (over: Partial<AdminSystemStatus['details']> = {}) => ({ details: details(over) }) as unknown as AdminSystemStatus;

const history = (over: Partial<MonitoringHistory> = {}): MonitoringHistory => ({
  range: '24h',
  from: ago(86_400),
  to: now,
  bucketMinutes: 15,
  hostAvailable: true,
  host: [
    { t: ago(1800), cpuPct: 5, memoryPct: 20, diskPct: 4, load1: 0.5, netRxBps: 1000, netTxBps: 2000, diskReadBps: 0, diskWriteBps: 100, diskUtilPct: 1 },
    { t: ago(900), cpuPct: null, memoryPct: null, diskPct: null, load1: null, netRxBps: null, netTxBps: null, diskReadBps: null, diskWriteBps: null, diskUtilPct: null },
    { t: ago(0), cpuPct: 7, memoryPct: 21, diskPct: 4, load1: 0.6, netRxBps: 1100, netTxBps: 2100, diskReadBps: 0, diskWriteBps: 120, diskUtilPct: 1 },
  ],
  database: [],
  application: [{ t: ago(900), requests: 300, perMinute: 20, errors4xx: 5, errors5xx: 1, timeouts: 0, exceptions: 1, p50Ms: 15, p95Ms: 200, p99Ms: 800, avgMs: 40 }],
  endpoints: [{ method: 'GET', route: '/api/wallets/:id', requests: 120, errors4xx: 0, errors5xx: 1, avgMs: 30, p95Ms: 210, maxMs: 900 }],
  endpointsDays: 1,
  recentErrors: [{ at: ago(300), method: 'POST', route: '/api/expenses', status: 500, code: 'TypeError' }],
  ...over,
});

describe('history chart direction', () => {
  const firstX = (html: string) => Number(/<polyline points="([\d.]+),/.exec(html)![1]);
  const lastX = (html: string) => Number(/points="[^"]*?([\d.]+),[\d.]+"/.exec(html)![1]);
  const chart = (rtl: boolean) =>
    render(createElement(MetricLine, { times: [ago(600), ago(300), ago(0)], series: [{ key: 'a', label: 'a', color: 'red', values: [1, 2, 3] }], format: String, timeLabel: () => 'x', ariaLabel: 'c', rtl }));

  it('Arabic: the oldest point on the right; English: on the left', () => {
    expect(firstX(chart(true))).toBeGreaterThan(lastX(chart(true)));
    expect(firstX(chart(false))).toBeLessThan(lastX(chart(false)));
  });

  it('a missing reading breaks the line (two runs), it is never drawn as zero', () => {
    const html = render(createElement(MetricLine, { times: [ago(900), ago(600), ago(300), ago(0)], series: [{ key: 'a', label: 'a', color: 'red', values: [1, 2, null, 3] }], format: String, timeLabel: () => 'x', ariaLabel: 'c' }));
    expect(html.match(/<polyline/g)).toHaveLength(1);
    expect(html.match(/<circle[^>]*r="2.5"/g)).toHaveLength(1); // the lone point after the gap
  });
});

describe('infrastructure details', () => {
  it('Arabic: containers with state, CPU, memory against the limit and restarts; interfaces and disks with rates', () => {
    lang('ar');
    const html = render(createElement(ServerDetails, { s: status() }));
    expect(html).toContain('mally-app-1');
    expect(html).toContain('تعمل · سليمة');
    expect(html).toContain('متوقفة (exited)');
    expect(html).toContain('200 ميجابايت من 1.5 جيجابايت');
    expect(html).toContain('3 ميجابايت/ث');
    expect(html).toContain('Ubuntu 24.04.3 LTS');
  });

  it('English, and unread containers say so', () => {
    lang('en');
    const html = render(createElement(ServerDetails, { s: status({ containers: null, network: null }) }));
    expect(html).toContain('Docker containers');
    expect(html).toContain('Unavailable — the server monitor didn');
    expect(html).toContain('Network interfaces');
  });

  it('no host history: says so instead of empty charts', () => {
    lang('en');
    expect(render(createElement(ServerHistory, { h: history({ hostAvailable: false, host: [] }) }))).toContain('Server history unavailable');
    const charts = render(createElement(ServerHistory, { h: history() }));
    expect(charts).toContain('CPU, memory and disk (%)');
    expect(charts).toContain('<svg');
  });
});

describe('application performance and errors', () => {
  it('the last hour: requests, percentiles and the status codes, in English', () => {
    lang('en');
    const html = render(createElement(LiveRequests, { s: status() }));
    for (const text of ['Requests now', 'Last 60 min', '1,234', '20.6 req/min', 'Median p50', '230', '900']) expect(html).toContain(text);
    expect(html).toContain('500');
    expect(render(createElement(LiveRequests, { s: status({ http: null }) }))).toContain('measured in this environment');
  });

  it('slowest endpoints as templates; latest server errors with route, status and code only', () => {
    lang('ar');
    const perf = render(createElement(PerformanceHistory, { h: history() }));
    expect(perf).toContain('/api/wallets/:id');
    expect(perf).toContain('أبطأ المسارات');
    const errors = render(createElement(ErrorHistory, { h: history() }));
    expect(errors).toContain('/api/expenses');
    expect(errors).toContain('TypeError');
    expect(errors).toContain('بدون رسائل أو بيانات أو مستخدمين');
    expect(render(createElement(ErrorHistory, { h: history({ recentErrors: [], application: [] }) }))).toContain('لا توجد أخطاء خادم في هذه المدة');
  });
});

describe('jobs and the new checks', () => {
  it('a stopped timer and a failed provider are shown as such', () => {
    lang('en');
    const html = render(createElement(JobsDetails, { s: status() }));
    expect(html).toContain('mally-backup-encrypt');
    expect(html).toContain('Timer stopped');
    expect(html).toContain('run yet');
    expect(html).toContain('egx · quotes');
    expect(html).toContain('Failed');
  });

  it('new units and checks are worded in both languages; unknown is never healthy', () => {
    const perMin: MonitoringCheck = { key: 'perf.requests', state: 'healthy', value: 12.5, unit: 'perMin', threshold: null, reason: null, source: 'requests', checkedAt: now, freshness: 'fresh' };
    const net: MonitoringCheck = { key: 'server.network', state: 'unknown', value: null, unit: 'bps', threshold: null, reason: 'first_reading', source: 'host', checkedAt: now, freshness: 'fresh' };
    lang('ar');
    expect(valueText(perMin)).toBe('12.5 طلب/دقيقة');
    expect(valueText({ value: 5 * 1024 ** 2, unit: 'bps' })).toBe('5 ميجابايت/ث');
    lang('en');
    expect(valueText(perMin)).toBe('12.5 req/min');
    const html = render(createElement(CheckRow, { c: net }));
    expect(html).toContain('Network traffic (in + out)');
    expect(html).toContain('First reading — the rate shows from the next one');
    expect(html).toContain('Unknown');
    expect(html).not.toContain('Healthy');
    expect(valueText({ value: 'rolled_back', unit: 'text' })).toBe('Failed and rolled back');
  });
});
