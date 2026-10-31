import type { ConversionSetting, ExchangeRateEntry } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

/** The account's currency, the currencies its wallets and cards may use, and those in use. */
export interface AccountCurrencies {
  account: string;
  available: string[];
  inUse: string[];
}

export function useCurrencies() {
  return useQuery({ queryKey: ['currencies'], queryFn: () => api.get<AccountCurrencies>('/currencies'), staleTime: 60_000 });
}

/** The saved exchange rates (Settings → Exchange rates), newest first within each pair. */
export function useExchangeRates() {
  return useQuery({ queryKey: ['exchange-rates'], queryFn: () => api.get<ExchangeRateEntry[]>('/exchange-rates') });
}

/** A rate change never touches a recorded transfer (it keeps its own rate); only the history and the pickers refresh. */
export function useExchangeRateMutations() {
  const qc = useQueryClient();
  const invalidate = () => qc.invalidateQueries({ queryKey: ['exchange-rates'] });
  return {
    create: useMutation({ mutationFn: (body: unknown) => api.post<ExchangeRateEntry>('/exchange-rates', body), onSuccess: invalidate }),
    update: useMutation({ mutationFn: ({ id, patch }: { id: number; patch: unknown }) => api.patch<ExchangeRateEntry>(`/exchange-rates/${id}`, patch), onSuccess: invalidate }),
    remove: useMutation({ mutationFn: (id: number) => api.delete(`/exchange-rates/${id}`), onSuccess: invalidate }),
  };
}

/** Every wallet's and card's own conversion settings (a card's are on its wallet). */
export function useConversionSettings() {
  return useQuery({ queryKey: ['conversion-settings'], queryFn: () => api.get<ConversionSetting[]>('/conversion-settings') });
}

/** Replace one wallet's (or card's wallet's) settings: recorded transfers keep the rate and fee they applied. */
export function useSaveConversionSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ walletId, settings }: { walletId: number; settings: unknown[] }) => api.put<ConversionSetting[]>(`/wallets/${walletId}/conversion-settings`, { settings }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['conversion-settings'] }),
  });
}
