/**
 * Settings → الإشعارات → "هذا الجهاز": install the app, and turn device
 * notifications on or off. Every state is described as it really is: not
 * supported, not enabled on the server, permission blocked, on, off.
 */
import type { PushConfig } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellOff, BellRing, Download, Smartphone } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Badge, Card, CardHeader } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { useToast } from '../../components/ui/Toast';
import { ApiError, api } from '../../lib/api';
import { installState, isStandalone } from '../../pwa/pwa';
import { currentSubscription, disablePush, enablePush, pushSupport } from '../../pwa/push';

const message = (err: unknown) => (err instanceof ApiError || err instanceof Error ? err.message : 'حدث خطأ غير متوقع');

function InstallRow() {
  const installable = useSyncExternalStore(installState.subscribe, () => installState.prompt() !== null);
  const installed = useSyncExternalStore(installState.subscribe, installState.installed) || isStandalone();
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-3">
      <div>
        <p className="text-sm font-semibold text-slate-900 dark:text-white">تطبيق «مالي» على هذا الجهاز</p>
        <p className="text-xs text-slate-500">
          {installed
            ? 'التطبيق مثبّت ويعمل كتطبيق مستقل.'
            : installable
              ? 'ثبّته ليفتح بسرعة من الشاشة الرئيسية بدون شريط المتصفح.'
              : 'من قائمة المتصفح اختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».'}
        </p>
      </div>
      {installed ? (
        <Badge tone="success">مثبّت</Badge>
      ) : (
        installable && (
          <Button size="sm" icon={<Download className="size-4" />} onClick={() => void installState.install()}>
            تثبيت
          </Button>
        )
      )}
    </div>
  );
}

function PushRow() {
  const toast = useToast();
  const qc = useQueryClient();
  const support = pushSupport();
  const config = useQuery({ queryKey: ['push', 'config'], queryFn: () => api.get<PushConfig>('/push/config') });
  const [subscribed, setSubscribed] = useState<boolean | null>(null);
  useEffect(() => {
    void currentSubscription().then((s) => setSubscribed(!!s));
  }, []);
  const blocked = typeof Notification !== 'undefined' && Notification.permission === 'denied';

  const turnOn = useMutation({
    mutationFn: () => enablePush(config.data!),
    onSuccess: (next) => {
      qc.setQueryData(['push', 'config'], next);
      setSubscribed(true);
      toast.success('تم تفعيل الإشعارات على هذا الجهاز');
    },
    onError: (err) => toast.error(message(err)),
  });
  const turnOff = useMutation({
    mutationFn: () => disablePush(),
    onSuccess: () => {
      setSubscribed(false);
      void qc.invalidateQueries({ queryKey: ['push', 'config'] });
      toast.success('تم إيقاف الإشعارات على هذا الجهاز');
    },
    onError: (err) => toast.error(message(err)),
  });
  const test = useMutation({
    mutationFn: () => api.post<{ sent: number }>('/push/test', {}),
    onSuccess: (r) => (r.sent ? toast.success('تم إرسال إشعار تجريبي') : toast.error('تعذر الوصول للجهاز، أعد تفعيل الإشعارات')),
    onError: (err) => toast.error(message(err)),
  });

  let state: string;
  let action: React.ReactNode = null;
  if (config.isPending || subscribed === null) state = 'جارٍ التحقق…';
  else if (!config.data?.enabled) state = 'إشعارات الجهاز غير مفعّلة على الخادم حالياً. ستصلك التنبيهات داخل التطبيق كالمعتاد.';
  else if (support === 'ios-needs-install') state = 'على iPhone وiPad تعمل الإشعارات بعد إضافة التطبيق إلى الشاشة الرئيسية وفتحه منها.';
  else if (support === 'unsupported') state = 'هذا المتصفح لا يدعم إشعارات الجهاز.';
  else if (blocked) state = 'الإشعارات محظورة لهذا الموقع في إعدادات المتصفح. اسمح بها ثم عُد هنا.';
  else if (subscribed) {
    state = 'مفعّلة: يصلك تنبيه عند وجود إشعارات جديدة (بدون مبالغ أو تفاصيل على شاشة القفل).';
    action = (
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" loading={test.isPending} onClick={() => test.mutate()}>
          إشعار تجريبي
        </Button>
        <Button size="sm" variant="ghost" icon={<BellOff className="size-4" />} loading={turnOff.isPending} onClick={() => turnOff.mutate()}>
          إيقاف
        </Button>
      </div>
    );
  } else {
    state = 'غير مفعّلة على هذا الجهاز.';
    action = (
      <Button size="sm" icon={<BellRing className="size-4" />} loading={turnOn.isPending} onClick={() => turnOn.mutate()}>
        تفعيل
      </Button>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-slate-900 dark:text-white">إشعارات الجهاز</p>
        <p className="text-xs leading-5 text-slate-500">{state}</p>
      </div>
      {action}
    </div>
  );
}

export function DeviceCard() {
  return (
    <Card className="max-w-3xl">
      <CardHeader title="هذا الجهاز" subtitle="التثبيت وإشعارات الجهاز — تُلغى تلقائياً عند تسجيل الخروج" icon={<Smartphone className="size-4" />} />
      <div className="divide-y divide-slate-100 px-5 dark:divide-slate-800/80">
        <InstallRow />
        <PushRow />
      </div>
    </Card>
  );
}
