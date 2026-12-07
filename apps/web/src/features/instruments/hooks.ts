import type { PaymentInstrument } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

/** Every payment instrument of the account (archived ones too: records made with them still name them). */
export function useInstruments() {
  return useQuery({
    queryKey: ['instruments'],
    queryFn: () => api.get<PaymentInstrument[]>('/instruments', { status: 'all' }),
  });
}

/**
 * Add, edit, relink, archive or remove an instrument. No balance or figure depends on instruments; the lists and
 * statements that show their names are refreshed so a rename shows everywhere.
 */
export function useInstrumentMutations() {
  const qc = useQueryClient();
  const invalidate = () => Promise.all(['instruments', 'income', 'expenses', 'transfers', 'wallets'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  return {
    create: useMutation({ mutationFn: (body: unknown) => api.post<PaymentInstrument>('/instruments', body), onSuccess: invalidate }),
    update: useMutation({
      mutationFn: ({ id, patch }: { id: number; patch: unknown }) => api.patch<PaymentInstrument>(`/instruments/${id}`, patch),
      onSuccess: invalidate,
    }),
    remove: useMutation({
      mutationFn: (id: number) => api.delete<{ deleted: boolean; instrument: PaymentInstrument | null }>(`/instruments/${id}`),
      onSuccess: invalidate,
    }),
  };
}
