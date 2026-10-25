import type { SupportActionResult, SupportAuditEntry, SupportExecuteInput, SupportIssue, SupportPreview, SupportPreviewInput, SupportSection, SupportSectionPage } from '@pfm/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

const base = (userId: number) => `/admin/support/users/${userId}`;
const key = (userId: number) => ['admin', 'support', userId] as const;

export const useSupportSection = (userId: number, section: SupportSection, page: number) =>
  useQuery({
    queryKey: [...key(userId), 'section', section, page],
    queryFn: () => api.get<SupportSectionPage>(`${base(userId)}/sections/${section}`, { page }),
    placeholderData: keepPreviousData,
  });

export const useSupportDiagnostics = (userId: number) =>
  useQuery({ queryKey: [...key(userId), 'diagnostics'], queryFn: () => api.get<SupportIssue[]>(`${base(userId)}/diagnostics`) });

export const useSupportAudit = (userId: number) =>
  useQuery({ queryKey: [...key(userId), 'audit'], queryFn: () => api.get<SupportAuditEntry[]>(`${base(userId)}/audit`, { limit: 50 }) });

/** A dry run on the server: what the action would do and whether the app's rules allow it (never cached). */
export const useSupportPreview = (userId: number, input: SupportPreviewInput | null) =>
  useQuery({
    queryKey: [...key(userId), 'preview', input],
    queryFn: () => api.post<SupportPreview>(`${base(userId)}/preview`, input),
    enabled: input !== null,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

export function useSupportExecute(userId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: SupportExecuteInput) => api.post<SupportActionResult>(`${base(userId)}/actions`, input),
    // Success or failure, both are audited and the record may have changed: everything about this account is reloaded.
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: key(userId) }), qc.invalidateQueries({ queryKey: ['admin', 'user', userId] })]),
  });
}
