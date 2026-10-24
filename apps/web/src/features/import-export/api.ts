/**
 * Import / export client. Files are processed on the server: uploads send
 * the file's bytes (with upload progress), downloads stream the generated
 * file (with download progress) and save it with the server's file name.
 */
import type { ApiErrorBody, ImportAnalysis, ImportBatchItem, ImportCommitRequest, ImportPreview, ImportPreviewRequest, ImportResult } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, UNAUTHORIZED_EVENT, api } from '../../lib/api';
import { t } from '@pfm/shared';

export const importKeys = { history: ['imports', 'history'] as const };

function toApiError(status: number, body: Partial<ApiErrorBody> | null): ApiError {
  const err = body?.error;
  if (status === 401 && err?.code === 'UNAUTHORIZED') window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  if (status === 413) return new ApiError(t('حجم الملف أكبر من الحد المسموح (4 ميجابايت)'), 413, 'VALIDATION_ERROR');
  return new ApiError(err?.message ?? t('حدث خطأ غير متوقع'), status, err?.code ?? 'UNKNOWN', err?.fields, err?.rule);
}

/** Upload a file for analysis; `onProgress` receives 0–100. */
export function analyzeFile(file: File, onProgress: (percent: number) => void): Promise<ImportAnalysis> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/imports/analyze?fileName=${encodeURIComponent(file.name)}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      let body: ({ data: ImportAnalysis } & Partial<ApiErrorBody>) | null = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        body = null;
      }
      if (xhr.status >= 200 && xhr.status < 300 && body?.data) resolve(body.data);
      else reject(toApiError(xhr.status, body));
    };
    xhr.onerror = () => reject(new ApiError(t('تعذر الاتصال بالخادم. تحقق من الاتصال ثم حاول مرة أخرى.'), 0, 'NETWORK'));
    xhr.send(file);
  });
}

/** File name from Content-Disposition (UTF-8 form first). */
function fileNameOf(res: Response, fallback: string): string {
  const cd = res.headers.get('Content-Disposition') ?? '';
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(cd)?.[1];
  if (utf8) return decodeURIComponent(utf8);
  return /filename="([^"]+)"/i.exec(cd)?.[1] ?? fallback;
}

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Download a generated file. `onProgress` gets 0–100 once the size is known (null while generating). */
export async function downloadFile(
  path: string,
  { fallbackName = 'download', onProgress, body }: { fallbackName?: string; onProgress?: (p: number | null) => void; body?: unknown } = {},
): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    throw new ApiError(t('تعذر الاتصال بالخادم. تحقق من الاتصال ثم حاول مرة أخرى.'), 0, 'NETWORK');
  }
  if (!res.ok) throw toApiError(res.status, await res.json().catch(() => null));
  const total = Number(res.headers.get('Content-Length') ?? 0);
  const type = res.headers.get('Content-Type') ?? 'application/octet-stream';
  if (!res.body || !total || !onProgress) {
    save(new Blob([await res.arrayBuffer()], { type }), fileNameOf(res, fallbackName));
    return;
  }
  const reader = res.body.getReader();
  const parts: BlobPart[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    received += value.length;
    onProgress(Math.min(100, Math.round((received / total) * 100)));
  }
  save(new Blob(parts, { type }), fileNameOf(res, fallbackName));
}

export const useImportHistory = () => useQuery({ queryKey: importKeys.history, queryFn: () => api.get<ImportBatchItem[]>('/imports') });

export const usePreview = () => useMutation({ mutationFn: (body: ImportPreviewRequest) => api.post<ImportPreview>('/imports/preview', body) });

/** Import and undo change data everywhere in the app: refresh every screen's data. */
export function useCommitImport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ImportCommitRequest) => api.post<ImportResult>('/imports', body),
    onSuccess: () => qc.invalidateQueries(),
  });
}

export function useUndoImport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.post<ImportBatchItem>(`/imports/${id}/undo`, {}),
    onSuccess: () => qc.invalidateQueries(),
  });
}
