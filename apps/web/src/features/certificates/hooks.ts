import type { CertificateDetail, CertificatesOverview } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

export function useCertificates() {
  return useQuery({ queryKey: ['certificates', 'overview'], queryFn: () => api.get<CertificatesOverview>('/certificates') });
}

export function useCertificate(id: number | null) {
  return useQuery({
    queryKey: ['certificates', 'detail', id],
    queryFn: () => api.get<CertificateDetail>(`/certificates/${id}`),
    enabled: id !== null,
  });
}

/** Received returns are income and funding/redemption move wallets: refresh those too. */
export function useCertificateMutations() {
  const qc = useQueryClient();
  const invalidate = () =>
    Promise.all(['certificates', 'income', 'income-plans', 'wallets', 'dashboard', 'calendar', 'zakat', 'reports'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  return {
    create: useMutation({ mutationFn: (body: unknown) => api.post<CertificateDetail>('/certificates', body), onSuccess: invalidate }),
    update: useMutation({
      mutationFn: ({ id, patch }: { id: number; patch: unknown }) => api.patch<CertificateDetail>(`/certificates/${id}`, patch),
      onSuccess: invalidate,
    }),
    remove: useMutation({ mutationFn: (id: number) => api.delete(`/certificates/${id}`), onSuccess: invalidate }),
    receive: useMutation({
      mutationFn: ({ id, returnId, body }: { id: number; returnId: number; body: unknown }) =>
        api.post<CertificateDetail>(`/certificates/${id}/returns/${returnId}/receive`, body),
      onSuccess: invalidate,
    }),
    unreceive: useMutation({
      mutationFn: ({ id, returnId }: { id: number; returnId: number }) => api.delete(`/certificates/${id}/returns/${returnId}/receive`),
      onSuccess: invalidate,
    }),
    redeem: useMutation({
      mutationFn: ({ id, body }: { id: number; body: unknown }) => api.post<CertificateDetail>(`/certificates/${id}/redeem`, body),
      onSuccess: invalidate,
    }),
    unredeem: useMutation({ mutationFn: (id: number) => api.delete(`/certificates/${id}/redeem`), onSuccess: invalidate }),
    addRateChange: useMutation({
      mutationFn: ({ id, body }: { id: number; body: unknown }) => api.post<CertificateDetail>(`/certificates/${id}/rate-changes`, body),
      onSuccess: invalidate,
    }),
    removeRateChange: useMutation({
      mutationFn: ({ id, changeId }: { id: number; changeId: number }) => api.delete(`/certificates/${id}/rate-changes/${changeId}`),
      onSuccess: invalidate,
    }),
  };
}
