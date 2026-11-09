/**
 * Settings → الحساب → "ويدجت الإضافة السريعة": link this phone's home-screen
 * widget (in the Android / iOS app), and see / unlink every linked phone
 * (from anywhere, also the PWA).
 */
import type { DeviceLinkResult, LinkedDevice } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CirclePlus, Link2Off, Smartphone } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Badge, Card, CardHeader } from '../../components/ui/Card';
import { ErrorState, SkeletonList } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError, api } from '../../lib/api';
import { formatTimestamp } from '../../lib/format';
import { nativePlatform, widget, widgetAvailable } from '../../native/widget';
import { t } from '@pfm/shared';

const DEVICES_KEY = ['account', 'devices'] as const;
const errorText = (err: unknown) => (err instanceof ApiError || err instanceof Error ? err.message : t('حدث خطأ غير متوقع، حاول مرة أخرى'));

export function WidgetCard() {
  const toast = useToast();
  const qc = useQueryClient();
  const native = widgetAvailable();
  const platform = nativePlatform();
  const devices = useQuery({ queryKey: DEVICES_KEY, queryFn: () => api.get<LinkedDevice[]>('/account/devices') });
  const status = useQuery({ queryKey: ['widget', 'status'], queryFn: () => widget.status(), enabled: native });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: DEVICES_KEY });
    void qc.invalidateQueries({ queryKey: ['widget', 'status'] });
  };

  const link = useMutation({
    mutationFn: async () => {
      // A phone already linked is unlinked first (its old token is revoked), so one phone holds one token.
      const previous = await widget.unlink().catch(() => ({ deviceId: null }));
      if (previous.deviceId) await api.delete(`/account/devices/${previous.deviceId}`).catch(() => undefined);
      const name = platform === 'ios' ? 'iPhone' : t('هاتف أندرويد');
      const res = await api.post<DeviceLinkResult>('/account/devices', { name, platform });
      try {
        await widget.link(res.token, res.device.id);
      } catch (err) {
        // The phone could not keep the token: revoke it at once rather than leave it valid and unused.
        await api.delete(`/account/devices/${res.device.id}`).catch(() => undefined);
        throw err;
      }
    },
    onSuccess: () => {
      toast.success(t('تم ربط الويدجت بهذا الهاتف'));
      refresh();
    },
    onError: (err) => toast.error(errorText(err)),
  });
  const unlinkHere = useMutation({
    mutationFn: async () => {
      const { deviceId } = await widget.unlink();
      if (deviceId) await api.delete(`/account/devices/${deviceId}`).catch(() => undefined);
    },
    onSuccess: () => {
      toast.success(t('تم إلغاء ربط الويدجت'));
      refresh();
    },
    onError: (err) => toast.error(errorText(err)),
  });
  const pin = useMutation({
    mutationFn: () => widget.pin(),
    onSuccess: (res) => {
      if (!res.requested) toast.success(t('أضف الويدجت من قائمة الويدجت في الشاشة الرئيسية'));
    },
    onError: (err) => toast.error(errorText(err)),
  });
  const revoke = useMutation({
    mutationFn: (id: number) => api.delete(`/account/devices/${id}`),
    onSuccess: () => {
      toast.success(t('تم إلغاء ربط الجهاز'));
      refresh();
    },
    onError: (err) => toast.error(errorText(err)),
  });

  return (
    <Card>
      <CardHeader
        title={t('ويدجت الإضافة السريعة')}
        subtitle={t('زر + على الشاشة الرئيسية لهاتفك لتسجيل مصروف أو دخل بدون فتح التطبيق')}
        icon={<CirclePlus className="size-4" />}
      />
      <div className="flex flex-col gap-4 p-5">
        {native ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {status.data?.linked
                ? t('الويدجت مربوط بحسابك على هذا الهاتف. أضفه من قائمة الويدجت في الشاشة الرئيسية.')
                : t('اربط الويدجت ثم أضفه من قائمة الويدجت في الشاشة الرئيسية. يحتاج الحفظ إلى اتصال بالإنترنت.')}
            </p>
            {status.data?.linked ? (
              <div className="flex flex-wrap gap-2">
                {platform === 'android' && (
                  <Button icon={<CirclePlus className="size-4" />} loading={pin.isPending} onClick={() => pin.mutate()}>
                    {t('إضافة إلى الشاشة الرئيسية')}
                  </Button>
                )}
                <Button variant="secondary" icon={<Link2Off className="size-4" />} loading={unlinkHere.isPending} onClick={() => unlinkHere.mutate()}>
                  {t('إلغاء الربط')}
                </Button>
              </div>
            ) : (
              <Button icon={<Smartphone className="size-4" />} loading={link.isPending} onClick={() => link.mutate()}>
                {t('ربط الويدجت بهذا الهاتف')}
              </Button>
            )}
          </div>
        ) : (
          <p className="text-sm leading-7 text-slate-600 dark:text-slate-300">
            {t('الويدجت متاح في تطبيق «مالي» لأندرويد و iOS. افتح الإعدادات من التطبيق على هاتفك لربطه. هنا يمكنك رؤية الهواتف المربوطة وإلغاء ربطها.')}
          </p>
        )}
        {devices.isPending ? (
          <SkeletonList rows={2} className="-mx-5" />
        ) : devices.isError ? (
          <ErrorState message={errorText(devices.error)} onRetry={() => devices.refetch()} />
        ) : devices.data.length === 0 ? (
          <p className="text-xs text-slate-500">{t('لا توجد هواتف مربوطة.')}</p>
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800/80">
            {devices.data.map((d) => (
              <li key={d.id} className="flex items-center gap-3 py-3">
                <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                  <Smartphone className="size-4" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
                    <span className="truncate">{d.name}</span>
                    <Badge tone="neutral">{d.platform === 'ios' ? 'iOS' : 'Android'}</Badge>
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">{t('آخر استخدام {0}', [formatTimestamp(d.lastUsedAt)])}</p>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Link2Off className="size-4" />}
                  loading={revoke.isPending && revoke.variables === d.id}
                  disabled={revoke.isPending}
                  onClick={() => revoke.mutate(d.id)}
                  aria-label={t('إلغاء ربط {0}', [d.name])}
                >
                  {t('إلغاء الربط')}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}
