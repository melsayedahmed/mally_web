/**
 * Import / export. Every route runs as the signed-in user (row-level
 * security); nothing here accepts a user id — the owner of every row read or
 * written comes from the session. Unknown query fields such as ?user_id=…
 * are ignored by the schemas.
 */
import { type MarketData, NO_MARKET_DATA } from '../market-data/provider';
import {
  EXPORT_SCOPES,
  IMPORT_DATASETS,
  IMPORT_LIMITS,
  errorReportSchema,
  exportQuerySchema,
  idParamSchema,
  importCommitSchema,
  importPreviewSchema,
  resolveExportRange,
  today,
} from '@pfm/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { commitImport, getBatch, listBatches, previousImports, undoImport } from '../import-export/commit';
import { buildExport } from '../import-export/export-data';
import { readSpreadsheet } from '../import-export/files';
import { exportPdf } from '../import-export/pdf';
import { buildPreview, publicPreview } from '../import-export/validate';
import { errorReportCsv, errorReportWorkbook, exportWorkbook, tableCsv, templateCsv, templateWorkbook, zipFiles } from '../import-export/writers';
import { HttpError } from '../lib/errors';
import { validate } from '../lib/validate';
import * as ref from '../repositories/reference.repo';
import { recordExport, withinLimits } from '../services/billing.service';

const CONTENT_TYPES = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv; charset=utf-8',
  pdf: 'application/pdf',
  zip: 'application/zip',
} as const;

/** Download response; the file name is ASCII with a UTF-8 alternative (RFC 6266). */
function sendFile(reply: FastifyReply, body: Buffer | string, kind: keyof typeof CONTENT_TYPES, fileName: string) {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
  return reply
    .header('Content-Type', CONTENT_TYPES[kind])
    .header('Content-Disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`)
    .send(body);
}

const analyzeQuery = z.object({ fileName: z.string().trim().min(1, { error: 'اسم الملف مطلوب' }).max(255) });
const templateParams = z.object({ dataset: z.enum(IMPORT_DATASETS, { error: 'نوع البيانات غير مدعوم' }) });
const templateQuery = z.object({ format: z.enum(['xlsx', 'csv']).default('xlsx') });
const reportQuery = z.object({ format: z.enum(['xlsx', 'csv']).default('csv') });

/** JSON bodies with up to 5,000 rows. */
const ROWS_BODY_LIMIT = 8 * 1024 * 1024;

export function importExportRoutes(app: FastifyInstance, db: Database, market: MarketData = NO_MARKET_DATA) {
  // Raw file uploads (the browser sends the file's bytes as-is).
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: IMPORT_LIMITS.maxFileSize + 64 * 1024 }, (_req, body, done) =>
    done(null, body),
  );

  // ---------------------------------------------------------- import
  /** Step 1: read the file — sheets, headers, rows, suggested dataset; earlier imports of the same file. */
  app.post('/api/imports/analyze', { bodyLimit: IMPORT_LIMITS.maxFileSize + 64 * 1024, config: { rateLimit: 'imports' } }, async (req) => {
    const { fileName } = validate(analyzeQuery, req.query);
    if (!Buffer.isBuffer(req.body)) throw new HttpError(415, 'VALIDATION_ERROR', 'أرسل الملف نفسه (application/octet-stream)');
    const result = await readSpreadsheet(req.body, fileName);
    return { data: { ...result, previousImports: await previousImports(db, result.file.hash) } };
  });

  /** Step 2: validate every row with the chosen mapping — nothing is written. */
  app.post('/api/imports/preview', { bodyLimit: ROWS_BODY_LIMIT, config: { rateLimit: 'imports' } }, async (req) => {
    const input = validate(importPreviewSchema, req.body);
    return { data: publicPreview(await buildPreview(db, input)) };
  });

  /** Step 3: import the accepted rows (re-validated here) and record the batch. */
  app.post('/api/imports', { bodyLimit: ROWS_BODY_LIMIT, config: { rateLimit: 'imports' } }, async (req, reply) => {
    const input = validate(importCommitSchema, req.body);
    // An import may not take the account past a Free limit it was within (the whole import is undone).
    const result = await withinLimits(db, req.auth!.userId, ['transactionsPerMonth', 'wallets', 'metalRecords'], () => commitImport(db, input));
    return reply.status(201).send({ data: result });
  });

  app.get('/api/imports', async () => ({ data: await listBatches(db) }));
  app.get('/api/imports/:id', async (req) => ({ data: await getBatch(db, validate(idParamSchema, req.params).id) }));
  app.post('/api/imports/:id/undo', async (req) => ({ data: await undoImport(db, validate(idParamSchema, req.params).id) }));

  /** Error report of a past import (rows that were not imported, with the reasons). */
  app.get('/api/imports/:id/error-report', async (req, reply) => {
    const batch = await getBatch(db, validate(idParamSchema, req.params).id);
    const { format } = validate(reportQuery, req.query);
    const rows = batch.errorRows.map((r) => ({ row: r.row, status: 'error', messages: r.messages }));
    const name = `import-errors-${batch.id}`;
    return format === 'xlsx' ? sendFile(reply, await errorReportWorkbook(rows), 'xlsx', `${name}.xlsx`) : sendFile(reply, errorReportCsv(rows), 'csv', `${name}.csv`);
  });

  /** Error report of a preview (before importing). */
  app.post('/api/imports/error-report', { bodyLimit: ROWS_BODY_LIMIT, config: { rateLimit: 'imports' } }, async (req, reply) => {
    const { format, dataset, rows } = validate(errorReportSchema, req.body);
    return format === 'xlsx'
      ? sendFile(reply, await errorReportWorkbook(rows, dataset), 'xlsx', 'import-errors.xlsx')
      : sendFile(reply, errorReportCsv(rows, dataset), 'csv', 'import-errors.csv');
  });

  /** Template with the exact columns (and, in Excel, instructions, examples and the user's own names). */
  app.get('/api/imports/templates/:dataset', { config: { rateLimit: 'imports' } }, async (req, reply) => {
    const { dataset } = validate(templateParams, req.params);
    const { format } = validate(templateQuery, req.query);
    const name = `template-${dataset.replace(/_/g, '-')}`;
    if (format === 'csv') return sendFile(reply, templateCsv(dataset), 'csv', `${name}.csv`);
    const [wallets, categories, sources] = await Promise.all([ref.listWallets(db, 'active'), ref.listCategories(db, 'active'), ref.listIncomeSources(db, 'active')]);
    const buf = await templateWorkbook(dataset, {
      wallets: wallets.map((w) => w.name),
      categories: categories.map((c) => c.name),
      incomeSources: sources.map((s) => s.name),
    });
    return sendFile(reply, buf, 'xlsx', `${name}.xlsx`);
  });

  // ---------------------------------------------------------- export
  /**
   * Generate an export of the signed-in user's data:
   * format=xlsx|csv|pdf, scope (what), range (+ from/to for custom).
   * CSV of several datasets is a ZIP with one UTF-8 CSV per dataset.
   */
  app.get('/api/exports', { config: { rateLimit: 'exports' } }, async (req, reply) => {
    const q = validate(exportQuerySchema, req.query);
    await recordExport(db, req.auth!.userId);
    const todayDate = today();
    const range = resolveExportRange(q.range, todayDate, q.from, q.to);
    const datasets = EXPORT_SCOPES[q.scope].datasets;
    // The owner shown on the report comes from the signed-in session, like the data itself.
    const owner = { name: req.auth!.name?.trim() || req.auth!.email, email: req.auth!.email };
    const bundle = await buildExport(db, { datasets, range, owner, summary: q.format !== 'csv', market });
    const stem = `finance-${q.scope}-${range.from && range.to ? `${range.from}_${range.to}` : `all-${todayDate}`}`;

    if (q.format === 'xlsx') return sendFile(reply, await exportWorkbook(bundle), 'xlsx', `${stem}.xlsx`);
    if (q.format === 'pdf') return sendFile(reply, await exportPdf(bundle), 'pdf', `${stem}.pdf`);
    if (bundle.tables.length === 1) {
      const t = bundle.tables[0]!;
      return sendFile(reply, tableCsv(t), 'csv', `${t.file}-${range.from && range.to ? `${range.from}_${range.to}` : todayDate}.csv`);
    }
    const zip = await zipFiles(bundle.tables.map((t) => ({ name: `${t.file}.csv`, content: tableCsv(t) })));
    return sendFile(reply, zip, 'zip', `${stem}-csv.zip`);
  });
}

