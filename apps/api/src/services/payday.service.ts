/**
 * Payday planner. Uses the actual current date in the app timezone (or an
 * explicit date), the payday month's expected income from Income Planning and
 * the association installments due that month.
 */
import { type IsoDate, type MonthlyObligations, type PaydayForecast, buildPaydayForecast, nextPayday, today } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { getMonthlyObligations } from './associations.service';
import { planForMonth } from './income-plan.service';

export interface PaydayResponse extends PaydayForecast {
  /** The installments making up the association deduction. */
  obligations: MonthlyObligations;
}

export async function getPaydayForecast(q: Queryable, date?: IsoDate): Promise<PaydayResponse> {
  const todayDate = date ?? today();
  const { period } = nextPayday(todayDate);
  const [expected, obligations] = await Promise.all([planForMonth(q, period.year, period.month), getMonthlyObligations(q, period)]);
  return {
    ...buildPaydayForecast(todayDate, { expectedMonthlyIncome: expected, associationObligation: obligations.total }),
    obligations,
  };
}
