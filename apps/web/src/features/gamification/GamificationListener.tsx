/**
 * App-wide: the level-up screen (once per new level, acknowledged on the
 * server) and a quiet toast when XP is earned. Reads the same summary query
 * the widget uses; every successful mutation refreshes it.
 */
import { Sparkles } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import { Button, buttonClass } from '../../components/ui/Button';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import { useAckLevelUp, useGamification } from './hooks';
import { iconOf, n } from './ui';
import { JOURNEY_STAGES, stageForLevel } from '@pfm/shared';
import { t } from '@pfm/shared';

export function GamificationListener() {
  const q = useGamification();
  const ack = useAckLevelUp();
  const toast = useToast();
  const lastSeenId = useRef<number | null>(null);

  // XP toasts: only entries newer than what this tab has already seen (none on first load).
  useEffect(() => {
    const items = q.data?.recentXp;
    if (!items) return;
    const newest = items[0]?.id ?? 0;
    if (lastSeenId.current === null) {
      lastSeenId.current = newest;
      return;
    }
    const fresh = items.filter((e) => e.id > lastSeenId.current!);
    lastSeenId.current = Math.max(lastSeenId.current, newest);
    if (fresh.length === 1) toast.success(t('+{0} نقطة خبرة — {1}', [n(fresh[0]!.xp), fresh[0]!.label]));
    else if (fresh.length > 1) toast.success(t('+{0} نقطة خبرة ({1} مكافآت)', [n(fresh.reduce((s, e) => s + e.xp, 0)), fresh.length]));
  }, [q.data?.recentXp, toast]);

  const up = q.data?.pendingLevelUp;
  if (!up) return null;
  const stage = stageForLevel(up.level);
  const Icon = iconOf(stage.icon);
  const newStage = JOURNEY_STAGES.some((s) => s.fromLevel === up.level);
  return (
    <Modal open onClose={() => ack.mutate()} title={t('مستوى جديد')} size="sm" busy={ack.isPending}>
      <div className="flex flex-col items-center gap-3 py-2 text-center">
        <div className="relative">
          <span className="absolute inset-0 animate-ping rounded-full bg-brand-400/20 [animation-iteration-count:2]" aria-hidden />
          <span className="relative grid size-20 place-items-center rounded-full bg-gradient-to-br from-brand-500 to-brand-700 text-white shadow-raised">
            <Icon className="size-9" aria-hidden />
          </span>
        </div>
        <p className="flex items-center gap-1.5 text-xs font-bold tracking-wide text-brand-700 dark:text-brand-400">
          <Sparkles className="size-3.5" aria-hidden />{' '}{t('ترقية')}
        </p>
        <div>
          <p className="text-3xl font-extrabold tabular-nums text-slate-900 dark:text-white">{t('المستوى {0}', [up.level])}</p>
          <p className="mt-1 text-lg font-bold text-slate-700 dark:text-slate-200">{up.title}</p>
        </div>
        <p className="text-sm text-slate-500">
          {t('ربحت {0} نقطة خبرة منذ المستوى {1}', [n(up.xpSinceLevelSeen), up.previousLevel])}
          {newStage ? t(' — ودخلت مرحلة جديدة في رحلتك المالية.') : '.'}
        </p>
        <div className="mt-2 flex w-full gap-2">
          <Link to="/progress" className={buttonClass('secondary', 'md', 'flex-1')} onClick={() => ack.mutate()}>
            {t('رحلتي المالية')}
          </Link>
          <Button className="flex-1" onClick={() => ack.mutate()} loading={ack.isPending} data-autofocus>
            {t('متابعة')}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
