import type { MonthlyObligations, PaydayForecast } from '@pfm/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';

export type PaydayResponse = PaydayForecast & { obligations: MonthlyObligations };

/** Next payday forecast (server computes it from today's Cairo date). */
export function usePayday() {
  return useQuery({
    // Income-plan and association changes invalidate this key.
    queryKey: ['payday'],
    queryFn: () => api.get<PaydayResponse>('/payday'),
  });
}
