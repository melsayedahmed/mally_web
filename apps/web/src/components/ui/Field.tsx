import { AlertCircle, ChevronDown, Eye, EyeOff } from 'lucide-react';
import { type ChangeEvent, type InputHTMLAttributes, type KeyboardEvent, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes, useId, useLayoutEffect, useRef, useState } from 'react';
import { cn } from '../../lib/cn';
import { currencyText, useMoneyCurrency } from '../../lib/currency';
import { applyNumberEdit, groupNumber, skipSeparator } from '../../lib/number-input';
import { usePrivacy } from '../../lib/privacy';
import { t } from '@pfm/shared';

/** Shared control styling: quiet at rest, a clear brand ring on focus, rose on error. */
const control =
  // 16px text on phones: smaller inputs make iOS zoom the page on focus.
  'w-full rounded-xl border bg-white px-3 text-base text-slate-900 sm:text-sm shadow-xs transition-[border-color,box-shadow,background-color] duration-150 placeholder:text-slate-400 hover:border-slate-300 focus:outline-none focus:ring-4 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-500 dark:bg-slate-950/60 dark:text-slate-100 dark:placeholder:text-slate-500 dark:hover:border-slate-600 dark:disabled:bg-slate-900';
const okBorder = 'border-slate-200 focus:border-brand-500 focus:ring-brand-500/15 dark:border-slate-700/80 dark:focus:border-brand-400 dark:focus:ring-brand-400/15';
const errBorder = 'border-rose-400 focus:border-rose-500 focus:ring-rose-500/15 dark:border-rose-500/70';

interface FieldShellProps {
  label: string;
  error?: string;
  hint?: string;
  required?: boolean;
  children: (id: string, describedBy: string | undefined) => ReactNode;
}

export function FieldShell({ label, error, hint, required, children }: FieldShellProps) {
  const id = useId();
  const msgId = `${id}-msg`;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-semibold text-slate-700 dark:text-slate-300">
        {label}
        {required && (
          <span className="ms-0.5 text-rose-500" aria-hidden>
            *
          </span>
        )}
      </label>
      {children(id, error || hint ? msgId : undefined)}
      {error ? (
        <p id={msgId} role="alert" className="flex items-start gap-1 text-xs leading-5 text-rose-600 dark:text-rose-400">
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {error}
        </p>
      ) : hint ? (
        <p id={msgId} className="text-xs leading-5 text-slate-500">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

type Common = { label: string; error?: string; hint?: string };

type InputProps = InputHTMLAttributes<HTMLInputElement>;

/**
 * Thousands separators while typing (lib/number-input): the input shows the
 * value grouped, the form's onChange still receives the raw value in
 * `e.target.value` ("1234.50", never "1,234.50"), and the caret keeps its
 * place among the digits. Only for a controlled text value; anything else is
 * passed through untouched.
 */
export function useGroupedInput(enabled: boolean, props: InputProps): InputProps {
  const ref = useRef<HTMLInputElement>(null);
  const caret = useRef<number | null>(null);
  const active = enabled && typeof props.value === 'string' && props.type !== 'number';
  const display = active ? groupNumber(props.value as string) : props.value;
  useLayoutEffect(() => {
    const el = ref.current;
    if (caret.current !== null && el && el === document.activeElement) el.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  });
  if (!active) return props;
  const { onChange, onKeyDown } = props;
  return {
    ...props,
    ref,
    value: display,
    onChange: (e: ChangeEvent<HTMLInputElement>) => {
      const el = e.target;
      const edit = applyNumberEdit(el.value, el.selectionStart ?? el.value.length);
      // The form sees the raw value; the input then shows it grouped, caret in place.
      el.value = edit.raw;
      onChange?.(e);
      el.value = edit.display;
      el.setSelectionRange(edit.caret, edit.caret);
      caret.current = edit.caret;
    },
    onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => {
      const el = e.currentTarget;
      const to = skipSeparator(el.value, el.selectionStart ?? 0, el.selectionEnd ?? 0, e.key);
      if (to !== null) el.setSelectionRange(to, to);
      onKeyDown?.(e);
    },
  } as InputProps;
}

/**
 * `money`: a price / amount typed as text (e.g. 4 decimals) — shown as discs in privacy mode until focused, its value untouched.
 * `grouped`: thousands separators while typing (on for `money`); for amounts and quantities, never for percentages, counts of days or ids.
 */
export function TextField({ label, error, hint, className, required, money = false, grouped, ...props }: Common & InputProps & { money?: boolean; grouped?: boolean }) {
  const hidden = usePrivacy();
  const rest = useGroupedInput(grouped ?? money, props);
  return (
    <FieldShell label={label} error={error} hint={hint} required={required}>
      {(id, describedBy) => (
        <input
          id={id}
          aria-invalid={!!error}
          aria-describedby={describedBy}
          required={required}
          className={cn(control, 'h-11 sm:h-10', error ? errBorder : okBorder, money && hidden && 'privacy-mask', className)}
          {...rest}
        />
      )}
    </FieldShell>
  );
}

/** Password input with a show/hide toggle (LTR text, never autocorrected). */
export function PasswordField({ label, error, hint, className, required, ...rest }: Common & Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const [visible, setVisible] = useState(false);
  return (
    <FieldShell label={label} error={error} hint={hint} required={required}>
      {(id, describedBy) => (
        <div className="relative">
          <input
            id={id}
            type={visible ? 'text' : 'password'}
            dir="ltr"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            aria-invalid={!!error}
            aria-describedby={describedBy}
            required={required}
            className={cn(control, 'h-11 pe-3 ps-11 text-left sm:h-10', error ? errBorder : okBorder, className)}
            {...rest}
          />
          <button
            type="button"
            onClick={() => setVisible((v) => !v)}
            aria-label={visible ? t('إخفاء كلمة المرور') : t('إظهار كلمة المرور')}
            aria-pressed={visible}
            data-guard-ignore // showing the password isn't a change to the form
            className="absolute inset-y-0 left-1 my-auto grid size-9 place-items-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            {visible ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
          </button>
        </div>
      )}
    </FieldShell>
  );
}

/**
 * Money input: keeps the value as a string (never a JS number). The amount is
 * the most important value in a financial form, so it is set larger and bolder,
 * left-aligned digits with the currency as a fixed chip — `currency`: the
 * amount's (the chosen wallet's), else the screen's (MoneyCurrency).
 */
export function MoneyField({
  label,
  error,
  hint,
  required,
  compact = false,
  hero = false,
  currency,
  grouped = true,
  ...props
}: Common & InputProps & { compact?: boolean; /** The amount-first form on phones: a large centred figure. */ hero?: boolean; currency?: string | null; grouped?: boolean }) {
  // Thousands separators while typing; the form still holds the raw amount.
  const rest = useGroupedInput(grouped, props);
  // Privacy mode: the value stays real (never masked text); it shows as discs until focused.
  const hidden = usePrivacy();
  const screen = useMoneyCurrency();
  const chip = currencyText(currency ?? screen);
  return (
    <FieldShell label={label} error={error} hint={hint} required={required}>
      {(id, describedBy) => (
        <div className="relative">
          <input
            id={id}
            inputMode="decimal"
            dir="ltr"
            autoComplete="off"
            placeholder="0.00"
            aria-invalid={!!error}
            aria-describedby={describedBy}
            required={required}
            className={cn(
              control,
              'num tracking-tight',
              hero ? 'text-center font-extrabold' : 'text-left font-bold',
              // Compact: for dense rows of several amounts (e.g. the gold calculator).
              compact ? 'h-10 pe-2 ps-11 text-sm' : hero ? 'h-20 px-16 text-[34px] sm:text-[34px]' : 'h-12 pe-3 ps-16 text-lg',
              error ? errBorder : okBorder,
              hidden && 'privacy-mask',
            )}
            {...rest}
          />
          <span
            className={cn(
              'pointer-events-none absolute left-2 flex items-center rounded-lg bg-slate-100 text-xs font-semibold text-slate-500 dark:bg-slate-800 dark:text-slate-400',
              compact ? 'inset-y-1.5 px-1.5 text-[11px]' : hero ? 'inset-y-6 px-2.5 text-sm' : 'inset-y-2 px-2',
            )}
          >
            {chip}
          </span>
        </div>
      )}
    </FieldShell>
  );
}

export function SelectField({
  label,
  error,
  hint,
  required,
  children,
  className,
  ...rest
}: Common & SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <FieldShell label={label} error={error} hint={hint} required={required}>
      {(id, describedBy) => (
        <div className="relative">
          <select
            id={id}
            aria-invalid={!!error}
            aria-describedby={describedBy}
            required={required}
            className={cn(control, 'h-11 appearance-none pe-9 sm:h-10', error ? errBorder : okBorder, className)}
            {...rest}
          >
            {children}
          </select>
          <ChevronDown className="pointer-events-none absolute inset-y-0 end-3 my-auto size-4 text-slate-400" aria-hidden />
        </div>
      )}
    </FieldShell>
  );
}

export function TextAreaField({ label, error, hint, required, className, ...rest }: Common & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <FieldShell label={label} error={error} hint={hint} required={required}>
      {(id, describedBy) => (
        <textarea
          id={id}
          rows={3}
          aria-invalid={!!error}
          aria-describedby={describedBy}
          className={cn(control, 'resize-y py-2.5 leading-6', error ? errBorder : okBorder, className)}
          {...rest}
        />
      )}
    </FieldShell>
  );
}
