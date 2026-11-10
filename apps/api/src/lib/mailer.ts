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
import type { AppLanguage, NotificationCategory } from '@pfm/shared';
import { translateText } from '@pfm/shared';
import { createTransport } from 'nodemailer';
import { BRAND, type EmailLayout, type EmailTone, renderEmail } from './email-template';

/** Each email is written in its recipient's language (the account's setting; Arabic when unknown). */
interface Localized {
  lang?: AppLanguage;
}

export interface PasswordResetMail extends Localized {
  to: string;
  link: string;
  expiresInMinutes: number;
}

export interface EmailVerificationMail extends Localized {
  to: string;
  link: string;
  expiresInHours: number;
}

/** A notification sent by email: the same title and text as in the app, with a button back to it. */
export interface NotificationMail extends Localized {
  to: string;
  /** As stored (Arabic); written in the recipient's language when sent. */
  title: string;
  message: string;
  /** Absolute link into the app (or null). */
  link: string | null;
  /** Where the recipient turns these emails off. */
  preferencesLink: string;
  /** What kind of notice it is (its look and label); a plain notice without them. */
  category?: NotificationCategory;
  type?: string;
}

export interface Mailer {
  /** false: nothing can be sent (production without an email provider). */
  enabled: boolean;
  sendPasswordReset(mail: PasswordResetMail): Promise<void>;
  sendEmailVerification(mail: EmailVerificationMail): Promise<void>;
  sendNotification(mail: NotificationMail): Promise<void>;
}

export interface Content {
  subject: string;
  text: string;
  html: string;
}

/** Arabic and English side by side; the email takes its recipient's. */
const L = (ar: string, en: string) => ({ ar, en });
type Copy = ReturnType<typeof L>;
const fill = (s: string, vars: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));

function build(lang: AppLanguage, subject: string, layout: Omit<EmailLayout, 'lang'>): Content {
  return { subject: `${subject} — ${BRAND[lang]}`, ...renderEmail({ lang, ...layout }) };
}

const RESET = {
  subject: L('إعادة تعيين كلمة المرور', 'Reset your password'),
  eyebrow: L('أمان الحساب', 'Account security'),
  heading: L('إعادة تعيين كلمة المرور', 'Reset your password'),
  preheader: L('رابط لتعيين كلمة مرور جديدة لحسابك، صالح لمدة {n} دقيقة.', 'A link to set a new password for your account, valid for {n} minutes.'),
  hello: L('مرحباً،', 'Hello,'),
  body: L('وصلنا طلب لإعادة تعيين كلمة مرور حسابك في «مالي». اضغط الزر لتعيين كلمة مرور جديدة.', 'We received a request to reset the password of your Mally account. Press the button to set a new password.'),
  validFor: L('صلاحية الرابط', 'Link valid for'),
  minutes: L('{n} دقيقة', '{n} minutes'),
  use: L('الاستخدام', 'Use'),
  once: L('مرة واحدة فقط', 'Once only'),
  cta: L('تعيين كلمة مرور جديدة', 'Set a new password'),
  ignore: L('إذا لم تطلب ذلك فتجاهل هذه الرسالة، ولن يتغير شيء في حسابك.', 'If you didn’t ask for this, ignore this email — nothing in your account changes.'),
  share: L('لا تشارك هذا الرابط مع أي أحد: من يفتحه يستطيع تغيير كلمة مرورك.', 'Don’t share this link with anyone: whoever opens it can change your password.'),
  reason: L('وصلتك هذه الرسالة لأن أحداً طلب إعادة تعيين كلمة مرور حسابك في «مالي».', 'You received this email because a password reset was requested for your Mally account.'),
};

export function resetEmail({ link, expiresInMinutes, lang = 'ar' }: PasswordResetMail): Content {
  const c = (x: Copy) => fill(x[lang], { n: expiresInMinutes });
  return build(lang, c(RESET.subject), {
    tone: 'security',
    eyebrow: c(RESET.eyebrow),
    heading: c(RESET.heading),
    preheader: c(RESET.preheader),
    paragraphs: [c(RESET.hello), c(RESET.body)],
    details: [
      { label: c(RESET.validFor), value: c(RESET.minutes) },
      { label: c(RESET.use), value: c(RESET.once) },
    ],
    cta: { label: c(RESET.cta), url: link },
    notes: [c(RESET.ignore), c(RESET.share)],
    footer: { reason: c(RESET.reason) },
  });
}

const VERIFY = {
  subject: L('تأكيد البريد الإلكتروني', 'Confirm your email'),
  eyebrow: L('تأكيد الحساب', 'Account confirmation'),
  heading: L('أكّد بريدك الإلكتروني', 'Confirm your email address'),
  preheader: L('أكّد بريدك لحماية حسابك في «مالي» — الرابط صالح لمدة {n} ساعة.', 'Confirm your email to protect your Mally account — the link is valid for {n} hours.'),
  hello: L('مرحباً،', 'Hello,'),
  body: L(
    'اضغط الزر لتأكيد أن هذا البريد يخص حسابك في «مالي». التأكيد يحمي حسابك ويتيح لك استعادته إذا نسيت كلمة المرور.',
    'Press the button to confirm that this address belongs to your Mally account. Confirming protects your account and lets you recover it if you forget your password.',
  ),
  email: L('البريد', 'Email'),
  validFor: L('صلاحية الرابط', 'Link valid for'),
  hours: L('{n} ساعة', '{n} hours'),
  cta: L('تأكيد البريد', 'Confirm email'),
  once: L('الرابط يُستخدم مرة واحدة. إذا لم تنشئ حساباً في «مالي» فتجاهل هذه الرسالة.', 'The link works once. If you didn’t create a Mally account, ignore this email.'),
  reason: L('وصلتك هذه الرسالة لتأكيد بريد حساب في «مالي».', 'You received this email to confirm the address of a Mally account.'),
};

export function verificationEmail({ to, link, expiresInHours, lang = 'ar' }: EmailVerificationMail): Content {
  const c = (x: Copy) => fill(x[lang], { n: expiresInHours });
  return build(lang, c(VERIFY.subject), {
    tone: 'brand',
    eyebrow: c(VERIFY.eyebrow),
    heading: c(VERIFY.heading),
    preheader: c(VERIFY.preheader),
    paragraphs: [c(VERIFY.hello), c(VERIFY.body)],
    details: [
      { label: c(VERIFY.email), value: to },
      { label: c(VERIFY.validFor), value: c(VERIFY.hours) },
    ],
    cta: { label: c(VERIFY.cta), url: link },
    notes: [c(VERIFY.once)],
    footer: { reason: c(VERIFY.reason) },
  });
}

/** How each kind of notice looks: its state, label and button. */
function notificationKind(category: NotificationCategory | undefined, type: string | undefined): { tone: EmailTone; eyebrow: Copy; cta: Copy } {
  const open = L('فتح في مالي', 'Open in Mally');
  const review = L('مراجعة أمان الحساب', 'Review account security');
  if (category === 'security') {
    return type === 'password_changed' || type === 'password_reset'
      ? { tone: 'success', eyebrow: L('تأكيد أمني', 'Security confirmation'), cta: review }
      : { tone: 'security', eyebrow: L('تنبيه أمني', 'Security alert'), cta: review };
  }
  if (category === 'certificates') return { tone: 'brand', eyebrow: L('تذكير الشهادات', 'Certificate reminder'), cta: open };
  if (category === 'financial') return { tone: 'brand', eyebrow: L('ملخصك المالي', 'Your financial summary'), cta: open };
  if (type === 'welcome') return { tone: 'success', eyebrow: L('مرحباً بك', 'Welcome'), cta: L('ابدأ الآن', 'Get started') };
  if (type === 'maintenance') return { tone: 'warning', eyebrow: L('صيانة', 'Maintenance'), cta: open };
  if (type === 'product_update') return { tone: 'brand', eyebrow: L('جديد في مالي', 'New in Mally'), cta: open };
  if (type === 'announcement') return { tone: 'brand', eyebrow: L('إعلان', 'Announcement'), cta: open };
  return { tone: 'brand', eyebrow: L('إشعار', 'Notification'), cta: open };
}

const NOTICE = {
  neverAsk: L('لن نطلب منك أبداً كلمة المرور أو رمز التحقق عبر البريد أو الهاتف.', 'We will never ask for your password or a verification code by email or phone.'),
  reason: L('وصلتك هذه الرسالة لأن إشعارات البريد مفعّلة في حسابك.', 'You received this email because email notifications are on in your account.'),
  manage: L('إدارة إشعارات البريد', 'Manage email notifications'),
};

export function notificationEmail({ title, message, link, preferencesLink, category, type, lang = 'ar' }: NotificationMail): Content {
  const kind = notificationKind(category, type);
  const heading = translateText(title, lang);
  const body = translateText(message, lang);
  return build(lang, heading, {
    tone: kind.tone,
    eyebrow: kind.eyebrow[lang],
    heading,
    preheader: body.split('\n')[0]!.slice(0, 140),
    paragraphs: [body],
    ...(link ? { cta: { label: kind.cta[lang], url: link } } : {}),
    notes: category === 'security' ? [NOTICE.neverAsk[lang]] : [],
    footer: { reason: NOTICE.reason[lang], link: { label: NOTICE.manage[lang], url: preferencesLink } },
  });
}

const TEST = {
  subject: L('رسالة تجريبية', 'Test email'),
  eyebrow: L('اختبار البريد', 'Email test'),
  heading: L('البريد يعمل بنجاح', 'Email is working'),
  preheader: L('رسالة تجريبية من «مالي» للتأكد من أن إرسال البريد يعمل.', 'A test email from Mally confirming that sending email works.'),
  body: L(
    'هذه رسالة تجريبية من «مالي» للتأكد من أن إرسال البريد يعمل كما يجب. لا يلزمك فعل أي شيء.',
    'This is a test email from Mally confirming that email delivery works as it should. There is nothing you need to do.',
  ),
  sentAt: L('وقت الإرسال', 'Sent at'),
  cta: L('فتح مالي', 'Open Mally'),
  reason: L('أُرسلت هذه الرسالة يدوياً لاختبار إعدادات البريد.', 'This email was sent manually to test the email settings.'),
};

/** A manual check of the email settings (sent by an operator to an address they control). */
export function testEmail({ lang = 'ar', appUrl, sentAt }: { lang?: AppLanguage; appUrl: string; sentAt: string }): Content {
  return build(lang, TEST.subject[lang], {
    tone: 'success',
    eyebrow: TEST.eyebrow[lang],
    heading: TEST.heading[lang],
    preheader: TEST.preheader[lang],
    paragraphs: [TEST.body[lang]],
    details: [{ label: TEST.sentAt[lang], value: sentAt }],
    cta: { label: TEST.cta[lang], url: appUrl },
    footer: { reason: TEST.reason[lang] },
  });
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
    try {
      await transport.sendMail({ from, to, subject, text, html });
    } catch (err) {
      // A pooled connection can be closed while the server is idle (or a serverless function is frozen):
      // one more try on a fresh connection. Sign-in and address errors are not retried.
      if (!isTransientMailError(err)) throw err;
      await transport.sendMail({ from, to, subject, text, html });
    }
  });
}

/** Connection-level SMTP failures worth one retry (not EAUTH / EENVELOPE / a 5xx answer). */
export function isTransientMailError(err: unknown): boolean {
  const { code, responseCode } = (err ?? {}) as { code?: string; responseCode?: number };
  if (typeof responseCode === 'number' && responseCode >= 500) return false;
  return ['ECONNECTION', 'ESOCKET', 'ETIMEDOUT', 'ECONNRESET', 'EPIPE', 'ECONNREFUSED'].includes(code ?? '') || (typeof responseCode === 'number' && responseCode >= 400 && responseCode < 500);
}

/**
 * A mail failure described for the server log, without anything secret: the
 * error code (EAUTH = the provider refused the sign-in, ECONNECTION / ETIMEDOUT
 * = couldn't reach it, EENVELOPE = an address was refused…), the SMTP command
 * and response code, and the provider's answer with addresses removed.
 */
export function describeMailError(err: unknown): { code: string; responseCode?: number; command?: string; detail: string } {
  const e = (err ?? {}) as { code?: string; responseCode?: number; command?: string; message?: string; response?: string };
  const text = String(e.response ?? e.message ?? err).replace(/[^\s<>"'@]+@[^\s<>"'@]+/g, '<address>').slice(0, 240);
  return { code: e.code ?? 'UNKNOWN', ...(e.responseCode ? { responseCode: e.responseCode } : {}), ...(e.command ? { command: e.command } : {}), detail: text };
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
