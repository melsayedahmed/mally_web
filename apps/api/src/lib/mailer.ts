/**
 * Outgoing email: password reset, email verification and notification emails
 * (security notices, reminders, summaries, announcements).
 *
 * Production: SMTP (SMTP_USER + SMTP_PASS, e.g. Gmail with an App Password) or
 * Resend's HTTP API (RESEND_API_KEY). Credentials are read from the server's
 * environment only and never logged or sent to the browser. Without either,
 * local development prints the mail to the server console instead; production
 * never logs it, because a reset link grants access to the account.
 */
import { createTransport } from 'nodemailer';

export interface PasswordResetMail {
  to: string;
  link: string;
  expiresInMinutes: number;
}

export interface EmailVerificationMail {
  to: string;
  link: string;
  expiresInHours: number;
}

/** A notification sent by email: the same title and text as in the app, with a button back to it. */
export interface NotificationMail {
  to: string;
  title: string;
  message: string;
  /** Absolute link into the app (or null). */
  link: string | null;
  /** Where the recipient turns these emails off. */
  preferencesLink: string;
}

export interface Mailer {
  /** false: nothing can be sent (production without an email provider). */
  enabled: boolean;
  sendPasswordReset(mail: PasswordResetMail): Promise<void>;
  sendEmailVerification(mail: EmailVerificationMail): Promise<void>;
  sendNotification(mail: NotificationMail): Promise<void>;
}

interface Content {
  subject: string;
  text: string;
  html: string;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function resetEmail({ link, expiresInMinutes }: PasswordResetMail): Content {
  const subject = 'إعادة تعيين كلمة المرور — مالي';
  const text = [
    'مرحباً،',
    '',
    'وصلنا طلب لإعادة تعيين كلمة مرور حسابك في «مالي». لتعيين كلمة مرور جديدة افتح الرابط التالي:',
    link,
    '',
    `الرابط صالح لمدة ${expiresInMinutes} دقيقة ويُستخدم مرة واحدة فقط.`,
    'إذا لم تطلب ذلك فتجاهل هذه الرسالة، ولن يتغير شيء في حسابك.',
  ].join('\n');
  const html = `<!doctype html><html lang="ar" dir="rtl"><body style="margin:0;background:#f1f5f9;font-family:Tahoma,Arial,sans-serif;color:#0f172a">
<div style="max-width:480px;margin:32px auto;background:#ffffff;border-radius:16px;padding:28px;text-align:right">
  <div style="width:44px;height:44px;border-radius:12px;background:#0f766e;color:#fff;font-size:24px;font-weight:bold;line-height:44px;text-align:center">م</div>
  <h1 style="font-size:18px;margin:20px 0 8px">إعادة تعيين كلمة المرور</h1>
  <p style="font-size:14px;line-height:1.8;color:#475569;margin:0 0 20px">وصلنا طلب لإعادة تعيين كلمة مرور حسابك في «مالي». اضغط الزر لتعيين كلمة مرور جديدة.</p>
  <a href="${escapeHtml(link)}" style="display:inline-block;background:#0f766e;color:#fff;text-decoration:none;font-weight:bold;font-size:14px;padding:12px 22px;border-radius:10px">تعيين كلمة مرور جديدة</a>
  <p style="font-size:12px;line-height:1.8;color:#64748b;margin:20px 0 0">الرابط صالح لمدة ${expiresInMinutes} دقيقة ويُستخدم مرة واحدة فقط. إذا لم تطلب ذلك فتجاهل هذه الرسالة، ولن يتغير شيء في حسابك.</p>
</div></body></html>`;
  return { subject, text, html };
}

function verificationEmail({ link, expiresInHours }: EmailVerificationMail): Content {
  const subject = 'تأكيد البريد الإلكتروني — مالي';
  const text = ['مرحباً،', '', 'لتأكيد بريدك الإلكتروني في «مالي» افتح الرابط التالي:', link, '', `الرابط صالح لمدة ${expiresInHours} ساعة ويُستخدم مرة واحدة.`, 'إذا لم تنشئ حساباً فتجاهل هذه الرسالة.'].join('\n');
  const html = `<!doctype html><html lang="ar" dir="rtl"><body style="margin:0;background:#f1f5f9;font-family:Tahoma,Arial,sans-serif;color:#0f172a">
<div style="max-width:480px;margin:32px auto;background:#ffffff;border-radius:16px;padding:28px;text-align:right">
  <div style="width:44px;height:44px;border-radius:12px;background:#0f766e;color:#fff;font-size:24px;font-weight:bold;line-height:44px;text-align:center">م</div>
  <h1 style="font-size:18px;margin:20px 0 8px">تأكيد البريد الإلكتروني</h1>
  <p style="font-size:14px;line-height:1.8;color:#475569;margin:0 0 20px">اضغط الزر لتأكيد أن هذا البريد يخص حسابك في «مالي».</p>
  <a href="${escapeHtml(link)}" style="display:inline-block;background:#0f766e;color:#fff;text-decoration:none;font-weight:bold;font-size:14px;padding:12px 22px;border-radius:10px">تأكيد البريد</a>
  <p style="font-size:12px;line-height:1.8;color:#64748b;margin:20px 0 0">الرابط صالح لمدة ${expiresInHours} ساعة ويُستخدم مرة واحدة. إذا لم تنشئ حساباً فتجاهل هذه الرسالة.</p>
</div></body></html>`;
  return { subject, text, html };
}

function notificationEmail({ title, message, link, preferencesLink }: NotificationMail): Content {
  const subject = `${title} — مالي`;
  const text = [title, '', message, ...(link ? ['', link] : []), '', `لإيقاف رسائل البريد هذه: ${preferencesLink}`].join('\n');
  const button = link
    ? `<a href="${escapeHtml(link)}" style="display:inline-block;background:#0f766e;color:#fff;text-decoration:none;font-weight:bold;font-size:14px;padding:12px 22px;border-radius:10px">فتح في مالي</a>`
    : '';
  const html = `<!doctype html><html lang="ar" dir="rtl"><body style="margin:0;background:#f1f5f9;font-family:Tahoma,Arial,sans-serif;color:#0f172a">
<div style="max-width:480px;margin:32px auto;background:#ffffff;border-radius:16px;padding:28px;text-align:right">
  <div style="width:44px;height:44px;border-radius:12px;background:#0f766e;color:#fff;font-size:24px;font-weight:bold;line-height:44px;text-align:center">م</div>
  <h1 style="font-size:18px;margin:20px 0 8px">${escapeHtml(title)}</h1>
  <p style="font-size:14px;line-height:1.8;color:#475569;margin:0 0 20px;white-space:pre-line">${escapeHtml(message)}</p>
  ${button}
  <p style="font-size:12px;line-height:1.8;color:#64748b;margin:20px 0 0">وصلتك هذه الرسالة لأن إشعارات البريد مفعّلة في حسابك. يمكنك إيقافها من <a href="${escapeHtml(preferencesLink)}" style="color:#0f766e">إعدادات الإشعارات</a>.</p>
</div></body></html>`;
  return { subject, text, html };
}

/** One transport (SMTP or HTTP API) behind every kind of email. */
function mailerFrom(send: (to: string, content: Content) => Promise<void>): Mailer {
  return {
    enabled: true,
    sendPasswordReset: (mail) => send(mail.to, resetEmail(mail)),
    sendEmailVerification: (mail) => send(mail.to, verificationEmail(mail)),
    sendNotification: (mail) => send(mail.to, notificationEmail(mail)),
  };
}

// ---------------------------------------------------------------- SMTP (Gmail)

export interface SmtpConfig {
  host: string;
  port: number;
  /** Implicit TLS (port 465); otherwise STARTTLS is required. */
  secure: boolean;
  user: string;
  pass: string;
}

const GMAIL_HOST = /(^|\.)(gmail|googlemail)\.com$/i;

/**
 * SMTP settings from the environment: SMTP_USER and SMTP_PASS (both required),
 * SMTP_HOST (default smtp.gmail.com) and SMTP_PORT (default 465). Gmail only
 * accepts an App Password here (16 letters, shown in groups of four; spaces
 * are removed), never the account's normal password. Invalid settings switch
 * SMTP off with a warning instead of stopping the whole application.
 */
export function smtpConfigFrom(env: NodeJS.ProcessEnv): { smtp: SmtpConfig | null; warning: string | null } {
  const user = env.SMTP_USER?.trim() ?? '';
  const pass = (env.SMTP_PASS ?? '').replace(/\s+/g, '');
  if (!user && !pass) return { smtp: null, warning: null };
  const off = (why: string) => ({ smtp: null, warning: `Email via SMTP is off: ${why}` });
  if (!user || !pass) return off('set both SMTP_USER and SMTP_PASS');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user)) return off('SMTP_USER must be an email address');
  const host = env.SMTP_HOST?.trim() || 'smtp.gmail.com';
  const port = Number(env.SMTP_PORT ?? 465);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return off('SMTP_PORT must be a port number such as 465 or 587');
  if (GMAIL_HOST.test(host) && !/^[a-z]{16}$/i.test(pass)) {
    return off('Gmail needs an App Password in SMTP_PASS (16 letters, from myaccount.google.com/apppasswords), not the account password');
  }
  return { smtp: { host, port, secure: port === 465, user, pass }, warning: null };
}

export function smtpMailer(smtp: SmtpConfig, from: string): Mailer {
  // Pooled: one sign-in, several messages per connection (a delivery run sends in small parallel batches).
  const transport = createTransport({
    pool: true,
    maxConnections: 3,
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    requireTLS: !smtp.secure,
    auth: { user: smtp.user, pass: smtp.pass },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
  return mailerFrom(async (to, { subject, text, html }) => {
    await transport.sendMail({ from, to, subject, text, html });
  });
}

// ---------------------------------------------------------------- Resend (HTTP API)

export function resendMailer(apiKey: string, from: string): Mailer {
  const send = async (to: string, { subject, text, html }: Content) => {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [to], subject, text, html }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Resend rejected the email (HTTP ${res.status}): ${(await res.text()).slice(0, 300)}`);
  };
  return mailerFrom(send);
}

/** Development fallback: the link goes to the server console. */
export const consoleMailer: Mailer = {
  enabled: true,
  async sendPasswordReset({ to, link }) {
    process.stdout.write(`\n[dev mail] Password reset for ${to}:\n  ${link}\n\n`);
  },
  async sendEmailVerification({ to, link }) {
    process.stdout.write(`\n[dev mail] Email verification for ${to}:\n  ${link}\n\n`);
  },
  async sendNotification({ to, title, link }) {
    process.stdout.write(`\n[dev mail] Notification for ${to}: ${title}${link ? `\n  ${link}` : ''}\n\n`);
  },
};

/** Production without email configured: nothing is sent and the link is never logged. */
export const disabledMailer: Mailer = {
  enabled: false,
  async sendPasswordReset() {
    console.error('Password reset requested but email is not configured (set SMTP_USER and SMTP_PASS, or RESEND_API_KEY).');
  },
  async sendEmailVerification() {
    throw new Error('Email is not configured (set SMTP_USER and SMTP_PASS, or RESEND_API_KEY).');
  },
  async sendNotification() {
    throw new Error('Email is not configured (set SMTP_USER and SMTP_PASS, or RESEND_API_KEY).');
  },
};
