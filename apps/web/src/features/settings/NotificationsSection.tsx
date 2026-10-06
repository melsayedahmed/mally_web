import { BellRing } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Card, CardHeader } from '../../components/ui/Card';
import { ErrorState, Spinner } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { useNotificationPreferences, useSaveNotificationPreferences } from '../notifications/hooks';
import { DEFAULT_PREFS, type Prefs, PreferencesForm } from '../notifications/PreferencesForm';
import { DeviceCard } from './DeviceCard';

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
        <CardHeader title="تفضيلات الإشعارات" subtitle="اختر ما يصلك من تذكيرات وتنبيهات" icon={<BellRing className="size-4" />} />
        <div className="p-5">
          {q.isPending ? (
            <Spinner />
          ) : q.isError ? (
            <ErrorState message="تعذر تحميل التفضيلات" onRetry={() => q.refetch()} />
          ) : (
            <>
              <PreferencesForm value={value} onChange={setValue} emailAvailable={q.data.channels.email} pushAvailable={q.data.channels.push} />
              <Button
                className="mt-6"
                loading={save.isPending}
                onClick={() =>
                  save.mutate(value, {
                    onSuccess: () => toast.success('تم حفظ تفضيلات الإشعارات'),
                    onError: () => toast.error('تعذر الحفظ، حاول مرة أخرى'),
                  })
                }
              >
                حفظ التفضيلات
              </Button>
            </>
          )}
        </div>
      </Card>
      <DeviceCard />
    </div>
  );
}
