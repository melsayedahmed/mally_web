/** An expense shows its subcategory after its category («أكل · غدا»); without one, the category alone; income is unchanged. */
import { describe, expect, it } from 'vitest';
import { type TxRow, refOf } from '../src/features/transactions/config';

const expense = (subcategoryName: string | null) =>
  ({ categoryId: 3, categoryName: 'أكل', categoryColor: '#16a34a', subcategoryId: subcategoryName ? 9 : null, subcategoryName }) as unknown as TxRow;

describe('subcategory label', () => {
  it('category · subcategory, or the category alone', () => {
    expect(refOf(expense('غدا'))).toEqual({ id: 3, name: 'أكل', label: 'أكل · غدا', color: '#16a34a' });
    expect(refOf(expense(null))).toMatchObject({ name: 'أكل', label: 'أكل' });
  });

  it('income keeps its source as before', () => {
    const income = { incomeSourceId: 2, incomeSourceName: 'مرتب' } as unknown as TxRow;
    expect(refOf(income)).toEqual({ id: 2, name: 'مرتب', label: 'مرتب', color: null });
  });
});
