/**
 * Import the September/October 2026 workbook data into a running API.
 *   npx tsx src/seed/import-workbook-cli.ts [baseUrl]   (default http://127.0.0.1:4000)
 * Safe to run more than once: existing rows are reconciled, never duplicated.
 */
import { type ApiCall, importWorkbook } from './import-workbook';

const base = process.argv[2] ?? 'http://127.0.0.1:4000';

const call: ApiCall = async (method, path, body) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};

const report = await importWorkbook(call);
process.stdout.write(`${JSON.stringify(report, null, 2)}
`);
