/**
 * Checkout helpers: copying a payment number and opening the InstaPay link.
 * The number copied is exactly the one shown; the link is shown only when it
 * is an https address (isPaymentLink), and opens in a new tab without access
 * to this page.
 */
import { isPaymentLink, t } from '@pfm/shared';
import { Copy, ExternalLink } from 'lucide-react';
import { useToast } from '../../components/ui/Toast';

/** Copy a text; false when the browser refuses (no clipboard, no permission, not a secure page). */
export async function copyText(text: string, clipboard: Pick<Clipboard, 'writeText'> | undefined = globalThis.navigator?.clipboard): Promise<boolean> {
  if (!clipboard) return false;
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export const COPY_SUCCESS = () => t('تم النسخ بنجاح');
export const COPY_FAILED = () => t('تعذر النسخ؛ انسخ الرقم يدوياً');

/** A small copy button for a payment number, with a localized label and feedback. */
export function CopyNumber({ value, label }: { value: string; label: string }) {
  const toast = useToast();
  const name = t('نسخ رقم {0}', [label]);
  return (
    <button
      type="button"
      title={name}
      aria-label={name}
      onClick={async (e) => {
        e.stopPropagation(); // inside the method card: copying doesn't choose the method
        if (await copyText(value)) toast.success(COPY_SUCCESS());
        else toast.error(COPY_FAILED());
      }}
      className="grid size-7 shrink-0 place-items-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 dark:hover:bg-slate-800 dark:hover:text-slate-200"
      data-copy={value}
    >
      <Copy className="size-3.5" aria-hidden />
    </button>
  );
}

/** «Open InstaPay» for a configured https payment link; nothing otherwise. */
export function InstapayLink({ url }: { url: string | null }) {
  if (!url || !isPaymentLink(url)) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex w-fit items-center gap-1.5 rounded-xl bg-brand-600 px-3 py-2 text-sm font-semibold text-white hover:bg-brand-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/60"
      data-instapay-link
    >
      <ExternalLink className="size-4" aria-hidden />
      {t('افتح إنستاباي')}
    </a>
  );
}
