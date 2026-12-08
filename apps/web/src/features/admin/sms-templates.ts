import type { SmsTemplate, SmsTemplateCreateInput, SmsTemplatePreviewInput } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

/** Admin: bank message templates (platform reference data the phones read; never a user's records or messages). */
const KEY = ['admin', 'sms-templates'] as const;

export const useSmsTemplates = () => useQuery({ queryKey: KEY, queryFn: () => api.get<SmsTemplate[]>('/admin/sms-templates') });

export interface SmsTemplatePreview {
  template: string;
  reads: { amount: string; card: string | null; merchant: string | null } | null;
}

export function useSmsTemplateMutations() {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: KEY });
  return {
    preview: useMutation({ mutationFn: (body: SmsTemplatePreviewInput) => api.post<SmsTemplatePreview>('/admin/sms-templates/preview', body) }),
    create: useMutation({ mutationFn: (body: SmsTemplateCreateInput) => api.post<SmsTemplate>('/admin/sms-templates', body), onSuccess: done }),
    setActive: useMutation({ mutationFn: ({ id, active }: { id: number; active: boolean }) => api.patch<SmsTemplate>(`/admin/sms-templates/${id}`, { active }), onSuccess: done }),
    remove: useMutation({ mutationFn: (id: number) => api.delete(`/admin/sms-templates/${id}`), onSuccess: done }),
  };
}
