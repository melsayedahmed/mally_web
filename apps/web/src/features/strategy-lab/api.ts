/** Strategy Lab client: queries, mutations and the file preview upload. */
import type {
  ApiErrorBody,
  Experiment,
  ExperimentComparison,
  ExperimentRunInput,
  ExperimentSummary,
  ExperimentVerification,
  InsufficientDataDetail,
  PriceImportConfirm,
  PriceImportItem,
  PriceImportPreview,
  PriceImportPreviewQuery,
  PriceImportResult,
  PriceInstrument,
  PriceSource,
  PriceSourceInput,
  SeriesView,
  Strategy,
  StrategyInput,
} from '@pfm/shared';
import { t, translateText } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, UNAUTHORIZED_EVENT, api } from '../../lib/api';

const KEY = 'strategy-lab';
export const labKeys = {
  sources: [KEY, 'sources'] as const,
  instruments: [KEY, 'instruments'] as const,
  imports: [KEY, 'imports'] as const,
  strategies: [KEY, 'strategies'] as const,
  experiments: [KEY, 'experiments'] as const,
  experiment: (id: number) => [KEY, 'experiment', id] as const,
  series: (instrumentId: number, sourceId: number) => [KEY, 'series', instrumentId, sourceId] as const,
  compare: (ids: number[]) => [KEY, 'compare', ...ids] as const,
};

export const useSources = () => useQuery({ queryKey: labKeys.sources, queryFn: () => api.get<PriceSource[]>('/strategy-lab/sources') });
export const useInstruments = () => useQuery({ queryKey: labKeys.instruments, queryFn: () => api.get<PriceInstrument[]>('/strategy-lab/instruments') });
export const usePriceImports = () => useQuery({ queryKey: labKeys.imports, queryFn: () => api.get<PriceImportItem[]>('/strategy-lab/imports') });
export const useStrategies = () => useQuery({ queryKey: labKeys.strategies, queryFn: () => api.get<Strategy[]>('/strategy-lab/strategies') });
export const useExperiments = () => useQuery({ queryKey: labKeys.experiments, queryFn: () => api.get<ExperimentSummary[]>('/strategy-lab/experiments') });
export const useExperiment = (id: number | null) => useQuery({ queryKey: labKeys.experiment(id ?? 0), queryFn: () => api.get<Experiment>(`/strategy-lab/experiments/${id}`), enabled: id !== null });
export const useSeries = (instrumentId: number | null, sourceId: number | null) =>
  useQuery({ queryKey: labKeys.series(instrumentId ?? 0, sourceId ?? 0), queryFn: () => api.get<SeriesView>(`/strategy-lab/instruments/${instrumentId}/series`, { sourceId }), enabled: instrumentId !== null && sourceId !== null });
export const useComparison = (ids: number[]) =>
  useQuery({ queryKey: labKeys.compare(ids), queryFn: () => api.get<ExperimentComparison>('/strategy-lab/experiments/compare', { ids: ids.join(',') }), enabled: ids.length >= 2 });

/** Every Strategy Lab mutation refreshes the lab's lists (nothing outside the lab changes). */
export function useLabMutations() {
  const qc = useQueryClient();
  const onSuccess = () => qc.invalidateQueries({ queryKey: [KEY] });
  const useLab = <A, R>(fn: (a: A) => Promise<R>) => useMutation({ mutationFn: fn, onSuccess });
  return {
    createSource: useLab((v: PriceSourceInput) => api.post<PriceSource>('/strategy-lab/sources', v)),
    updateSource: useLab(({ id, ...v }: PriceSourceInput & { id: number; archived: boolean }) => api.put<PriceSource>(`/strategy-lab/sources/${id}`, v)),
    deleteSource: useLab((id: number) => api.delete(`/strategy-lab/sources/${id}`)),
    deleteInstrument: useLab((id: number) => api.delete(`/strategy-lab/instruments/${id}`)),
    confirmImport: useLab((v: PriceImportConfirm) => api.post<PriceImportResult>('/strategy-lab/imports', v)),
    undoImport: useLab((id: number) => api.post(`/strategy-lab/imports/${id}/undo`, {})),
    createStrategy: useLab((v: StrategyInput) => api.post<Strategy>('/strategy-lab/strategies', v)),
    updateStrategy: useLab(({ id, ...v }: StrategyInput & { id: number }) => api.put<Strategy>(`/strategy-lab/strategies/${id}`, v)),
    archiveStrategy: useLab(({ id, archived }: { id: number; archived: boolean }) => api.post<Strategy>(`/strategy-lab/strategies/${id}/archive`, { archived })),
    deleteStrategy: useLab((id: number) => api.delete(`/strategy-lab/strategies/${id}`)),
    runExperiment: useLab((v: ExperimentRunInput) => api.post<{ status: 'completed'; experiment: Experiment } | { status: 'insufficient_data'; detail: InsufficientDataDetail }>('/strategy-lab/experiments', v)),
    renameExperiment: useLab(({ id, name, notes }: { id: number; name: string | null; notes: string | null }) => api.patch<Experiment>(`/strategy-lab/experiments/${id}`, { name, notes })),
    deleteExperiment: useLab((id: number) => api.delete(`/strategy-lab/experiments/${id}`)),
    verifyExperiment: useMutation({ mutationFn: (id: number) => api.post<ExperimentVerification>(`/strategy-lab/experiments/${id}/verify`, {}) }),
  };
}

/** Sends the file's bytes for the preview (nothing is written). */
export async function previewPriceFile(file: File, query: PriceImportPreviewQuery): Promise<PriceImportPreview> {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== null && v !== undefined) params.set(k, String(v));
  const res = await fetch(`/api/strategy-lab/imports/preview?${params}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file }).catch(() => null);
  if (!res) throw new ApiError(t('تعذر الاتصال بالخادم. حاول مرة أخرى بعد قليل.'), 0, 'NETWORK');
  const body = (await res.json().catch(() => null)) as ({ data: PriceImportPreview } & Partial<ApiErrorBody>) | null;
  if (res.ok && body?.data) return body.data;
  if (res.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  if (res.status === 413) throw new ApiError(t('حجم الملف أكبر من 5 ميجابايت'), 413, 'VALIDATION_ERROR');
  throw new ApiError(body?.error?.message ? translateText(body.error.message) : t('حدث خطأ غير متوقع'), res.status, body?.error?.code ?? 'UNKNOWN', body?.error?.fields);
}

/** The file as base64 for the confirm step (the server reads it again). */
export async function fileBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export const newRequestId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `r-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
