/**
 * Outgoing email (password reset links).
 *
 * Production: Resend's HTTP API (RESEND_API_KEY, MAIL_FROM). Without a key, local
 * development prints the link to the server console instead. Production never
 * logs it, because a reset link grants access to the account.
 */
export interface PasswordResetMail {
  to: string;
  link: string;
  expiresInMinutes: number;
}

export interface Mailer {
  sendPasswordReset(mail: PasswordResetMail): Promise<void>;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function resetEmail({ link, expiresInMinutes }: PasswordResetMail) {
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

export function resendMailer(apiKey: string, from: string): Mailer {
  return {
    async sendPasswordReset(mail) {
      const { subject, text, html } = resetEmail(mail);
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to: [mail.to], subject, text, html }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`Resend rejected the email (HTTP ${res.status}): ${(await res.text()).slice(0, 300)}`);
    },
  };
}

/** Development fallback: the link goes to the server console. */
export const consoleMailer: Mailer = {
  async sendPasswordReset({ to, link }) {
    process.stdout.write(`\n[dev mail] Password reset for ${to}:\n  ${link}\n\n`);
  },
};

/** Production without email configured: nothing is sent and the link is never logged. */
export const disabledMailer: Mailer = {
  async sendPasswordReset() {
    console.error('Password reset requested but email is not configured (set RESEND_API_KEY and MAIL_FROM).');
  },
};
