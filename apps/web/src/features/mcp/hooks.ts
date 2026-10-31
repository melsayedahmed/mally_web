import type { McpAuthorizeInfo, McpConnection, McpStatus, McpTokenCreated } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

/** The MCP server's status for this account: Pro, the endpoint and the connected clients. */
export function useMcpStatus() {
  return useQuery({ queryKey: ['mcp'], queryFn: () => api.get<McpStatus>('/account/mcp') });
}

export function useMcpMutations() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ['mcp'] });
  return {
    createToken: useMutation({ mutationFn: (body: unknown) => api.post<McpTokenCreated>('/account/mcp/tokens', body), onSuccess: refresh }),
    setWrite: useMutation({ mutationFn: ({ id, canWrite }: { id: number; canWrite: boolean }) => api.patch<McpConnection>(`/account/mcp/connections/${id}`, { canWrite }), onSuccess: refresh }),
    revoke: useMutation({ mutationFn: (id: number) => api.delete(`/account/mcp/connections/${id}`), onSuccess: refresh }),
    revokeAll: useMutation({ mutationFn: () => api.delete('/account/mcp/connections'), onSuccess: refresh }),
  };
}

/** What the consent page shows about an AI client's request (the raw query string of /oauth/authorize). */
export function useAuthorizeInfo(search: string) {
  return useQuery({ queryKey: ['oauth-authorize', search], queryFn: () => api.get<McpAuthorizeInfo>(`/oauth/authorize/info${search}`), retry: false });
}
