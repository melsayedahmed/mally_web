/**
 * Server-side pages of a list: the page asked for, its size (10 / 25 / 50 / 100 in the UI, any
 * 1–100 here) and the total number of matching rows, so the list never sends thousands of rows
 * to the browser. The order of a list stays fixed between pages (the service always ends its
 * ORDER BY with the row id).
 */
import { z } from 'zod';

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export const pageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type PageQuery = z.output<typeof pageQuerySchema>;

/** SQL LIMIT / OFFSET of a page. */
export const pageBounds = (p: PageQuery) => ({ limit: p.pageSize, offset: (p.page - 1) * p.pageSize });
