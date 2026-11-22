/**
 * Thndr statement import (signed-in user's Row Level Security scope; the file is read in memory, never stored or
 * sent anywhere):
 *
 *   POST /api/investments/portfolios/:id/thndr/file?fileName=&commit=   the workbook's bytes (application/octet-stream)
 *   POST /api/investments/portfolios/:id/thndr/paste?commit=            { orders, transactions } as pasted text
 *
 * Without commit (or commit=false) nothing is written: the answer is the plan — what would be recorded, what is
 * already there, the checks against the statement's own cash, and any rule the import would break. With commit=true
 * the new rows are recorded in one transaction (all or nothing) and the plan after it is returned.
 */
import { IMPORT_LIMITS, FinancialRuleError, type ThndrBonus, idParamSchema, isoDate, splitTable, thndrTableKind, today } from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { readSpreadsheet } from '../import-export/files';
import { HttpError } from '../lib/errors';
import { validate } from '../lib/validate';
import { type ThndrTables, importThndr, previewThndr } from '../services/thndr-import.service';

/** Bonus shares the statement leaves out: the stock, the day they arrived, how many (whole shares). */
const bonusesSchema = z
  .array(z.object({ symbol: z.string().trim().min(1).max(20), date: isoDate, shares: z.union([z.string(), z.number()]).transform(String).refine((v) => /^\d{1,9}$/.test(v) && Number(v) > 0, { error: 'عدد الأسهم المجانية رقم صحيح موجب' }) }))
  .max(100)
  .default([]);
const commitQuery = z.object({ commit: z.enum(['true', 'false']).optional() });
const fileQuery = commitQuery.extend({
  fileName: z.string().trim().min(1, { error: 'اسم الملف مطلوب' }).max(255),
  /** JSON of the bonus shares (the body is the file itself). */
  bonuses: z.string().max(20_000).optional(),
});
const pasteBody = z.object({ orders: z.string().max(3_000_000).default(''), transactions: z.string().max(3_000_000).default(''), bonuses: bonusesSchema });

/** Which table each block of rows is, by its header (either may be missing: a statement of cash only, or orders only). */
function tablesOf(blocks: string[][][]): ThndrTables {
  const out: ThndrTables = { orders: [], transactions: [] };
  for (const b of blocks) {
    const kind = thndrTableKind(b);
    if (kind && !out[kind].length) out[kind] = b;
  }
  if (!out.orders.length && !out.transactions.length) {
    throw new FinancialRuleError('INVALID_INPUT', 'لم يُتعرَّف على جدول أوامر ولا جدول معاملات من ثاندر. الأعمدة المتوقعة: التاريخ، السهم، العملية، الكمية، السعر — أو التاريخ، نوع الحركة، المبلغ.');
  }
  return out;
}

export function thndrRoutes(app: FastifyInstance, db: Database) {
  const run = (id: number, tables: ThndrTables, commit: boolean, bonuses: ThndrBonus[]) =>
    commit ? importThndr(db, id, tables, today(), bonuses) : previewThndr(db, id, tables, today(), bonuses).then((plan) => ({ recorded: 0, stocksAdded: 0, bonusesAdded: 0, plan }));

  app.post('/api/investments/portfolios/:id/thndr/file', { bodyLimit: IMPORT_LIMITS.maxFileSize + 64 * 1024, config: { rateLimit: 'imports' } }, async (req) => {
    const { id } = validate(idParamSchema, req.params);
    const { fileName, commit, bonuses } = validate(fileQuery, req.query);
    let parsedBonuses: unknown = [];
    try {
      parsedBonuses = bonuses ? JSON.parse(bonuses) : [];
    } catch {
      throw new HttpError(400, 'VALIDATION_ERROR', 'بيانات المنح غير صالحة');
    }
    if (!Buffer.isBuffer(req.body)) throw new HttpError(415, 'VALIDATION_ERROR', 'أرسل الملف نفسه (application/octet-stream)');
    const { sheets } = await readSpreadsheet(req.body, fileName);
    const tables = tablesOf(sheets.map((s) => [s.headers, ...s.rows.map((r) => r.cells)]));
    return { data: await run(id, tables, commit === 'true', validate(bonusesSchema, parsedBonuses)) };
  });

  app.post('/api/investments/portfolios/:id/thndr/paste', { bodyLimit: 8 * 1024 * 1024, config: { rateLimit: 'imports' } }, async (req) => {
    const { id } = validate(idParamSchema, req.params);
    const { commit } = validate(commitQuery, req.query);
    const body = validate(pasteBody, req.body);
    const tables = tablesOf([splitTable(body.orders), splitTable(body.transactions)].filter((b) => b.length > 0));
    return { data: await run(id, tables, commit === 'true', body.bonuses) };
  });
}
