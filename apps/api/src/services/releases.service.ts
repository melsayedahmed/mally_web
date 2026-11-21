/**
 * Automatic release notes. The Vercel build writes release.json next to the
 * API function (its commit, the deployment, when it was built and the recent
 * commit messages); a failed build has no function and so no release. When
 * a production deployment first runs, its release is recorded once and its
 * notes are published as Latest updates with the deployment's time and
 * version, in English and Arabic (the commit's "بالعربية:" section, else a
 * summary of the areas it changed — release-areas.ts). Nothing here may stop the app from starting: any failure is
 * logged and the next start-up tries again.
 *
 * On the VPS (no Vercel build, no .git in the image) the same notes come from the host instead: see
 * readVpsReleaseInfo and startReleaseWatch below.
 */
import { readFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { type DeployRecord, type ReleaseCommit, commitsSince, releaseNotes } from '@pfm/shared';
import type { Database } from '../db/client';
import { readDeploys } from './host-monitor.service';

export interface ReleaseInfo {
  sha: string;
  /** VERCEL_ENV at build time: production, preview or development. */
  env: string | null;
  deploymentId: string | null;
  /** When the build finished (the deployment went live right after). */
  builtAt: string;
  /** Newest first, as far back as the build's clone reaches. */
  commits: ReleaseCommit[];
}

export type RecordResult = { recorded: false; reason: 'not-production' | 'already-recorded' | 'older-than-latest' } | { recorded: true; version: string; notes: number };

/** Any constant; one start-up at a time records a release (two cold instances, one release). */
const RELEASE_LOCK_KEY = 7_340_212;

/** release.json beside the bundled function, or null (local development, or not built by build-vercel). */
export function readReleaseInfo(url = new URL('./release.json', import.meta.url)): ReleaseInfo | null {
  try {
    const info = JSON.parse(readFileSync(url, 'utf8')) as ReleaseInfo;
    return typeof info?.sha === 'string' && /^[0-9a-f]{7,40}$/.test(info.sha) && !Number.isNaN(Date.parse(info.builtAt)) ? info : null;
  } catch {
    return null;
  }
}

/** e.g. 2026.10.25-471930d: the deployment's day (UTC) and its commit. */
export const releaseVersion = (info: Pick<ReleaseInfo, 'sha' | 'builtAt'>) => `${info.builtAt.slice(0, 10).replaceAll('-', '.')}-${info.sha.slice(0, 7)}`;

/**
 * Record a production release and publish its notes, once per commit. A
 * deployment older than the latest recorded one (a rollback) publishes
 * nothing. The notes cover the commits since the previous release.
 */
export async function recordRelease(db: Database, info: ReleaseInfo, runtimeEnv: string | undefined): Promise<RecordResult> {
  if (info.env !== 'production' || runtimeEnv !== 'production') return { recorded: false, reason: 'not-production' };
  return db.transaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock($1)', [RELEASE_LOCK_KEY]);
    const known = await tx.query('SELECT 1 FROM app_releases WHERE commit_sha = $1', [info.sha]);
    if (known.rows.length) return { recorded: false, reason: 'already-recorded' } as const;
    const { rows: prev } = await tx.query<{ commit_sha: string; deployed_at: Date }>('SELECT commit_sha, deployed_at FROM app_releases ORDER BY deployed_at DESC, id DESC LIMIT 1');
    const version = releaseVersion(info);
    const older = prev[0] && new Date(prev[0].deployed_at).getTime() >= Date.parse(info.builtAt);
    const { rows } = await tx.query<{ id: number }>(
      'INSERT INTO app_releases (commit_sha, version, deployment_id, deployed_at) VALUES ($1, $2, $3, $4) RETURNING id',
      [info.sha, version, info.deploymentId, info.builtAt],
    );
    if (older) return { recorded: false, reason: 'older-than-latest' } as const;
    const notes = releaseNotes(commitsSince(info.commits, prev[0]?.commit_sha ?? null));
    let published = 0;
    for (const n of notes) {
      // A title already published for this version is skipped, never an error.
      const r = await tx.query(
        `INSERT INTO app_updates (title, body, category, version, status, published_at, release_id, title_en, body_en, title_ar, body_ar)
         VALUES ($1, $2, $3, $4, 'published', $5, $6, $1, $2, $7, $8) ON CONFLICT DO NOTHING RETURNING id`,
        [n.title, n.body, n.category, version, info.builtAt, rows[0]!.id, n.titleAr, n.bodyAr],
      );
      published += r.rows.length;
    }
    return { recorded: true, version, notes: published } as const;
  });
}

/** For the serverless start-up: record the deployment's release if it is new; never throws. */
export async function recordDeployedRelease(db: Database, info = readReleaseInfo(), runtimeEnv = process.env.VERCEL_ENV): Promise<void> {
  if (!info) return;
  try {
    const result = await recordRelease(db, info, runtimeEnv);
    if (result.recorded) console.warn(`Release ${result.version} recorded: ${result.notes} update(s) published.`);
  } catch (err) {
    console.error('Recording the release notes failed (the app runs normally; the next start-up retries):', err instanceof Error ? err.message : err);
  }
}

// ---------------------------------------------------------------- the VPS (deploy/vps)

/**
 * `git log -n 60 --no-merges --name-only --format=%x1e%H%x1f%B%x1d` (what scripts/build-vercel.mjs and the VPS's
 * monitor.sh both read) as commits, newest first.
 */
export function parseReleaseLog(text: string): ReleaseCommit[] {
  return text
    .split('\u001e')
    .map((r) => {
      const [head = '', names = ''] = r.split('\u001d');
      const [sha = '', message = ''] = head.trim().split('\u001f');
      return { sha, message: message.trim(), files: names.split('\n').map((f) => f.trim()).filter(Boolean) };
    })
    .filter(({ sha, message }) => /^[0-9a-f]{40}$/.test(sha) && message !== '');
}

const MAX_RELEASE_FILE_BYTES = 2 * 1024 * 1024;
const SUCCESS: ReadonlySet<DeployRecord['result']> = new Set(['deployed', 'already_deployed']);

/**
 * The VPS's release: the host's monitor (deploy/vps/scripts/monitor.sh, every 5 minutes) writes release.json — the
 * checkout's commit and its recent commit messages — into the monitoring folder the API reads. It is this server's
 * release only when the newest successful deployment recorded in deploys.jsonl (ci-deploy.sh, record-deploy.sh) is
 * that same commit, so a deployment in progress, failed or rolled back publishes nothing. Its time is when that
 * commit was first deployed. null otherwise.
 */
export async function readVpsReleaseInfo(monitorDir: string | undefined): Promise<ReleaseInfo | null> {
  if (!monitorDir) return null;
  let file: { sha?: unknown; log?: unknown };
  try {
    const path = join(monitorDir, 'release.json');
    if ((await stat(path)).size > MAX_RELEASE_FILE_BYTES) return null;
    file = JSON.parse(await readFile(path, 'utf8')) as typeof file;
  } catch {
    return null;
  }
  if (typeof file?.sha !== 'string' || !/^[0-9a-f]{40}$/.test(file.sha) || typeof file.log !== 'string') return null;
  const deploys = await readDeploys(monitorDir, 200);
  const live = deploys?.find((d) => SUCCESS.has(d.result));
  if (!live || live.commit !== file.sha) return null;
  const firstDeployed = deploys!.filter((d) => d.commit === file.sha && SUCCESS.has(d.result)).at(-1)!;
  return { sha: file.sha, env: 'production', deploymentId: null, builtAt: firstDeployed.at, commits: parseReleaseLog(file.log) };
}

/**
 * The long-running server on the VPS: check for a newly deployed release now and every few minutes (the deployment
 * is recorded after the new version has started) and publish its notes once. Only in production; never throws.
 */
export function startReleaseWatch(
  db: Database,
  opts: { monitorDir: string | undefined; production: boolean; intervalMs?: number; firstDelayMs?: number; log?: (msg: string) => void },
): { stop: () => void; check: () => Promise<void> } {
  let handled: string | null = null;
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;
  const check = async () => {
    try {
      const info = await readVpsReleaseInfo(opts.monitorDir);
      if (!info || info.sha === handled) return;
      const result = await recordRelease(db, info, opts.production ? 'production' : undefined);
      handled = info.sha;
      if (result.recorded) opts.log?.(`Release ${result.version} recorded: ${result.notes} update(s) published.`);
    } catch (err) {
      opts.log?.(`Recording the release notes failed (retried later): ${err instanceof Error ? err.message : 'error'}`);
    }
  };
  const schedule = (ms: number) => {
    timer = setTimeout(async () => {
      await check();
      if (!stopped) schedule(opts.intervalMs ?? 5 * 60_000);
    }, ms);
    timer.unref?.();
  };
  if (opts.monitorDir && opts.production) schedule(opts.firstDelayMs ?? 30_000);
  return {
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
    check,
  };
}
