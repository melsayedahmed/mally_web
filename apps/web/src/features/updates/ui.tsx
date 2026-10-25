import { APP_UPDATE_CATEGORY_LABELS, type AppUpdateCategory } from '@pfm/shared';
import { Banknote, type LucideIcon, ShieldCheck, Sparkles, TrendingUp, Wrench } from 'lucide-react';
import type { BadgeTone } from '../../components/ui/Card';

/** Each category's icon, badge tone and icon-tile colours (light and dark). */
export const CATEGORY_LOOK: Record<AppUpdateCategory, { icon: LucideIcon; tone: BadgeTone; tile: string }> = {
  feature: { icon: Sparkles, tone: 'brand', tile: 'bg-brand-500/10 text-brand-700 dark:text-brand-300' },
  improvement: { icon: TrendingUp, tone: 'info', tile: 'bg-sky-500/10 text-sky-700 dark:text-sky-300' },
  fix: { icon: Wrench, tone: 'warning', tile: 'bg-amber-500/10 text-amber-700 dark:text-amber-300' },
  security: { icon: ShieldCheck, tone: 'danger', tile: 'bg-rose-500/10 text-rose-700 dark:text-rose-300' },
  financial: { icon: Banknote, tone: 'success', tile: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' },
};

export const categoryLabel = (c: AppUpdateCategory) => APP_UPDATE_CATEGORY_LABELS[c];
