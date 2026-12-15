import { BellRing } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Card, CardHeader } from '../../components/ui/Card';
import { ErrorState, SkeletonForm } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { useNotificationPreferences, useSaveNotificationPreferences } from '../notifications/hooks';
import { DEFAULT_PREFS, type Prefs, PreferencesForm } from '../notifications/PreferencesForm';
import { DeviceCard } from './DeviceCard';
import { UncleMoneyCard } from './UncleMoneyCard';
import { t } from '@pfm/shared';

/** Settings → الإشعارات. */
export function NotificationsSection() {
  const toast = useToast();
  const q = useNotificationPreferences();
  const save = useSaveNotificationPreferences();
  const [value, setValue] = useState<Prefs>(DEFAULT_PREFS);

  useEffect(() => {
    if (q.data) {
      const { channels: _channels, ...prefs } = q.data;
      setValue(prefs);
    }
  }, [q.data]);

  return (
    <div className="flex flex-col gap-6">
      <Card className="max-w-3xl">
        <CardHeader title={t('تفضيلات الإشعارات')} subtitle={t('اختر ما يصلك من تذكيرات وتنبيهات')} icon={<BellRing className="size-4" />} />
        <div className="p-5">
          {q.isPending ? (
            <SkeletonForm fields={0} toggles={5} />
          ) : q.isError ? (
            <ErrorState message={t('تعذر تحميل التفضيلات')} onRetry={() => q.refetch()} />
          ) : (
            <>
              <PreferencesForm value={value} onChange={setValue} emailAvailable={q.data.channels.email} pushAvailable={q.data.channels.push} />
              <Button
                className="mt-6"
                loading={save.isPending}
                onClick={() =>
                  save.mutate(value, {
                    onSuccess: () => toast.success(t('تم حفظ تفضيلات الإشعارات')),
                    onError: () => toast.error(t('تعذر الحفظ، حاول مرة أخرى')),
                  })
                }
              >
                {t('حفظ التفضيلات')}
              </Button>
            </>
          )}
        </div>
      </Card>
      <UncleMoneyCard />
      <DeviceCard />
    </div>
  );
}
