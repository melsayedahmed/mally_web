/**
 * Every uploaded image (profile photos, payment proofs, asset documents) goes through here before it is stored.
 *
 * - Allowlist: PNG, JPEG and WebP only — recognised by their content (magic bytes), never by a declared type or name;
 *   the declared type must agree with it, and so must the format libvips itself recognises.
 * - Limits before decoding: bytes (the caller's), width, height and total pixels (decompression bombs — a tiny
 *   file announcing a huge canvas is refused from its header, before any pixel is decoded), one frame only.
 * - Decoded and re-encoded into a fresh image (sharp / libvips): whatever was hidden in the file — trailing data,
 *   a script after the image, metadata (EXIF with location, XMP, ICC, comments) — does not survive. The EXIF
 *   orientation is applied first, so a photo keeps its orientation without its metadata.
 * - Malformed or truncated files fail the decode and are refused; nothing about the file is echoed back.
 * - libvips is single-threaded here, without its operation cache, with a time limit per image.
 *
 * PDFs (payment proofs, asset documents) are not images: `checkPdf` refuses those that can run anything (JavaScript,
 * launch actions, embedded files, forms with scripts); they are served only as sandboxed downloads.
 */
import sharp, { type Metadata } from 'sharp';
import { t } from '@pfm/shared';
import { ValidationError } from './errors';

export type ImageType = 'image/png' | 'image/jpeg' | 'image/webp';
export const IMAGE_TYPES: readonly ImageType[] = ['image/png', 'image/jpeg', 'image/webp'];

/** Per use: the largest picture accepted, and (photos) the size it is stored at. */
export interface ImageLimits {
  maxWidth: number;
  maxHeight: number;
  maxPixels: number;
  /** Shrink to fit this box (never enlarged); undefined keeps the size. */
  fit?: { width: number; height: number };
}

export const AVATAR_IMAGE: ImageLimits = { maxWidth: 4096, maxHeight: 4096, maxPixels: 4096 * 4096, fit: { width: 512, height: 512 } };
/** A receipt or a scanned page: big enough for a phone photo of a document, small enough to decode safely. */
export const DOCUMENT_IMAGE: ImageLimits = { maxWidth: 8000, maxHeight: 8000, maxPixels: 40_000_000 };

const DECODE_SECONDS = 10;

sharp.cache(false);
sharp.concurrency(1);

/** What a file is, by its first bytes (the declared type and name are never trusted). */
export function sniffType(b: Buffer): ImageType | 'application/pdf' | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (b.length >= 5 && b.toString('latin1', 0, 5) === '%PDF-') return 'application/pdf';
  return null;
}

const SHARP_FORMAT: Record<ImageType, string> = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/webp': 'webp' };

/**
 * The image decoded and re-encoded (same format, no metadata), or a ValidationError on `field`.
 * `declared`: the type the client said it sent — it must match the content.
 */
export async function sanitizeImage(bytes: Buffer, declared: string, limits: ImageLimits, field: string): Promise<{ bytes: Buffer; type: ImageType; width: number; height: number }> {
  const refuse = (msg: string): never => {
    throw new ValidationError({ [field]: msg });
  };
  const type = sniffType(bytes);
  if (!type || type === 'application/pdf' || type !== declared) refuse(t('الصورة بصيغة PNG أو JPG أو WEBP'));
  const format = SHARP_FORMAT[type as ImageType];
  // limitInputPixels stops libvips from decoding a bigger canvas than allowed; failOn 'error' refuses broken files.
  const input = () => sharp(bytes, { limitInputPixels: limits.maxPixels, failOn: 'error', animated: false, sequentialRead: true });
  let meta: Metadata;
  try {
    meta = await input().metadata();
  } catch {
    return refuse(t('ملف الصورة تالف أو غير مدعوم'));
  }
  if (meta.format !== format) refuse(t('الصورة بصيغة PNG أو JPG أو WEBP'));
  const w = meta.width ?? 0;
  const h = meta.height ?? 0;
  if (!w || !h) refuse(t('ملف الصورة تالف أو غير مدعوم'));
  if (w > limits.maxWidth || h > limits.maxHeight || w * h > limits.maxPixels) {
    refuse(t('أبعاد الصورة كبيرة — {0}×{1} بكسل على الأكثر', [limits.maxWidth, limits.maxHeight]));
  }
  if ((meta.pages ?? 1) > 1) refuse(t('الصور المتحركة أو متعددة الصفحات غير مدعومة'));
  try {
    // rotate(): applies the EXIF orientation; no withMetadata(): EXIF, XMP, ICC and comments are all dropped.
    let img = input().timeout({ seconds: DECODE_SECONDS }).rotate();
    if (limits.fit) img = img.resize({ ...limits.fit, fit: 'inside', withoutEnlargement: true });
    img =
      type === 'image/png'
        ? img.png({ compressionLevel: 9, adaptiveFiltering: true })
        : type === 'image/jpeg'
          ? img.jpeg({ quality: 85, mozjpeg: true })
          : img.webp({ quality: 85 });
    const { data, info } = await img.toBuffer({ resolveWithObject: true });
    return { bytes: data, type: type as ImageType, width: info.width, height: info.height };
  } catch {
    return refuse(t('ملف الصورة تالف أو غير مدعوم'));
  }
}

/** PDF features that run code or carry other files. Names may be written with #xx escapes (/Java#53cript). */
const PDF_ACTIVE = ['JavaScript', 'JS', 'Launch', 'EmbeddedFile', 'EmbeddedFiles', 'RichMedia', 'XFA', 'SubmitForm', 'ImportData', 'GoToR', 'GoToE'];

/** A PDF that only shows pages: its header and end marker are there, and nothing in it can run or launch anything. */
export function checkPdf(bytes: Buffer, field: string): void {
  const refuse = (msg: string): never => {
    throw new ValidationError({ [field]: msg });
  };
  if (sniffType(bytes) !== 'application/pdf') refuse(t('الملف ليس PDF صالحاً'));
  const tail = bytes.toString('latin1', Math.max(0, bytes.length - 2048));
  if (!tail.includes('%%EOF')) refuse(t('الملف ليس PDF صالحاً'));
  const text = bytes.toString('latin1').replace(/#([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
  for (const name of PDF_ACTIVE) {
    if (new RegExp(`/${name}(?![A-Za-z0-9])`).test(text)) refuse(t('ملف PDF يحتوي على محتوى نشط (سكربت أو ملفات مضمّنة) — اطبعه كـ PDF جديد أو أرسل صورة'));
  }
}

/** Headers for serving a stored upload: never sniffed, never cached, sandboxed, under a name the server chose. */
export function uploadHeaders(type: string, filename: string, disposition: 'inline' | 'attachment' = 'inline'): Record<string, string> {
  return {
    'Content-Type': type,
    'Content-Disposition': `${disposition}; filename="${filename.replace(/[^A-Za-z0-9._-]/g, '_')}"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    // The API's own policy (app.ts) plus a sandbox: the file can't run scripts, submit forms or reach this origin.
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
  };
}

export const EXTENSION: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'application/pdf': 'pdf' };
