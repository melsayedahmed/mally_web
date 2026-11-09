import { issuesToFieldErrors } from '@pfm/shared';
import { type FormEvent, useRef, useState } from 'react';
import type { z } from 'zod';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { t } from '@pfm/shared';

/**
 * Form state + submit flow shared by the master-data forms:
 * client-side check with the same schema the server uses, then the API call,
 * mapping server field errors (e.g. duplicate name) back onto the fields.
 */
export function useEntityForm<F extends Record<string, unknown>>(initial: F) {
  const toast = useToast();
  const [form, setForm] = useState<F>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // One save at a time: a double click (or Enter + click) before the button
  // re-renders as busy must not send the request twice.
  const saving = useRef(false);

  const set = <K extends keyof F>(key: K, value: F[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((e) => ({ ...e, [key as string]: '' }));
  };

  const submit =
    <S extends z.ZodType>(
      schema: S,
      save: (data: z.output<S>) => Promise<unknown>,
      /** The success message, or one built from what the server saved (only after the save succeeded). */
      success: string | ((saved: unknown) => string),
      onDone: () => void,
      /** Map form state to the API payload (e.g. select strings → ids) before validation. */
      prepare: (form: F) => unknown = (f) => f,
    ) =>
    async (e: FormEvent) => {
      e.preventDefault();
      if (saving.current) return;
      const parsed = schema.safeParse(prepare(form));
      if (!parsed.success) {
        setErrors(issuesToFieldErrors(parsed.error.issues));
        return;
      }
      saving.current = true;
      try {
        const saved = await save(parsed.data);
        toast.success(typeof success === 'function' ? success(saved) : success);
        onDone();
      } catch (err) {
        if (err instanceof ApiError && Object.keys(err.fields).length) setErrors(err.fields);
        toast.error(err instanceof ApiError ? err.message : t('تعذر الحفظ'));
      } finally {
        saving.current = false;
      }
    };

  return { form, set, errors, submit };
}
