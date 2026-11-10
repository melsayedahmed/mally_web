/**
 * Mail delivery failures: a dropped SMTP connection is retried once on a
 * fresh one, a refused sign-in or address is not (it would fail again), and
 * the failure is described for the server log without addresses or secrets.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sendMail = vi.fn();
vi.mock('nodemailer', () => ({ createTransport: () => ({ sendMail }) }));

const { describeMailError, isTransientMailError, smtpMailer } = await import('../src/lib/mailer');

const smtpError = (code: string, responseCode?: number, message = 'failed') => Object.assign(new Error(message), { code, responseCode });
const mailer = () => smtpMailer({ host: 'smtp.gmail.com', port: 465, secure: true, user: 'system@example.com', pass: 'abcdabcdabcdabcd' }, 'Mally <system@example.com>');
const verification = { to: 'sara@example.com', link: 'https://app.example/verify-email#token=abc', expiresInHours: 48, lang: 'ar' as const };

beforeEach(() => sendMail.mockReset());

describe('which failures are worth one more try', () => {
  it('connection drops and temporary (4xx) answers: yes', () => {
    for (const e of [smtpError('ECONNECTION'), smtpError('ESOCKET'), smtpError('ETIMEDOUT'), smtpError('ECONNRESET'), smtpError('EPROTOCOL', 421)]) expect(isTransientMailError(e)).toBe(true);
  });
  it('a refused sign-in, a refused address or a permanent (5xx) answer: no', () => {
    for (const e of [smtpError('EAUTH', 535), smtpError('EENVELOPE', 550), smtpError('EMESSAGE', 552), new Error('plain'), null]) expect(isTransientMailError(e)).toBe(false);
  });
});

describe('SMTP delivery', () => {
  it('a dropped pooled connection: sent on the second try', async () => {
    sendMail.mockRejectedValueOnce(smtpError('ECONNRESET')).mockResolvedValueOnce({});
    await mailer().sendEmailVerification(verification);
    expect(sendMail).toHaveBeenCalledTimes(2);
  });
  it('a refused sign-in: fails at once (no retry)', async () => {
    sendMail.mockRejectedValueOnce(smtpError('EAUTH', 535)).mockResolvedValueOnce({});
    await expect(mailer().sendEmailVerification(verification)).rejects.toMatchObject({ code: 'EAUTH' });
    expect(sendMail).toHaveBeenCalledTimes(1);
  });
});

describe('the failure as the server log records it', () => {
  it('code, response code and command, with addresses removed', () => {
    const err = Object.assign(new Error('Invalid login'), { code: 'EAUTH', responseCode: 535, command: 'AUTH PLAIN', response: '535-5.7.8 Username and Password not accepted for system@example.com' });
    const d = describeMailError(err);
    expect(d).toEqual({ code: 'EAUTH', responseCode: 535, command: 'AUTH PLAIN', detail: '535-5.7.8 Username and Password not accepted for <address>' });
  });
  it('an HTTP provider (Resend) rejection keeps its status, not the recipient', () => {
    const d = describeMailError(new Error('Resend rejected the email (HTTP 403): You can only send testing emails to your own email address (owner@example.com)'));
    expect(d.code).toBe('UNKNOWN');
    expect(d.detail).toContain('HTTP 403');
    expect(d.detail).not.toContain('owner@example.com');
  });
});
