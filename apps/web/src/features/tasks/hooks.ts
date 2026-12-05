import type { CalendarTask, TaskLinkType, TaskListResponse, TaskView } from '@pfm/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';

export function useTasks(view: TaskView) {
  return useQuery({ queryKey: ['tasks', 'list', view], queryFn: () => api.get<TaskListResponse>('/tasks', { view }), placeholderData: keepPreviousData });
}

export function useTask(id: number | null) {
  return useQuery({ queryKey: ['tasks', 'one', id], queryFn: () => api.get<CalendarTask>(`/tasks/${id}`), enabled: id !== null, retry: false });
}

/** The account's records a task may point to, of one kind. */
export function useTaskLinkOptions(type: TaskLinkType | '') {
  return useQuery({
    queryKey: ['tasks', 'link-options', type],
    queryFn: () => api.get<{ id: number; name: string }[]>('/tasks/link-options', { type }),
    enabled: type !== '',
    staleTime: 60_000,
  });
}

/** Tasks show in the calendar, so it refreshes too. */
function useInvalidate() {
  const qc = useQueryClient();
  return () => Promise.all(['tasks', 'calendar'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
}

function useTaskAction(verb: 'complete' | 'cancel' | 'reopen') {
  const onSuccess = useInvalidate();
  return useMutation({ mutationFn: (id: number) => api.post<CalendarTask>(`/tasks/${id}/${verb}`, {}), onSuccess });
}

export function useTaskMutations() {
  const onSuccess = useInvalidate();
  return {
    create: useMutation({ mutationFn: (body: unknown) => api.post<CalendarTask>('/tasks', body), onSuccess }),
    update: useMutation({ mutationFn: ({ id, patch }: { id: number; patch: unknown }) => api.patch<CalendarTask>(`/tasks/${id}`, patch), onSuccess }),
    complete: useTaskAction('complete'),
    cancel: useTaskAction('cancel'),
    reopen: useTaskAction('reopen'),
    remove: useMutation({ mutationFn: (id: number) => api.delete(`/tasks/${id}`), onSuccess }),
  };
}
