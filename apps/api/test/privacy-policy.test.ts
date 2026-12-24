/**
 * The privacy policy's deployment facts: read from the configuration (provider
 * names and the platform's own sender address only — never a key, a password,
 * a connection string or the database host), served publicly. Also the error
 * messages people see: a foreign-key failure says which of its two cases
 * happened, and "nothing was saved" is said only inside a rolled-back request.
 */
import { privacyPolicy } from '@pfm/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { toErrorResponse } from '../src/lib/errors';
import { databaseHostOf, privacyFactsFrom, senderAddress } from '../src/lib/privacy-facts';
import { type TestContext, createTestContext } from './helpers';

const base = { VERCEL: '1', VERCEL_PROJECT_PRODUCTION_URL: 'mally.example.com', SECURITY_LOG_SECRET: 'test-security-log-secret-0123456789abcdef', MFA_ENCRYPTION_KEY: 'ab'.repeat(32) };

describe('privacy facts from the configuration', () => {
  it('names the configured providers and the sender address — and nothing secret', () => {
    const env = {
      ...base,
      DATABASE_URL: 'postgres://owner:db-secret-pass@ep-cool-1234.eu-central-1.aws.neon.tech/app?sslmode=require',
      SMTP_USER: 'mally.system@gmail.com',
      SMTP_PASS: 'abcdabcdabcdabcd',
      GEMINI_API_KEY: 'gemini-secret-key',
      AI_MODEL: 'gemini-2.5-flash',
    };
    const facts = privacyFactsFrom(loadConfig(env), { vercel: true });
    expect(facts).toEqual({ contactEmail: 'mally.system@gmail.com', aiProvider: 'gemini', aiFreeTier: false, emailProvider: 'gmail', databaseHost: 'neon', hosting: 'vercel', marketData: null, push: false });
    const text = JSON.stringify(facts);
    for (const secret of ['db-secret-pass', 'abcdabcd', 'gemini-secret-key', 'ep-cool-1234', 'owner']) expect(text).not.toContain(secret);
    // A paid key: the policy does not speak of a free tier.
    expect(JSON.stringify(privacyPolicy(facts))).not.toContain('الباقة المجانية');
  });

  it('a free-tier key (AI_FREE_TIER): the policy says the provider may use what it receives to improve its products', () => {
    const facts = privacyFactsFrom(loadConfig({ ...base, DATABASE_URL: 'postgres://u:p@db.internal/app', GEMINI_API_KEY: 'k', AI_FREE_TIER: 'true' }), { vercel: true });
    expect(facts).toMatchObject({ aiProvider: 'gemini', aiFreeTier: true });
    const text = JSON.stringify(privacyPolicy(facts));
    expect(text).toContain('يعمل المساعد حالياً على الباقة المجانية من Google Gemini (Google LLC)');
    expect(text).toContain('لتحسين منتجاته');
  });

  it('nothing configured: no contact, no AI, no email; the policy says so', () => {
    const facts = privacyFactsFrom(loadConfig({ ...base, DATABASE_URL: 'postgres://u:p@db.internal/app' }), { vercel: true });
    expect(facts).toMatchObject({ contactEmail: null, aiProvider: null, emailProvider: null, databaseHost: 'other' });
    const text = JSON.stringify(privacyPolicy(facts));
    expect(text).toContain('المساعد غير مفعّل حالياً');
    expect(text).toContain('لم يُضبط عنوان بريد للتواصل بعد');
    expect(text).not.toMatch(/Gemini|Anthropic|OpenAI|Resend|Gmail/);
  });

  it('reads the sender address from MAIL_FROM and ignores the shared test sender', () => {
    expect(senderAddress('Mally System <Privacy@Example.com>')).toBe('privacy@example.com');
    expect(senderAddress('privacy@example.com')).toBe('privacy@example.com');
    expect(senderAddress('مالي <onboarding@resend.dev>')).toBeNull();
    expect(senderAddress('not an address')).toBeNull();
  });

  it('labels the database host without revealing it', () => {
    expect(databaseHostOf(undefined)).toBe('local');
    expect(databaseHostOf('postgres://u:p@aws-0-eu.pooler.supabase.com:6543/postgres')).toBe('supabase');
    expect(databaseHostOf('postgres://u:p@ep-x.us-east-1.postgres.vercel-storage.com/verceldb')).toBe('vercel');
    expect(databaseHostOf('postgres://u:p@10.0.0.5/app')).toBe('other');
    expect(databaseHostOf('not a url')).toBe('other');
  });

  it('an OpenAI-compatible endpoint is named as such, not as OpenAI', () => {
    const facts = privacyFactsFrom(loadConfig({ ...base, DATABASE_URL: 'postgres://u:p@db/app', AI_PROVIDER: 'openai', AI_API_KEY: 'k', AI_BASE_URL: 'https://llm.example.com/v1', AI_MODEL: 'm' }));
    expect(facts.aiProvider).toBe('openai_compatible');
    expect(facts.hosting).toBe('self_hosted');
  });
});

describe('GET /api/legal/privacy', () => {
  let ctx: TestContext;
  beforeEach(async () => {
    ctx = await createTestContext();
  });
  afterEach(() => ctx.close());

  it('is public and returns the facts', async () => {
    const res = await ctx.request('GET', '/api/legal/privacy', undefined, '');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ contactEmail: null, aiProvider: null, emailProvider: null, databaseHost: 'local', hosting: 'self_hosted', marketData: null, push: false });
  });
});

describe('error messages', () => {
  it('a foreign-key failure says whether the item is in use or no longer exists', () => {
    const inUse = toErrorResponse({ code: '23503', message: 'update or delete on table "wallets" violates foreign key constraint', detail: 'Key (id)=(3) is still referenced from table "expense_transactions".' });
    expect(inUse.body.error.message).toMatch(/لأن سجلات أخرى تستخدمه/);
    const missing = toErrorResponse({ code: '23503', message: 'insert or update on table "expense_transactions" violates foreign key constraint', detail: 'Key (wallet_id)=(99) is not present in table "wallets".' });
    expect(missing.body.error.message).toMatch(/لم يعد موجوداً/);
    expect(inUse.status).toBe(422);
  });

  it('an unexpected failure outside a request transaction doesn’t claim nothing was saved', () => {
    expect(toErrorResponse(new Error('boom'))).toEqual({ status: 500, body: { error: { code: 'INTERNAL_ERROR', message: 'حدث خطأ غير متوقع. حاول مرة أخرى بعد قليل.' } } });
  });
});
