/**
 * The one layout every email uses (password reset, email verification,
 * notifications, test emails): the brand, a coloured state (brand, success,
 * warning, security), a heading, short paragraphs, an optional details box,
 * one button with its link written out underneath, notes and a footer.
 *
 * Email-safe by construction: tables for layout, inline styles, no images
 * (the mark is text, so blocked images change nothing), a VML button for
 * Outlook, a 600px max width that becomes full width on phones, and the
 * direction and alignment of the recipient's language (Arabic right-to-left,
 * English left-to-right) on every block — Gmail drops <html dir>. Every value
 * is escaped; links appear only where they are given.
 */
import type { AppLanguage } from '@pfm/shared';

export type EmailTone = 'brand' | 'success' | 'warning' | 'security';

export interface EmailLayout {
  lang: AppLanguage;
  tone: EmailTone;
  /** Small label above the heading ("Security alert"). */
  eyebrow: string;
  heading: string;
  /** Shown by inboxes next to the subject; never contains a link. */
  preheader: string;
  paragraphs: string[];
  /** Label / value rows (an expiry, a time, a device). */
  details?: { label: string; value: string }[];
  cta?: { label: string; url: string };
  /** Small print under the button. */
  notes?: string[];
  /** Why this email came, and where to turn it off (shown in the footer). */
  footer: { reason: string; link?: { label: string; url: string } };
}

export interface RenderedEmail {
  html: string;
  text: string;
}

export const BRAND = { ar: 'مالي', en: 'Mally' } as const;
const TAGLINE = { ar: 'إدارة الأموال الشخصية', en: 'Personal money management' } as const;
const COPY = {
  ar: {
    fallback: 'إذا لم يعمل الزر، انسخ هذا الرابط والصقه في المتصفح:',
    automated: 'رسالة تلقائية من «مالي» — لا ترد عليها.',
  },
  en: {
    fallback: 'If the button doesn’t work, copy this link into your browser:',
    automated: 'An automated message from Mally — please don’t reply.',
  },
} as const;

const C = {
  page: '#f1f5f9',
  card: '#ffffff',
  border: '#e2e8f0',
  ink: '#0f172a',
  body: '#334155',
  muted: '#64748b',
  faint: '#94a3b8',
  brand: '#0b8a6d',
  brandDark: '#0c6e59',
  brandSoft: '#ecfdf7',
} as const;

/** Each state: its strip and icon colours, the icon, and the soft background of its badge. */
const TONES: Record<EmailTone, { strong: string; soft: string; ink: string; icon: string }> = {
  brand: { strong: C.brand, soft: C.brandSoft, ink: C.brandDark, icon: 'i' },
  success: { strong: '#059669', soft: '#ecfdf5', ink: '#047857', icon: '✓' },
  warning: { strong: '#d97706', soft: '#fffbeb', ink: '#b45309', icon: '!' },
  security: { strong: '#4f46e5', soft: '#eef2ff', ink: '#4338ca', icon: '🔒' },
};

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const FONT = (lang: AppLanguage) =>
  lang === 'ar' ? `'Cairo','Segoe UI',Tahoma,Arial,sans-serif` : `'Segoe UI',-apple-system,BlinkMacSystemFont,'Helvetica Neue',Arial,sans-serif`;

export function renderEmail(e: EmailLayout): RenderedEmail {
  return { html: html(e), text: text(e) };
}

function html(e: EmailLayout): string {
  const dir = e.lang === 'ar' ? 'rtl' : 'ltr';
  const align = e.lang === 'ar' ? 'right' : 'left';
  const font = FONT(e.lang);
  const tone = TONES[e.tone];
  const brand = BRAND[e.lang];
  const block = `dir="${dir}" align="${align}" style="text-align:${align};direction:${dir};`;

  const paragraphs = e.paragraphs
    .map((p) => `<p style="margin:0 0 14px;font-family:${font};font-size:15px;line-height:1.8;color:${C.body};white-space:pre-line">${escapeHtml(p)}</p>`)
    .join('');

  const details = e.details?.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 18px;border-collapse:separate;background:#f8fafc;border:1px solid ${C.border};border-radius:12px">
${e.details
  .map(
    (d, i) => `<tr>
<td ${block}padding:10px 16px;font-family:${font};font-size:13px;color:${C.muted};${i ? `border-top:1px solid ${C.border};` : ''}">${escapeHtml(d.label)}</td>
<td dir="${dir}" align="${e.lang === 'ar' ? 'left' : 'right'}" style="text-align:${e.lang === 'ar' ? 'left' : 'right'};padding:10px 16px;font-family:${font};font-size:13px;font-weight:700;color:${C.ink};${i ? `border-top:1px solid ${C.border};` : ''}">${escapeHtml(d.value)}</td>
</tr>`,
  )
  .join('')}
</table>`
    : '';

  const cta = e.cta
    ? (() => {
        const url = escapeHtml(e.cta.url);
        const label = escapeHtml(e.cta.label);
        return `<table class="btn-table" role="presentation" cellpadding="0" cellspacing="0" border="0" dir="${dir}" style="margin:8px 0 20px">
<tr><td class="btn" align="center" bgcolor="${C.brand}" style="border-radius:12px;background:${C.brand}">
<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${url}" style="height:48px;v-text-anchor:middle;width:280px" arcsize="22%" stroke="f" fillcolor="${C.brand}"><w:anchorlock/><center style="color:#ffffff;font-family:Arial,sans-serif;font-size:15px;font-weight:bold">${label}</center></v:roundrect><![endif]-->
<!--[if !mso]><!--><a href="${url}" target="_blank" style="display:inline-block;padding:14px 28px;font-family:${font};font-size:15px;font-weight:700;line-height:20px;color:#ffffff;text-decoration:none;border-radius:12px;background:${C.brand}">${label}</a><!--<![endif]-->
</td></tr></table>
<p style="margin:0 0 6px;font-family:${font};font-size:12px;line-height:1.7;color:${C.muted}">${escapeHtml(COPY[e.lang].fallback)}</p>
<p dir="ltr" style="margin:0 0 18px;font-family:Consolas,'Courier New',monospace;font-size:12px;line-height:1.6;text-align:${align};word-break:break-all"><a href="${url}" target="_blank" style="color:${C.brandDark};text-decoration:underline">${url}</a></p>`;
      })()
    : '';

  const notes = (e.notes ?? [])
    .map((n) => `<p style="margin:0 0 8px;font-family:${font};font-size:13px;line-height:1.7;color:${C.muted}">${escapeHtml(n)}</p>`)
    .join('');

  const footerLink = e.footer.link
    ? ` <a href="${escapeHtml(e.footer.link.url)}" target="_blank" style="color:${C.brandDark};text-decoration:underline">${escapeHtml(e.footer.link.label)}</a>`
    : '';

  return `<!doctype html>
<html lang="${e.lang}" dir="${dir}" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<meta name="format-detection" content="telephone=no,date=no,address=no,email=no">
<title>${escapeHtml(e.heading)}</title>
<!--[if !mso]><!--><link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;700;800&display=swap" rel="stylesheet"><!--<![endif]-->
<!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]-->
<style>
  body{margin:0;padding:0;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%}
  table{border-collapse:collapse;mso-table-lspace:0;mso-table-rspace:0}
  a{color:${C.brandDark}}
  @media only screen and (max-width:600px){
    .outer{padding:16px 10px !important}
    .card-body{padding:24px 20px !important}
    .heading{font-size:21px !important}
    .btn-table{width:100% !important}
    .btn a{display:block !important;text-align:center !important}
  }
</style>
</head>
<body style="margin:0;padding:0;background:${C.page}">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:${C.page}">${escapeHtml(e.preheader)}&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;&#8203;&nbsp;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.page}" style="background:${C.page}">
<tr><td class="outer" align="center" style="padding:32px 16px">
<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" dir="${dir}" style="max-width:600px;width:100%">

<tr><td ${block}padding:0 4px 18px">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" dir="${dir}"><tr>
<td width="40" height="40" align="center" valign="middle" bgcolor="${C.brand}" style="width:40px;height:40px;border-radius:12px;background:${C.brand};color:#ffffff;font-family:${font};font-size:20px;font-weight:800;line-height:40px;text-align:center">${e.lang === 'ar' ? 'م' : 'M'}</td>
<td style="width:12px;font-size:0;line-height:0">&nbsp;</td>
<td ${block}">
<div style="font-family:${font};font-size:18px;font-weight:800;line-height:1.2;color:${C.ink}">${brand}</div>
<div style="font-family:${font};font-size:12px;line-height:1.5;color:${C.muted}">${TAGLINE[e.lang]}</div>
</td>
</tr></table>
</td></tr>

<tr><td>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.card}" style="border-collapse:separate;background:${C.card};border:1px solid ${C.border};border-radius:16px">
<tr><td height="5" bgcolor="${tone.strong}" style="height:5px;font-size:0;line-height:0;background:${tone.strong};border-radius:15px 15px 0 0">&nbsp;</td></tr>
<tr><td class="card-body" ${block}padding:32px 36px 28px">

<table role="presentation" cellpadding="0" cellspacing="0" border="0" dir="${dir}" style="margin:0 0 16px"><tr>
<td width="28" height="28" align="center" valign="middle" bgcolor="${tone.soft}" style="width:28px;height:28px;border-radius:14px;background:${tone.soft};color:${tone.ink};font-family:Arial,sans-serif;font-size:14px;font-weight:800;line-height:28px;text-align:center">${tone.icon}</td>
<td style="width:8px;font-size:0;line-height:0">&nbsp;</td>
<td ${block}font-family:${font};font-size:13px;font-weight:700;color:${tone.ink};letter-spacing:${e.lang === 'ar' ? '0' : '0.02em'}">${escapeHtml(e.eyebrow)}</td>
</tr></table>

<h1 class="heading" style="margin:0 0 14px;font-family:${font};font-size:23px;font-weight:800;line-height:1.4;color:${C.ink}">${escapeHtml(e.heading)}</h1>
${paragraphs}
${details}
${cta}
${notes}
</td></tr>
</table>
</td></tr>

<tr><td ${block}padding:20px 8px 0">
<p style="margin:0 0 8px;font-family:${font};font-size:12px;line-height:1.7;color:${C.muted}">${escapeHtml(e.footer.reason)}${footerLink}</p>
<p style="margin:0;font-family:${font};font-size:12px;line-height:1.7;color:${C.faint}">${escapeHtml(COPY[e.lang].automated)}</p>
<p style="margin:6px 0 0;font-family:${font};font-size:12px;line-height:1.7;color:${C.faint}">© ${new Date().getUTCFullYear()} ${brand} · ${TAGLINE[e.lang]}</p>
</td></tr>

</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr>
</table>
</body>
</html>`;
}

function text(e: EmailLayout): string {
  const lines = [`${BRAND[e.lang]} — ${TAGLINE[e.lang]}`, '', e.eyebrow, e.heading, '', ...e.paragraphs.flatMap((p) => [p, ''])];
  if (e.details?.length) lines.push(...e.details.map((d) => `${d.label}: ${d.value}`), '');
  if (e.cta) lines.push(`${e.cta.label}:`, e.cta.url, '');
  if (e.notes?.length) lines.push(...e.notes, '');
  lines.push('—', e.footer.link ? `${e.footer.reason} ${e.footer.link.label}: ${e.footer.link.url}` : e.footer.reason, COPY[e.lang].automated);
  return lines.join('\n');
}
