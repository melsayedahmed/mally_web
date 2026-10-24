/**
 * «مظهر البطاقة» in the card settings: a live preview of the face, the
 * curated colours (gradients and solid colours), a colour of the user's own,
 * an optional accent, the network, a nickname and how the masked number
 * shows. Nothing is saved until the settings form is saved; «المظهر
 * الافتراضي» puts the look back to the default.
 */
import {
  CARD_COLOR_PRESETS,
  CARD_NETWORKS,
  CARD_NETWORK_LABELS,
  CARD_NUMBER_DISPLAYS,
  CARD_NUMBER_DISPLAY_LABELS,
  type CardNetwork,
  type CardNumberDisplay,
  type CreditCardSummary,
  DEFAULT_CARD_COLOR,
  cardLook,
  isCardColorPreset,
  t,
} from '@pfm/shared';
import { Check, Palette, RotateCcw } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { SelectField, TextField } from '../../components/ui/Field';
import { cn } from '../../lib/cn';
import { Segmented } from '../payday/forms';
import { CardFace, type CardFaceData } from './ui';

export interface AppearanceValues {
  nickname: string;
  network: CardNetwork | '';
  /** A preset key or #rrggbb; '' = the default look. */
  color: string;
  /** #rrggbb or '' (none). */
  accentColor: string;
  numberDisplay: CardNumberDisplay;
}

export const DEFAULT_APPEARANCE: Omit<AppearanceValues, 'nickname' | 'network'> = { color: '', accentColor: '', numberDisplay: 'last_four' };

export const appearanceOf = (card?: CreditCardSummary): AppearanceValues => ({
  nickname: card?.nickname ?? '',
  network: card?.network ?? '',
  color: card?.color ?? '',
  accentColor: card?.accentColor ?? '',
  numberDisplay: card?.numberDisplay ?? 'last_four',
});

/** A new card starts on the first curated colour no other card wears (each card its own colour). */
export function firstUnusedColor(cards: Pick<CreditCardSummary, 'color'>[]): string {
  const used = new Set(cards.map((c) => c.color ?? DEFAULT_CARD_COLOR));
  return CARD_COLOR_PRESETS.find((p) => !used.has(p.key))?.key ?? DEFAULT_CARD_COLOR;
}

const swatchStyle = (color: string) => {
  const { stops } = cardLook(color);
  return { background: stops.length > 1 ? `linear-gradient(135deg, ${stops.join(', ')})` : stops[0] };
};

export function CardAppearanceFields({
  value,
  face,
  onChange,
  errors,
}: {
  value: AppearanceValues;
  face: Omit<CardFaceData, keyof AppearanceValues>;
  onChange: (patch: Partial<AppearanceValues>) => void;
  errors: Partial<Record<keyof AppearanceValues, string>>;
}) {
  const current = value.color || DEFAULT_CARD_COLOR;
  const custom = !isCardColorPreset(current);
  const look = cardLook(current);
  const isDefault = value.color === '' && value.accentColor === '' && value.numberDisplay === 'last_four';
  const previewCard: CardFaceData = { ...face, nickname: value.nickname.trim() || null, network: value.network || null, color: (value.color || null) as CardFaceData['color'], accentColor: value.accentColor || null, numberDisplay: value.numberDisplay };

  return (
    <div className="flex flex-col gap-4">
      <div className="mx-auto w-full max-w-sm" aria-live="polite">
        <p className="mb-1.5 text-xs font-semibold text-slate-500">{t('معاينة')}</p>
        <CardFace card={previewCard} />
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1.5 text-[13px] font-semibold text-slate-700 dark:text-slate-200">{t('لون البطاقة')}</legend>
        <div role="radiogroup" aria-label={t('لون البطاقة')} className="flex flex-wrap gap-2">
          {CARD_COLOR_PRESETS.map((p) => {
            const selected = current === p.key;
            return (
              <button
                key={p.key}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={p.key === DEFAULT_CARD_COLOR ? t('{0} (الافتراضي)', [p.label]) : p.label}
                title={p.label}
                onClick={() => onChange({ color: p.key === DEFAULT_CARD_COLOR ? '' : p.key })}
                className={cn(
                  'grid size-9 place-items-center rounded-full ring-offset-2 ring-offset-white transition-shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 dark:ring-offset-slate-900',
                  selected ? 'ring-2 ring-slate-900 dark:ring-white' : 'ring-1 ring-black/10 hover:ring-2 hover:ring-slate-300 dark:ring-white/15 dark:hover:ring-slate-600',
                  p.kind === 'solid' && 'rounded-lg',
                )}
                style={swatchStyle(p.key)}
              >
                {selected && <Check className="size-4" style={{ color: cardLook(p.key).ink }} aria-hidden />}
              </button>
            );
          })}
          <label
            className={cn(
              'relative grid size-9 cursor-pointer place-items-center overflow-hidden rounded-full ring-offset-2 ring-offset-white focus-within:ring-2 focus-within:ring-brand-500 dark:ring-offset-slate-900',
              custom ? 'ring-2 ring-slate-900 dark:ring-white' : 'ring-1 ring-black/10 dark:ring-white/15',
            )}
            style={custom ? swatchStyle(current) : { background: 'conic-gradient(#ef4444, #f59e0b, #22c55e, #06b6d4, #6366f1, #d946ef, #ef4444)' }}
            title={t('لون مخصص')}
          >
            <Palette className="size-4" style={{ color: custom ? look.ink : '#ffffff' }} aria-hidden />
            <input
              type="color"
              aria-label={t('لون مخصص')}
              className="absolute inset-0 size-full cursor-pointer opacity-0"
              value={custom ? current : look.base}
              onChange={(e) => onChange({ color: e.target.value.toLowerCase() })}
            />
          </label>
        </div>
        <p className="text-xs text-slate-500">
          {custom ? t('لون مخصص — يُضبط لون النص تلقائياً ليبقى مقروءاً.') : CARD_COLOR_PRESETS.find((p) => p.key === current)?.label}
        </p>
        {errors.color && <p className="text-xs text-rose-600">{errors.color}</p>}
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-[13px] font-semibold text-slate-700 dark:text-slate-200">
          <input
            type="checkbox"
            className="size-4 accent-brand-600"
            checked={value.accentColor !== ''}
            onChange={(e) => onChange({ accentColor: e.target.checked ? '#fbbf24' : '' })}
          />
          {t('لون مميز للشريحة')}
        </label>
        {value.accentColor !== '' && (
          <input
            type="color"
            aria-label={t('اللون المميز')}
            className="h-8 w-12 cursor-pointer rounded-md border border-slate-200 bg-transparent p-0.5 dark:border-slate-700"
            value={value.accentColor}
            onChange={(e) => onChange({ accentColor: e.target.value.toLowerCase() })}
          />
        )}
        {errors.accentColor && <p className="text-xs text-rose-600">{errors.accentColor}</p>}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label={t('اسم مختصر (اختياري)')} maxLength={40} value={value.nickname} onChange={(e) => onChange({ nickname: e.target.value })} error={errors.nickname} placeholder={t('مثال: بطاقة السفر')} />
        <SelectField label={t('شبكة البطاقة')} value={value.network} onChange={(e) => onChange({ network: e.target.value as CardNetwork | '' })} error={errors.network}>
          <option value="">{t('غير محددة')}</option>
          {CARD_NETWORKS.map((n) => (
            <option key={n} value={n}>
              {CARD_NETWORK_LABELS[n]}
            </option>
          ))}
        </SelectField>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-[13px] font-semibold text-slate-700 dark:text-slate-200">{t('عرض رقم البطاقة')}</span>
        <Segmented label={t('عرض رقم البطاقة')} value={value.numberDisplay} onChange={(v) => onChange({ numberDisplay: v })} options={CARD_NUMBER_DISPLAYS.map((d) => ({ value: d, label: CARD_NUMBER_DISPLAY_LABELS[d] }))} />
        {errors.numberDisplay && <p className="text-xs text-rose-600">{errors.numberDisplay}</p>}
      </div>

      <div>
        <Button type="button" size="sm" variant="secondary" icon={<RotateCcw className="size-4" />} disabled={isDefault} onClick={() => onChange(DEFAULT_APPEARANCE)}>
          {t('المظهر الافتراضي')}
        </Button>
      </div>
    </div>
  );
}
