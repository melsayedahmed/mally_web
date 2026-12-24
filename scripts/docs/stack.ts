/**
 * A throwaway copy of the app for scripts that drive a browser (screenshot
 * capture, the public-site check): the API on its own empty local database in
 * a temporary directory, with a clean environment (no keys, no production
 * database), and the web dev server pointed at it. `stop()` ends both and
 * deletes the database.
 */
import { type ChildProcess, execSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Browser, chromium } from 'playwright-core';
import { type Database, openDatabase } from '../../apps/api/src/db/client';
import { runMigrations } from '../../apps/api/src/db/migrate';
import { ROOT } from './lib';

/** Free limits on the throwaway database: roomy, so a demo account with a full year of records fits on Free. The assistant stays for Pro (0), as in the app. */
const DEMO_FREE_LIMITS = { wallets: 50, transactionsPerMonth: 2000, activeBudgets: 50, associations: 20, creditCards: 10, metalRecords: 100, aiPerDay: 0, exportsPerMonth: 100 };

export interface Stack {
  base: string;
  stop: () => Promise<void>;
}

async function waitFor(url: string, what: string, ms = 120_000) {
  const until = Date.now() + ms;
  let last = '';
  while (Date.now() < until) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (r.ok) return;
      last = `HTTP ${r.status}`;
    } catch (e) {
      last = (e as Error).cause ? String((e as { cause: unknown }).cause) : (e as Error).message;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`${what} didn't start within ${ms / 1000}s (${url}): ${last}`);
}

/** Ports: not 4190 — browsers and Node's fetch refuse it (ManageSieve is on the fetch standard's blocked-port list). */
/** `prepare` runs on the migrated temporary database before the API opens it (PGlite allows one process at a time). */
export async function startStack({
  apiPort,
  webPort,
  dataDir: parent,
  label,
  prepare,
  newsSources = 'off',
  env = {},
}: {
  apiPort: number;
  webPort: number;
  dataDir?: string;
  label: string;
  prepare?: (db: Database) => Promise<void>;
  /** NEWS_SOURCES for the API (default off). The API never runs its own news schedule here (NEWS_SCHEDULE=off). */
  newsSources?: string;
  /** Extra settings for the API, on top of the clean environment (never a real key). */
  env?: Record<string, string>;
}): Promise<Stack> {
  const dataDir = parent ? join(parent, `${label}-${Date.now()}`) : mkdtempSync(join(tmpdir(), `mali-${label}-`));
  mkdirSync(dataDir, { recursive: true });
  // A clean environment: only what a process needs to run — never the developer's keys or database.
  const baseEnv: Record<string, string> = {};
  // Each name once (Windows names are case-insensitive: passing PATH and Path breaks the child's lookup).
  for (const k of ['PATH', 'SYSTEMROOT', 'COMSPEC', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMFILES']) {
    if (process.env[k]) baseEnv[k] = process.env[k]!;
  }

  const children: ChildProcess[] = [];
  let stopping = false;
  const start = (cmd: string, cwd: string, env: Record<string, string>, name: string) => {
    const child = spawn(cmd, { cwd, env, shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const out: string[] = [];
    child.stdout?.on('data', (d) => out.push(String(d)));
    child.stderr?.on('data', (d) => out.push(String(d)));
    child.on('exit', (code) => !stopping && code && console.error(`${name} exited with ${code}:\n${out.join('').slice(-2000)}`));
    children.push(child);
  };
  const stop = async () => {
    stopping = true;
    for (const c of children) {
      if (c.pid === undefined || c.exitCode !== null) continue;
      try {
        if (process.platform === 'win32') execSync(`taskkill /pid ${c.pid} /T /F`, { stdio: 'ignore' });
        else process.kill(-c.pid, 'SIGTERM');
      } catch {
        /* already gone */
      }
    }
    await new Promise((r) => setTimeout(r, 1500));
    try {
      rmSync(dataDir, { recursive: true, force: true });
    } catch {
      console.warn(`Couldn't delete the temporary database at ${dataDir}; delete it by hand.`);
    }
  };

  try {
    // The schema first, with demo-sized Free limits (only this temporary database; the app's defaults are unchanged).
    const prep = await openDatabase({ dataDir });
    await runMigrations(prep);
    await prep.query('UPDATE billing_settings SET free_limits = $1::jsonb', [JSON.stringify(DEMO_FREE_LIMITS)]);
    await prepare?.(prep);
    await prep.close();
    // NEWS_SCHEDULE=off: a throwaway stack never fetches the real news sites by itself (repeatable, no outside requests).
    start(`npx tsx src/server.ts`, join(ROOT, 'apps', 'api'), { ...baseEnv, PFM_DATA_DIR: dataDir, PORT: String(apiPort), NODE_ENV: 'development', NEWS_SOURCES: newsSources, NEWS_SCHEDULE: 'off', ...env }, 'API');
    await waitFor(`http://127.0.0.1:${apiPort}/api/health`, 'The API');
    start(`npx vite --port ${webPort} --strictPort`, join(ROOT, 'apps', 'web'), { ...baseEnv, API_PROXY_TARGET: `http://127.0.0.1:${apiPort}` }, 'Web');
    await waitFor(`http://localhost:${webPort}/login`, 'The web server');
  } catch (e) {
    await stop();
    throw e;
  }
  return { base: `http://localhost:${webPort}`, stop };
}

/** The installed Chrome (or `--chrome <path>` / PFM_CHROME_PATH), headless. */
export function launchBrowser(chromePath = process.env.PFM_CHROME_PATH): Promise<Browser> {
  return chromium.launch(chromePath ? { executablePath: chromePath, headless: true } : { channel: 'chrome', headless: true });
}
