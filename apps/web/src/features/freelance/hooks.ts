import type { FreelanceClient, FreelanceClientDeletion, FreelanceClientDetail, FreelanceObligation, FreelanceObligationDetail, FreelanceOverview, FreelanceProjectDetail, FreelanceProjectSummary, FreelanceTag } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

export const FREELANCE_KEY = 'freelance';

export const useFreelanceOverview = () => useQuery({ queryKey: [FREELANCE_KEY, 'overview'], queryFn: () => api.get<FreelanceOverview>('/freelance/overview') });
export const useFreelanceTags = () => useQuery({ queryKey: [FREELANCE_KEY, 'tags'], queryFn: () => api.get<FreelanceTag[]>('/freelance/tags') });
export const useFreelanceClients = () => useQuery({ queryKey: [FREELANCE_KEY, 'clients'], queryFn: () => api.get<FreelanceClient[]>('/freelance/clients') });
export const useFreelanceClient = (id: number) => useQuery({ queryKey: [FREELANCE_KEY, 'client', id], queryFn: () => api.get<FreelanceClientDetail>(`/freelance/clients/${id}`) });
/** What deleting the client would remove (asked only while the confirmation is open). */
export const useFreelanceClientDeletion = (id: number, enabled: boolean) =>
  useQuery({ queryKey: [FREELANCE_KEY, 'client', id, 'deletion'], queryFn: () => api.get<FreelanceClientDeletion>(`/freelance/clients/${id}/deletion`), enabled, staleTime: 0 });
export const useFreelanceProjects = () => useQuery({ queryKey: [FREELANCE_KEY, 'projects'], queryFn: () => api.get<FreelanceProjectSummary[]>('/freelance/projects') });
export const useFreelanceProject = (id: number) => useQuery({ queryKey: [FREELANCE_KEY, 'project', id], queryFn: () => api.get<FreelanceProjectDetail>(`/freelance/projects/${id}`) });
export const useFreelanceObligations = () => useQuery({ queryKey: [FREELANCE_KEY, 'obligations'], queryFn: () => api.get<FreelanceObligation[]>('/freelance/obligations') });
export const useFreelanceObligation = (id: number | null) =>
  useQuery({ queryKey: [FREELANCE_KEY, 'obligation', id], queryFn: () => api.get<FreelanceObligationDetail>(`/freelance/obligations/${id}`), enabled: id !== null });

/**
 * Freelance changes. A wallet receipt (or its reversal) changes a wallet and
 * the income reports, so every financial view is refreshed.
 */
export function useFreelanceMutations() {
  const qc = useQueryClient();
  const invalidate = () => qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'auth' && q.queryKey[0] !== 'config' });
  const useM = <B, R>(fn: (b: B) => Promise<R>) => useMutation({ mutationFn: fn, onSuccess: invalidate });
  return {
    createTag: useM((body: unknown) => api.post<FreelanceTag[]>('/freelance/tags', body)),
    updateTag: useM(({ id, body }: { id: number; body: unknown }) => api.put<FreelanceTag[]>(`/freelance/tags/${id}`, body)),
    deleteTag: useM((id: number) => api.delete<FreelanceTag[]>(`/freelance/tags/${id}`)),
    createClient: useM((body: unknown) => api.post<FreelanceClientDetail>('/freelance/clients', body)),
    updateClient: useM(({ id, body }: { id: number; body: unknown }) => api.put<FreelanceClientDetail>(`/freelance/clients/${id}`, body)),
    deleteClient: useM((id: number) => api.delete<FreelanceClientDeletion>(`/freelance/clients/${id}`)),
    archiveClient: useM(({ id, archived }: { id: number; archived: boolean }) => api.post<FreelanceClientDetail>(`/freelance/clients/${id}/${archived ? 'archive' : 'restore'}`, {})),
    createProject: useM((body: unknown) => api.post<FreelanceProjectDetail>('/freelance/projects', body)),
    updateProject: useM(({ id, body }: { id: number; body: unknown }) => api.put<FreelanceProjectDetail>(`/freelance/projects/${id}`, body)),
    archiveProject: useM(({ id, archived }: { id: number; archived: boolean }) => api.post<FreelanceProjectDetail>(`/freelance/projects/${id}/${archived ? 'archive' : 'restore'}`, {})),
    addStage: useM(({ projectId, body }: { projectId: number; body: unknown }) => api.post<FreelanceProjectDetail>(`/freelance/projects/${projectId}/stages`, body)),
    updateStage: useM(({ id, body }: { id: number; body: unknown }) => api.put<FreelanceProjectDetail>(`/freelance/stages/${id}`, body)),
    reorderStages: useM(({ projectId, stageIds }: { projectId: number; stageIds: number[] }) => api.put<FreelanceProjectDetail>(`/freelance/projects/${projectId}/stages/order`, { stageIds })),
    addObligation: useM(({ projectId, body }: { projectId: number; body: unknown }) => api.post<FreelanceProjectDetail>(`/freelance/projects/${projectId}/obligations`, body)),
    updateObligation: useM(({ id, body }: { id: number; body: unknown }) => api.put<FreelanceProjectDetail>(`/freelance/obligations/${id}`, body)),
    cancelObligation: useM(({ id, reason }: { id: number; reason: string }) => api.post<FreelanceProjectDetail>(`/freelance/obligations/${id}/cancel`, { reason })),
    reopenObligation: useM((id: number) => api.post<FreelanceProjectDetail>(`/freelance/obligations/${id}/reopen`, {})),
    recordReceipt: useM(({ projectId, body }: { projectId: number; body: unknown }) => api.post<FreelanceProjectDetail>(`/freelance/projects/${projectId}/receipts`, body)),
    reverseReceipt: useM(({ id, reason }: { id: number; reason: string }) => api.post<FreelanceProjectDetail>(`/freelance/receipts/${id}/reverse`, { reason })),
  };
}
