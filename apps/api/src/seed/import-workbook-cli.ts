/**
 * Import the September/October 2026 workbook data into a running API, into
 * the account you sign in as:
 *   PFM_EMAIL=you@example.com PFM_PASSWORD='…' npx tsx src/seed/import-workbook-cli.ts [baseUrl]
 *   (default base http://127.0.0.1:4000)
 * Safe to run more than once: existing rows are reconciled, never duplicated.
 */
import { type ApiCall, importWorkbook } from './import-workbook';

const base = process.argv[2] ?? 'http://127.0.0.1:4000';
const email = process.env.PFM_EMAIL;
const password = process.env.PFM_PASSWORD;
if (!email || !password) {
  process.stderr.write('Set PFM_EMAIL and PFM_PASSWORD (the account to import into).\n');
  process.exit(1);
}

const login = await fetch(`${base}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email, password }),
});
if (!login.ok) {
  process.stderr.write(`Sign-in failed (HTTP ${login.status}).\n`);
  process.exit(1);
}
const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

const call: ApiCall = async (method, path, body) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};

const report = await importWorkbook(call);
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
