/** Zakat API shapes. */
import type { IsoDate } from '../dates';
import type { MoneyString } from '../money';
import type { ZakatReference, ZakatSettings, ZakatStatus } from './config';
import type { ZakatResult } from './engine';

/** A saved calculation: the full snapshot as computed then, plus what was paid against it since. */
export interface ZakatCalculationItem {
  id: number;
  createdAt: string;
  date: IsoDate;
  label: string | null;
  notes: string | null;
  status: ZakatStatus;
  /** Σ bases compared with the nisab, as saved. */
  base: MoneyString;
  estimatedZakat: MoneyString;
  calculatedAmount: MoneyString;
  /** Σ payments recorded against this calculation. */
  paid: MoneyString;
  /** estimatedZakat − paid (negative = recorded more than the estimate). */
  remaining: MoneyString;
  result: ZakatResult;
}

export interface ZakatPaymentItem {
  id: number;
  createdAt: string;
  updatedAt: string;
  date: IsoDate;
  amount: MoneyString;
  notes: string | null;
  calculationId: number | null;
  calculationDate: IsoDate | null;
  /** The expense this payment is also recorded as (so it is counted once), if linked. */
  expenseTransactionId: number | null;
  expense: { date: IsoDate; amount: MoneyString; description: string | null; categoryName: string } | null;
}

export interface ZakatOverview {
  settings: ZakatSettings;
  references: readonly ZakatReference[];
  referencesCheckedOn: IsoDate;
  /** Newest first, without their full snapshots (see GET /api/zakat/calculations/:id). */
  calculations: Omit<ZakatCalculationItem, 'result'>[];
  payments: ZakatPaymentItem[];
  totals: {
    /** Σ every payment recorded. */
    paid: MoneyString;
    /** Payments not linked to a calculation. */
    unlinkedPaid: MoneyString;
    latest: { calculationId: number; date: IsoDate; estimatedZakat: MoneyString; paid: MoneyString; remaining: MoneyString } | null;
  };
}
