import { cn } from '../../lib/cn';
import { t } from '@pfm/shared';

export const PALETTE = ['#0f766e', '#2563eb', '#7c3aed', '#db2777', '#dc2626', '#ea580c', '#ca8a04', '#16a34a', '#0891b2', '#92400e', '#475569', '#64748b'];

export function ColorPicker({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium text-slate-700 dark:text-slate-300">{t('اللون')}</legend>
      <div className="flex flex-wrap gap-2">
        {PALETTE.map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => onChange(c)}
            aria-label={t('اللون {0}', [c])}
            aria-pressed={value === c}
            className={cn(
              'size-8 rounded-full ring-offset-2 transition dark:ring-offset-slate-900',
              value === c ? 'ring-2 ring-slate-800 dark:ring-white' : 'hover:scale-110',
            )}
            style={{ backgroundColor: c }}
          />
        ))}
      </div>
    </fieldset>
  );
}
