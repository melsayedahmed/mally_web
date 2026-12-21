/**
 * Categories and income sources: create / edit / activate / deactivate /
 * archive / restore / delete-if-unused. Wallets live in wallet.service.ts and
 * reuse the same rules from here.
 *
 * Rules
 * - Names are compared with normalize_name() (case, spacing, tashkeel and
 *   Arabic letter variants ignored). Categories and sources must be unique
 *   among non-archived rows; wallets must be unique among all rows.
 * - System rows (جمعيات, عوائد الشهادات) keep their name and stay active.
 * - A row referenced by any financial record is never hard-deleted — it can
 *   only be archived. History references rows by id, so renaming never
 *   rewrites past transactions.
 */
import {
  type CategoryCreate,
  type CategoryUpdate,
  type ExpenseCategoryListItem,
  FinancialRuleError,
  type IncomeSourceCreate,
  type IncomeSourceListItem,
  type IncomeSourceUpdate,
  type MasterStatus,
  type SubcategoryCreate,
  type SubcategoryUpdate,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import * as ref from '../repositories/reference.repo';

const ENTITY_LABELS: Record<ref.MasterTable, { one: string; article: string }> = {
  expense_categories: { one: 'تصنيف', article: 'التصنيف' },
  wallets: { one: 'محفظة', article: 'المحفظة' },
  income_sources: { one: 'مصدر دخل', article: 'مصدر الدخل' },
};

/** Reject a name that clashes with another row under the table's uniqueness scope. */
export async function assertNameAvailable(
  q: Queryable,
  table: ref.MasterTable,
  name: string,
  { excludeId, effectiveStatus }: { excludeId?: number; effectiveStatus: MasterStatus },
): Promise<void> {
  const walletsScope = table === 'wallets';
  // Archived categories/sources may share a name with a live one.
  if (!walletsScope && effectiveStatus === 'archived') return;
  const conflict = await ref.findNameConflict(q, table, name, { excludeId, includeArchived: walletsScope });
  if (!conflict) return;
  const label = ENTITY_LABELS[table];
  const suffix = conflict.status === 'archived' ? ' (مؤرشف)' : conflict.status === 'inactive' ? ' (موقوف)' : '';
  throw new FinancialRuleError('DUPLICATE', `يوجد ${label.one} آخر بنفس الاسم: "${conflict.name}"${suffix}`, {
    field: 'name',
    conflictId: conflict.id,
  });
}

/** System rows: name is fixed and they must stay active. */
export function assertSystemRowEditable(
  row: { name: string; isSystem: boolean },
  patch: { name?: string; status?: MasterStatus },
  table: ref.MasterTable,
): void {
  if (!row.isSystem) return;
  const label = ENTITY_LABELS[table].article;
  if (patch.name !== undefined && patch.name !== row.name) {
    throw new FinancialRuleError('PROTECTED', `${label} "${row.name}" من بيانات النظام ولا يمكن تغيير اسمه`, { field: 'name' });
  }
  if (patch.status !== undefined && patch.status !== 'active') {
    throw new FinancialRuleError('PROTECTED', `${label} "${row.name}" من بيانات النظام ويجب أن يبقى نشطاً`);
  }
}

export function assertDeletable(row: { name: string; isSystem?: boolean }, usageCount: number, table: ref.MasterTable): void {
  const label = ENTITY_LABELS[table].article;
  if (row.isSystem) throw new FinancialRuleError('PROTECTED', `${label} "${row.name}" من بيانات النظام ولا يمكن حذفه`);
  if (usageCount > 0) {
    throw new FinancialRuleError(
      'IN_USE',
      `لا يمكن حذف "${row.name}" لأنه مرتبط بعدد ${usageCount} من العمليات المالية. يمكنك أرشفته بدلاً من الحذف وستبقى العمليات السابقة كما هي.`,
      { usageCount },
    );
  }
}

// ---------------------------------------------------------------- categories

export function createCategory(db: Database, input: CategoryCreate): Promise<ExpenseCategoryListItem> {
  return db.transaction(async (tx) => {
    await assertNameAvailable(tx, 'expense_categories', input.name, { effectiveStatus: input.status });
    const created = await ref.insertCategory(tx, input);
    return (await ref.getCategoryWithUsage(tx, created.id))!;
  });
}

export function updateCategory(db: Database, id: number, patch: CategoryUpdate): Promise<ExpenseCategoryListItem> {
  return db.transaction(async (tx) => {
    const existing = await ref.getCategory(tx, id);
    if (!existing) throw new NotFoundError('التصنيف غير موجود');
    assertSystemRowEditable(existing, patch, 'expense_categories');
    const name = patch.name ?? existing.name;
    const status = patch.status ?? existing.status;
    if (name !== existing.name || status !== existing.status) {
      await assertNameAvailable(tx, 'expense_categories', name, { excludeId: id, effectiveStatus: status });
    }
    await ref.updateCategory(tx, id, patch);
    return (await ref.getCategoryWithUsage(tx, id))!;
  });
}

export function deleteCategory(db: Database, id: number): Promise<void> {
  return db.transaction(async (tx) => {
    const existing = await ref.getCategoryWithUsage(tx, id);
    if (!existing) throw new NotFoundError('التصنيف غير موجود');
    assertDeletable(existing, existing.usageCount, 'expense_categories');
    await ref.deleteCategory(tx, id);
  });
}

// ---------------------------------------------------------------- subcategories

/** Another subcategory of the same category already has this name. */
async function assertSubcategoryNameFree(q: Queryable, categoryId: number, name: string, excludeId?: number): Promise<void> {
  const conflict = await ref.findSubcategoryNameConflict(q, categoryId, name, excludeId);
  if (conflict) throw new FinancialRuleError('DUPLICATE', `يوجد تصنيف فرعي آخر بنفس الاسم: "${conflict.name}"`, { field: 'name', conflictId: conflict.id });
}

/** «تصنيف فرعي جديد»: under one of the account's categories (also a default one); returns the category with its subcategories. */
export function createSubcategory(db: Database, categoryId: number, input: SubcategoryCreate): Promise<ExpenseCategoryListItem> {
  return db.transaction(async (tx) => {
    const category = await ref.getCategory(tx, categoryId);
    if (!category) throw new NotFoundError('التصنيف غير موجود');
    if (category.status === 'archived') throw new FinancialRuleError('ARCHIVED_REFERENCE', `التصنيف "${category.name}" مؤرشف`);
    await assertSubcategoryNameFree(tx, categoryId, input.name);
    await ref.insertSubcategory(tx, categoryId, input);
    return (await ref.getCategoryWithUsage(tx, categoryId))!;
  });
}

export function updateSubcategory(db: Database, id: number, patch: SubcategoryUpdate): Promise<ExpenseCategoryListItem> {
  return db.transaction(async (tx) => {
    const existing = await ref.getSubcategory(tx, id);
    if (!existing) throw new NotFoundError('التصنيف الفرعي غير موجود');
    if (patch.name !== undefined) await assertSubcategoryNameFree(tx, existing.categoryId, patch.name, id);
    await ref.updateSubcategory(tx, id, patch);
    return (await ref.getCategoryWithUsage(tx, existing.categoryId))!;
  });
}

/** Deleting a subcategory keeps its expenses in the category. */
export function deleteSubcategory(db: Database, id: number): Promise<ExpenseCategoryListItem> {
  return db.transaction(async (tx) => {
    const existing = await ref.getSubcategory(tx, id);
    if (!existing) throw new NotFoundError('التصنيف الفرعي غير موجود');
    await ref.deleteSubcategory(tx, id);
    return (await ref.getCategoryWithUsage(tx, existing.categoryId))!;
  });
}

// ---------------------------------------------------------------- income sources

export function createIncomeSource(db: Database, input: IncomeSourceCreate): Promise<IncomeSourceListItem> {
  return db.transaction(async (tx) => {
    await assertNameAvailable(tx, 'income_sources', input.name, { effectiveStatus: input.status });
    const created = await ref.insertIncomeSource(tx, input);
    return (await ref.getIncomeSourceWithUsage(tx, created.id))!;
  });
}

export function updateIncomeSource(db: Database, id: number, patch: IncomeSourceUpdate): Promise<IncomeSourceListItem> {
  return db.transaction(async (tx) => {
    const existing = await ref.getIncomeSource(tx, id);
    if (!existing) throw new NotFoundError('مصدر الدخل غير موجود');
    assertSystemRowEditable(existing, patch, 'income_sources');
    const name = patch.name ?? existing.name;
    const status = patch.status ?? existing.status;
    if (name !== existing.name || status !== existing.status) {
      await assertNameAvailable(tx, 'income_sources', name, { excludeId: id, effectiveStatus: status });
    }
    await ref.updateIncomeSource(tx, id, patch);
    return (await ref.getIncomeSourceWithUsage(tx, id))!;
  });
}

export function deleteIncomeSource(db: Database, id: number): Promise<void> {
  return db.transaction(async (tx) => {
    const existing = await ref.getIncomeSourceWithUsage(tx, id);
    if (!existing) throw new NotFoundError('مصدر الدخل غير موجود');
    assertDeletable(existing, existing.usageCount, 'income_sources');
    await ref.deleteIncomeSource(tx, id);
  });
}
