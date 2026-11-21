/**
 * Automatic release notes: a production deployment that runs records its
 * release once and publishes its notes as Latest updates, with the
 * deployment's time and version. Preview and local builds, a second start-up,
 * a redeploy of the same commit and a rollback publish nothing. Updates
 * written by hand stay as they were. A failure never stops the app.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type ReleaseInfo, parseReleaseLog, readReleaseInfo, readVpsReleaseInfo, recordDeployedRelease, recordRelease, releaseVersion, startReleaseWatch } from '../src/services/releases.service';
import { type TestContext, createTestContext } from './helpers';

let ctx: TestContext | null = null;
afterEach(async () => {
  const c = ctx;
  ctx = null;
  await c?.close();
  vi.restoreAllMocks();
});

const sha = (s: string) => s.padEnd(40, '0');
const release = (head: string, builtAt: string, messages: [string, string][]): ReleaseInfo => ({
  sha: sha(head),
  env: 'production',
  deploymentId: `dpl_${head}`,
  builtAt,
  commits: messages.map(([s, message]) => ({ sha: sha(s), message })),
});
const published = async () =>
  (await ctx!.rawDb.query<{ title: string; category: string; version: string | null; published_at: Date; release_id: number | null }>(
    `SELECT title, category, version, published_at, release_id FROM app_updates WHERE status = 'published' ORDER BY published_at, id`,
  )).rows;

describe('recording a release', () => {
  it('publishes the notes of the commits since the previous release, at the deployment time, once', async () => {
    ctx = await createTestContext();
    const db = ctx.rawDb;
    // The first release: only its own commit (no previous release to count from).
    const first = release('a1', '2026-10-20T10:00:00.000Z', [['a1', 'Add budgets\n\nSet a monthly budget per category.'], ['a0', 'Add wallets']]);
    expect(await recordRelease(db, first, 'production')).toEqual({ recorded: true, version: '2026.10.20-a100000', notes: 1 });

    const second = release('c3', '2026-10-25T09:30:00.000Z', [
      ['c3', 'Wallet order and silver\n\n- Wallets: drag cards into any order (0075).\n- Gold & Silver: silver beside gold.\n\nCo-Authored-By: X <x@example.com>'],
      ['b2', 'Card tests: cover statements'],
      ['b1', 'fix: wrong totals on the dashboard'],
      ['a1', 'Add budgets'],
    ]);
    expect(await recordRelease(db, second, 'production')).toEqual({ recorded: true, version: '2026.10.25-c300000', notes: 3 });
    const rows = await published();
    expect(rows.map((r) => [r.title, r.category, r.version])).toEqual([
      ['Add budgets', 'feature', '2026.10.20-a100000'],
      ['Wallets', 'feature', '2026.10.25-c300000'],
      ['Gold & Silver', 'feature', '2026.10.25-c300000'],
      ['Wrong totals on the dashboard', 'fix', '2026.10.25-c300000'],
    ]);
    expect(rows.slice(1).every((r) => new Date(r.published_at).toISOString() === '2026-10-25T09:30:00.000Z' && r.release_id !== null)).toBe(true);

    // A second instance, a retried start-up or a redeploy of the same commit: nothing more.
    expect(await recordRelease(db, { ...second, deploymentId: 'dpl_again', builtAt: '2026-10-25T12:00:00.000Z' }, 'production')).toEqual({ recorded: false, reason: 'already-recorded' });
    expect(await published()).toHaveLength(4);
    expect((await db.query('SELECT count(*)::int AS n FROM app_releases')).rows[0]).toEqual({ n: 2 });
  });

  it('two start-ups at once record one release', async () => {
    ctx = await createTestContext({ poolMax: 3 });
    const info = release('d4', '2026-10-25T09:30:00.000Z', [['d4', 'Add reports']]);
    const results = await Promise.all([recordRelease(ctx.rawDb, info, 'production'), recordRelease(ctx.rawDb, info, 'production')]);
    expect(results.filter((r) => r.recorded)).toHaveLength(1);
    expect(await published()).toHaveLength(1);
  });

  it('preview and local deployments publish nothing; a rollback to an older deployment publishes nothing', async () => {
    ctx = await createTestContext();
    const db = ctx.rawDb;
    const info = release('e5', '2026-10-25T09:30:00.000Z', [['e5', 'Add reports']]);
    expect(await recordRelease(db, { ...info, env: 'preview' }, 'preview')).toEqual({ recorded: false, reason: 'not-production' });
    expect(await recordRelease(db, info, 'preview')).toEqual({ recorded: false, reason: 'not-production' });
    expect(await recordRelease(db, info, undefined)).toEqual({ recorded: false, reason: 'not-production' });
    expect(await published()).toEqual([]);

    await recordRelease(db, info, 'production');
    const older = release('f6', '2026-10-24T09:30:00.000Z', [['f6', 'Add something old']]);
    expect(await recordRelease(db, older, 'production')).toEqual({ recorded: false, reason: 'older-than-latest' });
    expect((await published()).map((r) => r.title)).toEqual(['Add reports']);
  });

  it('updates written by hand stay; a title already published for the version is skipped', async () => {
    ctx = await createTestContext();
    const db = ctx.rawDb;
    await db.query(`INSERT INTO app_updates (title, body, category, status, published_at) VALUES ('Manual note', 'Written by hand', 'feature', 'published', '2026-10-01T00:00:00Z')`);
    const info = release('a7', '2026-10-25T09:30:00.000Z', [['a7', 'Add reports']]);
    await db.query(`INSERT INTO app_updates (title, body, category, version, status, published_at) VALUES ('Add reports', 'Already there', 'feature', $1, 'published', now())`, [releaseVersion(info)]);
    expect(await recordRelease(db, info, 'production')).toMatchObject({ recorded: true, notes: 0 });
    expect((await published()).map((r) => [r.title, r.release_id])).toEqual([
      ['Manual note', null],
      ['Add reports', null],
    ]);
  });

  it('a release with only internal commits is recorded with no notes', async () => {
    ctx = await createTestContext();
    await recordRelease(ctx.rawDb, release('a8', '2026-10-20T00:00:00.000Z', [['a8', 'Add reports']]), 'production');
    const info = release('b9', '2026-10-25T00:00:00.000Z', [['b9', 'chore: bump vite'], ['b8', 'Refactor the gold service'], ['a8', 'Add reports']]);
    expect(await recordRelease(ctx.rawDb, info, 'production')).toEqual({ recorded: true, version: '2026.10.25-b900000', notes: 0 });
  });

  it('accounts see generated notes like any published update', async () => {
    ctx = await createTestContext();
    await recordRelease(ctx.rawDb, release('aa', '2026-10-25T09:30:00.000Z', [['aa', 'Add reports\n\nMonthly reports per wallet.']]), 'production');
    const res = await ctx.request('GET', '/api/updates', undefined, ctx.user.cookie);
    expect(res.body.data.updates).toMatchObject([{ title: 'Add reports', body: 'Monthly reports per wallet.', category: 'feature', version: '2026.10.25-aa00000', publishedAt: '2026-10-25T09:30:00.000Z', editedAt: null }]);
  });

  it('one update per note holds both languages; without an Arabic section, Arabic summarises the areas changed', async () => {
    ctx = await createTestContext();
    await recordRelease(ctx.rawDb, release('a1', '2026-10-20T00:00:00.000Z', [['a1', 'Add budgets\n\nA monthly budget per category.']]), 'production');
    const info = release('bb', '2026-10-25T09:30:00.000Z', [
      ['bb', 'Wallets and reports\n\n- Wallets: drag cards into any order.\n- Reports: monthly reports per wallet.\n\nبالعربية:\n- المحافظ: اسحب البطاقات لترتيبها.\n- التقارير: تقارير شهرية لكل محفظة.'],
      ['a1', 'Add budgets'],
    ]);
    await recordRelease(ctx.rawDb, info, 'production');
    const { updates } = (await ctx.request('GET', '/api/updates', undefined, ctx.user.cookie)).body.data;
    // Newest first (one release's notes share its time; the later row comes first).
    expect(updates.map((u: any) => [u.titleEn, u.bodyEn, u.titleAr, u.bodyAr])).toEqual([
      ['Reports', 'Monthly reports per wallet.', 'التقارير', 'تقارير شهرية لكل محفظة.'],
      ['Wallets', 'Drag cards into any order.', 'المحافظ', 'اسحب البطاقات لترتيبها.'],
      ['Add budgets', 'A monthly budget per category.', 'جديد في «الميزانية الشهرية»', 'يضيف هذا الإصدار جديداً في «الميزانية الشهرية».'],
    ]);
    // One row per note (not one per language), one release per commit.
    expect((await ctx.rawDb.query('SELECT count(*)::int AS n FROM app_updates')).rows[0]).toEqual({ n: 3 });
    expect(await recordRelease(ctx.rawDb, info, 'production')).toEqual({ recorded: false, reason: 'already-recorded' });
  });

  it("a commit without Arabic text: its Arabic is a summary of the areas its files changed, read in Arabic from the list", async () => {
    ctx = await createTestContext();
    const info: ReleaseInfo = {
      ...release('cc', '2026-10-25T09:30:00.000Z', []),
      commits: [{ sha: sha('cc'), message: 'Faster pages\n\nEverything opens sooner.', files: ['apps/web/src/pages/GoldPage.tsx', 'apps/api/src/services/gold.service.ts', 'apps/web/src/pages/ZakatPage.tsx', 'apps/api/test/gold.test.ts'] }],
    };
    expect(await recordRelease(ctx.rawDb, info, 'production')).toMatchObject({ recorded: true, notes: 1 });
    const [u] = (await ctx.request('GET', '/api/updates', undefined, ctx.user.cookie)).body.data.updates;
    expect(u).toMatchObject({
      titleEn: 'Faster pages',
      bodyEn: 'Everything opens sooner.',
      titleAr: 'تحسينات في «الذهب والفضة»',
      bodyAr: 'يشمل هذا الإصدار تحسينات في «الذهب والفضة». وتشمل التغييرات أيضاً «الزكاة».',
      category: 'improvement',
    });
  });
});

describe('start-up', () => {
  it('reads release.json written by the build; anything else is no release', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pfm-release-'));
    const file = join(dir, 'release.json');
    writeFileSync(file, JSON.stringify(release('ab', '2026-10-25T09:30:00.000Z', [])));
    expect(readReleaseInfo(pathToFileURL(file))?.sha).toBe(sha('ab'));
    writeFileSync(file, JSON.stringify({ sha: 'not-a-sha', builtAt: 'x' }));
    expect(readReleaseInfo(pathToFileURL(file))).toBeNull();
    expect(readReleaseInfo(pathToFileURL(join(dir, 'missing.json')))).toBeNull();
  });

  it('a failure is logged and never thrown', async () => {
    ctx = await createTestContext();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken = { ...ctx.rawDb, transaction: () => Promise.reject(new Error('database down')) };
    await expect(recordDeployedRelease(broken, release('ac', '2026-10-25T09:30:00.000Z', []), 'production')).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Recording the release notes failed'), 'database down');
    // No release.json (local development): nothing happens.
    await expect(recordDeployedRelease(ctx.rawDb, null, 'production')).resolves.toBeUndefined();
  });
});

describe('the VPS (no Vercel build): release notes from the host monitoring folder', () => {
  // What deploy/vps/scripts/monitor.sh writes: git log's raw output with its separators, and the commit.
  const gitLog = (entries: [string, string, string[]][]) => entries.map(([s, msg, files]) => `\u001e${sha(s)}\u001f${msg}\n\u001d\n${files.join('\n')}\n`).join('');
  const folder = (releaseSha: string | null, deploys: object[]) => {
    const dir = mkdtempSync(join(tmpdir(), 'pfm-vps-release-'));
    const log = gitLog([
      ['d4', 'Associations: twice a month\n\nPick two fixed days.\n\nبالعربية:\n- جمعية مرتين شهريًا: اختر يومين ثابتين.\n\nCo-Authored-By: X <x@example.com>', ['apps/web/src/pages/AssociationsPage.tsx']],
      ['c3', 'ci: run the tests in shards', ['.github/workflows/ci.yml']],
      ['b2', 'Add budgets', []],
    ]);
    if (releaseSha) writeFileSync(join(dir, 'release.json'), JSON.stringify({ v: 1, sha: sha(releaseSha), log }));
    writeFileSync(join(dir, 'deploys.jsonl'), deploys.map((d) => JSON.stringify(d)).join('\n') + '\n');
    return dir;
  };
  const deploy = (commit: string, at: string, result: string, exit = 0) => ({ at, kind: 'auto', commit: sha(commit), previous: null, exit, result, message: null, duration_s: 100, source: 'recorded' });

  it('parses git log as the build did: commits newest first, with their files; anything else is skipped', () => {
    const commits = parseReleaseLog(gitLog([['d4', 'Subject\n\nBody', ['a.ts', 'b.ts']], ['c3', 'Other', []]]) + '\u001enot-a-sha\u001fx\u001d');
    expect(commits).toEqual([
      { sha: sha('d4'), message: 'Subject\n\nBody', files: ['a.ts', 'b.ts'] },
      { sha: sha('c3'), message: 'Other', files: [] },
    ]);
    expect(parseReleaseLog('')).toEqual([]);
  });

  it('is a release only when the newest successful deployment is the same commit, timed at its first deployment', async () => {
    // Deployed at 10:00, then the same commit confirmed by a rerun at 10:05.
    const ok = folder('d4', [deploy('d4', '2026-11-21T10:00:00Z', 'deployed'), deploy('d4', '2026-11-21T10:05:00Z', 'already_deployed')]);
    const info = await readVpsReleaseInfo(ok);
    expect(info).toMatchObject({ sha: sha('d4'), env: 'production', deploymentId: null, builtAt: '2026-11-21T10:00:00.000Z' });
    expect(info!.commits.map((c) => c.sha)).toEqual([sha('d4'), sha('c3'), sha('b2')]);

    // Code moved to a new commit but its deployment is not recorded yet (in progress), or it needs a person: nothing.
    expect(await readVpsReleaseInfo(folder('d4', [deploy('b2', '2026-11-20T10:00:00Z', 'deployed'), deploy('d4', '2026-11-21T10:00:00Z', 'needs_manual', 4)]))).toBeNull();
    // Rolled back: the code is back at the previous commit, the release of the previous commit (already published).
    const back = await readVpsReleaseInfo(folder('b2', [deploy('b2', '2026-11-20T10:00:00Z', 'deployed'), deploy('d4', '2026-11-21T10:00:00Z', 'rolled_back', 1)]));
    expect(back?.sha).toBe(sha('b2'));
    // No folder, no release.json, no deployments, a malformed file: nothing.
    expect(await readVpsReleaseInfo(undefined)).toBeNull();
    expect(await readVpsReleaseInfo(folder(null, [deploy('d4', '2026-11-21T10:00:00Z', 'deployed')]))).toBeNull();
    expect(await readVpsReleaseInfo(folder('d4', []))).toBeNull();
    const bad = folder('d4', [deploy('d4', '2026-11-21T10:00:00Z', 'deployed')]);
    writeFileSync(join(bad, 'release.json'), '{"sha": "d4", "log": 1}');
    expect(await readVpsReleaseInfo(bad)).toBeNull();
  });

  it('publishes the notes since the previous (Vercel) release once, in both languages; never outside production', async () => {
    ctx = await createTestContext();
    const db = ctx.rawDb;
    await recordRelease(db, release('b2', '2026-11-15T16:00:00.000Z', [['b2', 'Add budgets']]), 'production');
    const dir = folder('d4', [deploy('d4', '2026-11-21T10:00:00Z', 'deployed')]);

    const local = startReleaseWatch(db, { monitorDir: dir, production: false });
    await local.check();
    expect((await published()).map((r) => r.title)).toEqual(['Add budgets']);

    const messages: string[] = [];
    const watch = startReleaseWatch(db, { monitorDir: dir, production: true, firstDelayMs: 3_600_000, log: (m) => messages.push(m) });
    await watch.check();
    await watch.check(); // the next check: already handled, nothing more
    watch.stop();
    const rows = await published();
    expect(rows.map((r) => [r.title, r.version])).toEqual([
      ['Add budgets', '2026.11.15-b200000'],
      ['Associations: twice a month', '2026.11.21-d400000'],
    ]);
    expect(new Date(rows[1]!.published_at).toISOString()).toBe('2026-11-21T10:00:00.000Z');
    const ar = await db.query<{ title_ar: string }>(`SELECT title_ar FROM app_updates WHERE version = '2026.11.21-d400000'`);
    expect(ar.rows.map((r) => r.title_ar)).toEqual(['جمعية مرتين شهريًا']);
    expect(messages).toEqual(['Release 2026.11.21-d400000 recorded: 1 update(s) published.']);

    // A new start-up (a new watch) finds it recorded: nothing published twice.
    const again = startReleaseWatch(db, { monitorDir: dir, production: true, firstDelayMs: 3_600_000 });
    await again.check();
    again.stop();
    expect(await published()).toHaveLength(2);
  });

  it('a failure is logged and retried at the next check, never thrown', async () => {
    ctx = await createTestContext();
    const broken = { ...ctx.rawDb, transaction: () => Promise.reject(new Error('database down')) };
    const messages: string[] = [];
    const watch = startReleaseWatch(broken, { monitorDir: folder('d4', [deploy('d4', '2026-11-21T10:00:00Z', 'deployed')]), production: true, firstDelayMs: 3_600_000, log: (m) => messages.push(m) });
    await expect(watch.check()).resolves.toBeUndefined();
    watch.stop();
    expect(messages).toEqual(['Recording the release notes failed (retried later): database down']);
  });
});
