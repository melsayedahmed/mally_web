import type {
  Paged,
  AdminPaymentRequest,
  BillingSettings,
  BillingSettingsInput,
  BillingStats,
  Coupon,
  CouponInput,
  CouponRedemption,
  MyBilling,
  PaymentRequest,
  PaymentRequestInput,
  PaymentRequestStatus,
  PlanPeriod,
  Quote,
  Subscriber,
} from '@pfm/shared';
import { t, translateText } from '@pfm/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '../../lib/api';

const MINE = ['billing'] as const;
const ADMIN = ['admin', 'billing'] as const;

/** The account's plan, limits, usage, prices, payment methods and requests. */
export const useMyBilling = () => useQuery({ queryKey: MINE, queryFn: () => api.get<MyBilling>('/billing') });

export function useBillingActions() {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: MINE });
  return {
    quote: useMutation({ mutationFn: (body: { billingPeriod: string; couponCode?: string | null }) => api.post<Quote>('/billing/quote', body) }),
    trial: useMutation({ mutationFn: () => api.post('/billing/trial', {}), onSuccess: () => qc.invalidateQueries() }),
    cancel: useMutation({ mutationFn: (id: number) => api.post<PaymentRequest>(`/billing/requests/${id}/cancel`, {}), onSuccess: refresh }),
  };
}

/**
 * Submit a payment request with its proof, reporting upload progress (0–1).
 * XMLHttpRequest rather than fetch: fetch reports no upload progress.
 */
export function submitPaymentRequest(body: PaymentRequestInput, onProgress: (p: number) => void): Promise<PaymentRequest> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/billing/requests');
    xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onerror = () => reject(new ApiError(t('تعذر الاتصال بالخادم'), 0, 'UNKNOWN'));
    xhr.onload = () => {
      const json = (() => {
        try {
          return JSON.parse(xhr.responseText);
        } catch {
          return null;
        }
      })();
      if (xhr.status >= 200 && xhr.status < 300 && json) return resolve(json.data as PaymentRequest);
      const err = json?.error;
      const fields = err?.fields ? Object.fromEntries(Object.entries(err.fields as Record<string, string>).map(([k, v]) => [k, translateText(v)])) : undefined;
      reject(new ApiError(err?.message ? translateText(err.message) : t('حدث خطأ غير متوقع'), xhr.status, err?.code ?? 'UNKNOWN', fields, err?.rule));
    };
    xhr.send(JSON.stringify(body));
  });
}

/** A private payment proof, opened in a new tab from memory (it never has a public address). */
export async function openProof(path: string): Promise<void> {
  const tab = window.open('', '_blank');
  const res = await fetch(`/api${path}`, { credentials: 'include' });
  if (!res.ok) {
    tab?.close();
    throw new ApiError(t('تعذر فتح الإثبات'), res.status, 'UNKNOWN');
  }
  const url = URL.createObjectURL(await res.blob());
  if (tab) tab.location.href = url;
  else window.location.assign(url);
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** A file as base64 (without the data: prefix). */
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

// ---------------------------------------------------------------- administration

export const useBillingStats = () => useQuery({ queryKey: [...ADMIN, 'stats'], queryFn: () => api.get<BillingStats>('/admin/billing/stats') });
export const useBillingSettings = () => useQuery({ queryKey: [...ADMIN, 'settings'], queryFn: () => api.get<BillingSettings>('/admin/billing/settings') });
export const usePaymentRequests = (status: PaymentRequestStatus | 'all', page = 1, pageSize = 25) =>
  useQuery({
    queryKey: [...ADMIN, 'requests', status, page, pageSize],
    queryFn: () => api.get<Paged<AdminPaymentRequest>>('/admin/billing/requests', { status: status === 'all' ? undefined : status, page, pageSize }),
    placeholderData: keepPreviousData,
  });
export const useCoupons = () => useQuery({ queryKey: [...ADMIN, 'coupons'], queryFn: () => api.get<Coupon[]>('/admin/billing/coupons') });
export const useCouponUsage = (id: number | null) =>
  useQuery({ queryKey: [...ADMIN, 'coupon-usage', id], queryFn: () => api.get<CouponRedemption[]>(`/admin/billing/coupons/${id}/usage`), enabled: id !== null });
export const useSubscribers = (search: string, page = 1, pageSize = 25) =>
  useQuery({
    queryKey: [...ADMIN, 'subscribers', search, page, pageSize],
    queryFn: () => api.get<Paged<Subscriber>>('/admin/billing/subscribers', { search: search || undefined, page, pageSize }),
    placeholderData: keepPreviousData,
  });
export const useSubscriberPeriods = (userId: number | null) =>
  useQuery({ queryKey: [...ADMIN, 'periods', userId], queryFn: () => api.get<PlanPeriod[]>(`/admin/billing/subscribers/${userId}`), enabled: userId !== null });

/** An administrator action: on success the whole billing area refreshes. */
function useAdminMutation<A>(fn: (a: A) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: ADMIN }) });
}

export function useBillingAdmin() {
  return {
    saveSettings: useAdminMutation((s: BillingSettingsInput) => api.put('/admin/billing/settings', s)),
    approve: useAdminMutation((id: number) => api.post(`/admin/billing/requests/${id}/approve`, {})),
    reject: useAdminMutation(({ id, reason }: { id: number; reason: string }) => api.post(`/admin/billing/requests/${id}/reject`, { reason })),
    createCoupon: useAdminMutation((c: CouponInput) => api.post('/admin/billing/coupons', c)),
    editCoupon: useAdminMutation(({ id, patch }: { id: number; patch: Partial<CouponInput> }) => api.patch(`/admin/billing/coupons/${id}`, patch)),
    grant: useAdminMutation(({ userId, days, note }: { userId: number; days: number; note?: string }) => api.post(`/admin/billing/subscribers/${userId}/grant`, { days, note })),
    resetRevenue: useAdminMutation(() => api.post<BillingStats>('/admin/billing/revenue/reset', {})),
    end: useAdminMutation(({ userId, action, note }: { userId: number; action: 'cancel' | 'revoke'; note?: string }) => api.post(`/admin/billing/subscribers/${userId}/${action}`, { note })),
  };
}
