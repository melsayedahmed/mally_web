/**
 * Income and expenses share one set of screens. Everything that differs
 * between them is described here.
 */
import {
  type ExpenseListItem,
  type IncomeListItem,
  expenseCreateSchema,
  expenseUpdateSchema,
  incomeCreateSchema,
  incomeUpdateSchema,
} from '@pfm/shared';
import { t } from '@pfm/shared';

export type TxKind = 'income' | 'expense';
export type TxRow = IncomeListItem | ExpenseListItem;

export interface TxConfig {
  kind: TxKind;
  /** API collection path, also the react-query key. */
  path: 'income' | 'expenses';
  noun: string;
  addLabel: string;
  /** Label of the per-transaction reference (source / category). */
  refLabel: string;
  refPlaceholder: string;
  /** Master-data resource the reference picker reads. */
  refResource: 'income-sources' | 'categories';
  /** Query/body field of the reference. */
  refField: 'incomeSourceId' | 'categoryId';
  /** sortBy value for the reference column. */
  refSortKey: 'source' | 'category';
  chartClass: string;
  createSchema: typeof incomeCreateSchema | typeof expenseCreateSchema;
  updateSchema: typeof incomeUpdateSchema | typeof expenseUpdateSchema;
  deleteHint: string;
}

export const TX_CONFIG: Record<TxKind, TxConfig> = {
  income: {
    kind: 'income',
    path: 'income',
    noun: t('الدخل'),
    addLabel: t('إضافة دخل'),
    refLabel: t('مصدر الدخل'),
    refPlaceholder: t('كل المصادر'),
    refResource: 'income-sources',
    refField: 'incomeSourceId',
    refSortKey: 'source',
    chartClass: 'bg-chart-income',
    createSchema: incomeCreateSchema,
    updateSchema: incomeUpdateSchema,
    deleteHint: t('سيقل رصيد المحفظة بنفس المبلغ وتتحدث إجماليات الدخل والادخار فوراً.'),
  },
  expense: {
    kind: 'expense',
    path: 'expenses',
    noun: t('المصروف'),
    addLabel: t('إضافة مصروف'),
    refLabel: t('التصنيف'),
    refPlaceholder: t('كل التصنيفات'),
    refResource: 'categories',
    refField: 'categoryId',
    refSortKey: 'category',
    chartClass: 'bg-chart-expense',
    createSchema: expenseCreateSchema,
    updateSchema: expenseUpdateSchema,
    deleteHint: t('سيعود المبلغ إلى رصيد المحفظة وتتحدث إجماليات المصروفات والميزانية فوراً.'),
  },
};

/** Reference (source / category) of a row, whatever its kind. */
export function refOf(row: TxRow): { id: number; name: string; label: string; color: string | null } {
  // An expense shows its subcategory after the category: «أكل · غدا».
  return 'categoryId' in row
    ? { id: row.categoryId, name: row.categoryName, label: row.subcategoryName ? `${row.categoryName} · ${row.subcategoryName}` : row.categoryName, color: row.categoryColor }
    : { id: row.incomeSourceId, name: row.incomeSourceName, label: row.incomeSourceName, color: null };
}
