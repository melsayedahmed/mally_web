/**
 * Profile photos. The browser crops a chosen photo to its centre square and scales it to
 * AVATAR_SIZE px before upload — re-drawing it on a canvas also drops EXIF and location
 * data. The server re-checks the bytes, type and size (apps/api/src/services/avatar.service.ts).
 */
import { AVATAR_SIZE, type AccountProfile, type AvatarType, MAX_AVATAR_BYTES, MAX_AVATAR_SOURCE_BYTES, t } from '@pfm/shared';
import { Camera, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { useToast } from '../../components/ui/Toast';
import { ApiError, api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { useAuth } from '../../state/auth';

/** The account's name as shown beside its photo. */
export const accountLabel = (u: Pick<AccountProfile, 'displayName' | 'fullName' | 'email'>) => u.displayName?.trim() || u.fullName?.trim() || u.email;

function initialsOf(u: Pick<AccountProfile, 'displayName' | 'fullName' | 'email'>) {
  const words = accountLabel(u).replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean);
  return (words.length > 1 ? `${[...words[0]!][0]}${[...words[1]!][0]}` : [...(words[0] ?? '?')].slice(0, 2).join('')).toUpperCase();
}

/** The URL of the signed-in account's photo at a version (null without a photo). */
export const avatarUrl = (version: string | null | undefined) => (version ? `/api/account/avatar?v=${encodeURIComponent(version)}` : null);

/**
 * The account's photo in a circle, or its initials on the brand colour. The initials are always
 * drawn underneath, so the circle never shifts: while the photo loads they show through, and a
 * photo that fails to load (offline, removed elsewhere) leaves them in place. A new version (an
 * upload or a removal anywhere) re-renders every Avatar from the shared profile at once.
 * Decorative: the name is always beside it.
 */
export function Avatar({ user, className }: { user: Pick<AccountProfile, 'displayName' | 'fullName' | 'email' | 'avatarVersion'>; className?: string }) {
  const src = avatarUrl(user.avatarVersion);
  const [state, setState] = useState<{ src: string | null; status: 'loading' | 'loaded' | 'broken' }>({ src, status: 'loading' });
  const status = state.src === src ? state.status : 'loading'; // a new photo starts loading again
  return (
    <span aria-hidden data-avatar={src ? status : 'none'} className={cn('relative grid shrink-0 place-items-center overflow-hidden rounded-full bg-brand-600 font-bold text-white select-none', className)}>
      <span className="text-[0.8em] leading-none">{initialsOf(user)}</span>
      {src && status !== 'broken' && (
        <img
          key={src}
          src={src}
          alt=""
          draggable={false}
          decoding="async"
          className={cn('absolute inset-0 size-full rounded-full object-cover transition-opacity duration-200', status === 'loaded' ? 'opacity-100' : 'opacity-0')}
          onLoad={() => setState({ src, status: 'loaded' })}
          onError={() => setState({ src, status: 'broken' })}
        />
      )}
    </span>
  );
}

/** Another member's photo, by the public key a leaderboard gives (it changes with every upload). */
export const memberAvatarUrl = (key: string | null | undefined) => (key ? `/api/avatars/${encodeURIComponent(key)}` : null);

/**
 * Another member's photo laid over whatever its circle already shows (initials, an icon), like
 * Avatar: the circle must be `relative overflow-hidden`; until the photo loads — or if it can't —
 * the circle's own content stays visible. Nothing without a key.
 */
export function MemberPhoto({ avatarKey }: { avatarKey: string | null | undefined }) {
  const src = memberAvatarUrl(avatarKey);
  const [state, setState] = useState<{ src: string | null; status: 'loading' | 'loaded' | 'broken' }>({ src, status: 'loading' });
  const status = state.src === src ? state.status : 'loading';
  if (!src || status === 'broken') return null;
  return (
    <img
      key={src}
      src={src}
      alt=""
      aria-hidden
      draggable={false}
      decoding="async"
      loading="lazy"
      data-member-photo={status}
      className={cn('absolute inset-0 size-full rounded-full object-cover transition-opacity duration-200', status === 'loaded' ? 'opacity-100' : 'opacity-0')}
      onLoad={() => setState({ src, status: 'loaded' })}
      onError={() => setState({ src, status: 'broken' })}
    />
  );
}

const toBlob = (canvas: HTMLCanvasElement, type: string, quality: number) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));

async function loadImage(file: File): Promise<CanvasImageSource & { width: number; height: number }> {
  if ('createImageBitmap' in window) {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      /* fall back to an <img> below (formats the bitmap decoder doesn't take) */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A chosen photo → a centred AVATAR_SIZE square, as WebP (JPEG where WebP can't be encoded), base64. */
export async function prepareAvatar(file: File): Promise<{ type: AvatarType; data: string }> {
  if (!file.type.startsWith('image/')) throw new Error(t('اختر صورة'));
  if (file.size > MAX_AVATAR_SOURCE_BYTES) throw new Error(t('الصورة كبيرة جداً — اختر صورة أصغر من 15 ميجابايت'));
  let source: Awaited<ReturnType<typeof loadImage>>;
  try {
    source = await loadImage(file);
  } catch {
    throw new Error(t('تعذر قراءة الصورة — جرّب صورة أخرى'));
  }
  const side = Math.min(source.width, source.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = AVATAR_SIZE;
  const g = canvas.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(source, (source.width - side) / 2, (source.height - side) / 2, side, side, 0, 0, AVATAR_SIZE, AVATAR_SIZE);
  if ('close' in source && typeof source.close === 'function') source.close();
  for (const quality of [0.86, 0.72, 0.55]) {
    let blob = await toBlob(canvas, 'image/webp', quality);
    if (!blob || blob.type !== 'image/webp') blob = await toBlob(canvas, 'image/jpeg', quality);
    if (blob && blob.size <= MAX_AVATAR_BYTES) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return { type: blob.type as AvatarType, data: btoa(binary) };
    }
  }
  throw new Error(t('الصورة كبيرة — 256 كيلوبايت على الأكثر'));
}

/** «الصورة الشخصية»: the photo with change and remove. */
export function AvatarRow({ user }: { user: AccountProfile }) {
  const { updateUser } = useAuth();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<'upload' | 'remove' | null>(null);

  const run = async (kind: 'upload' | 'remove', fn: () => Promise<AccountProfile>, done: string) => {
    setBusy(kind);
    try {
      updateUser(await fn());
      toast.success(done);
    } catch (err) {
      toast.error(err instanceof ApiError ? (Object.values(err.fields)[0] ?? err.message) : err instanceof Error ? err.message : t('تعذر حفظ الصورة'));
    } finally {
      setBusy(null);
    }
  };
  const onFile = async (file: File | undefined) => {
    if (input.current) input.current.value = '';
    if (!file) return;
    await run('upload', async () => api.put<AccountProfile>('/account/avatar', await prepareAvatar(file)), t('تم حفظ الصورة الشخصية'));
  };

  return (
    <div className="flex flex-col gap-3 py-4">
      <div className="flex min-w-0 items-center gap-4">
        <Avatar user={user} className="size-16 text-2xl" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-slate-900 dark:text-white">{t('الصورة الشخصية')}</p>
          <p className="mt-0.5 text-xs leading-5 text-slate-500">{t('تظهر لك وحدك في التطبيق. تُقصّ مربعة وتُصغّر على جهازك قبل الرفع.')}</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2 ps-20">
        <input ref={input} type="file" accept="image/png,image/jpeg,image/webp,image/heic,image/heif,image/*" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => void onFile(e.target.files?.[0])} />
        <Button size="sm" variant="secondary" icon={<Camera className="size-4" />} loading={busy === 'upload'} disabled={busy !== null} onClick={() => input.current?.click()}>
          {user.avatarVersion ? t('تغيير الصورة') : t('رفع صورة')}
        </Button>
        {user.avatarVersion && (
          <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} loading={busy === 'remove'} disabled={busy !== null} onClick={() => void run('remove', () => api.delete<AccountProfile>('/account/avatar'), t('تم حذف الصورة الشخصية'))}>
            {t('حذف')}
          </Button>
        )}
      </div>
    </div>
  );
}
