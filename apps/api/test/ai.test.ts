/**
 * AI assistant: honest unavailability without a provider, consent, the
 * deterministic snapshot, strict per-account data scope (nothing of another
 * account or personal details reaches the provider), conversations and
 * their isolation, limits, provider error handling and key secrecy.
 *
 * The provider here is a recording test double; production uses the real
 * provider configured by environment variables.
 */
import { today } from '@pfm/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type AiChatMessage, type AiProvider, aiConfigFrom, createAiProvider } from '../src/ai/provider';
import { HttpError } from '../src/lib/errors';
import { DEFAULT_RATE_LIMITS } from '../src/lib/rate-limit';
import { TEST_PASSWORD, type TestContext, type TestContextOptions, type TestUser, createTestContext, createWallet, idOf, testPhone } from './helpers';

let ctx: TestContext;
afterEach(async () => {
  vi.unstubAllGlobals();
  await ctx?.close();
  ctx = undefined as unknown as TestContext;
});

interface Call {
  system: string;
  messages: AiChatMessage[];
  maxTokens: number;
}
function recordingProvider(text = 'هذه إجابة من مزود الاختبار.', tokens = { input: 100, output: 50 }) {
  const calls: Call[] = [];
  const provider: AiProvider = {
    name: 'test',
    model: 'test-model',
    async complete(input) {
      calls.push(input);
      return { text, inputTokens: tokens.input, outputTokens: tokens.output };
    },
  };
  return { provider, calls };
}

const TODAY = today();
const as = (u: TestUser) => ({
  get: (url: string) => ctx.request('GET', url, undefined, u.cookie),
  post: (url: string, body: unknown = {}) => ctx.request('POST', url, body, u.cookie),
  del: (url: string) => ctx.request('DELETE', url, undefined, u.cookie),
});
const consent = (u: TestUser = ctx.user) => as(u).post('/api/ai/consent', { accept: true });
const ask = (question: string, conversationId?: number, u: TestUser = ctx.user) => as(u).post('/api/ai/ask', { question, ...(conversationId ? { conversationId } : {}) });
const messageCount = async () => (await ctx.rawDb.query<{ n: number }>('SELECT count(*)::int AS n FROM ai_messages')).rows[0]!.n;

async function open(options: TestContextOptions = {}) {
  ctx = await createTestContext(options);
}

describe('without a provider', () => {
  it('reports unavailable and never produces or stores an answer', async () => {
    await open();
    const status = await ctx.get('/api/ai/status');
    expect(status.body.data).toMatchObject({ available: false, model: null });
    expect((await ctx.get('/api/config')).body.data.features.ai).toBe(false);
    await consent();
    const res = await ask('لخّص وضعي المالي');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('AI_UNAVAILABLE');
    expect(await messageCount()).toBe(0);
    // The deterministic figures are still available (no AI involved).
    expect((await ctx.get('/api/ai/snapshot')).status).toBe(200);
  });
});

describe('consent', () => {
  it('nothing is sent until the account opts in; opting out stops it again', async () => {
    const { provider, calls } = recordingProvider();
    await open({ aiProvider: provider });
    expect((await ctx.get('/api/ai/status')).body.data).toMatchObject({ available: true, consented: false, model: 'test-model' });
    const before = await ask('كم صرفت؟');
    expect(before.status).toBe(403);
    expect(before.body.error.code).toBe('AI_CONSENT_REQUIRED');
    expect(calls).toHaveLength(0);

    expect((await ctx.post('/api/ai/consent', { accept: false })).status).toBe(400);
    expect((await consent()).body.data.consented).toBe(true);
    expect((await ask('كم صرفت؟')).status).toBe(200);
    expect((await ctx.del('/api/ai/consent')).body.data.consented).toBe(false);
    expect((await ask('كم صرفت؟')).status).toBe(403);
    expect(calls).toHaveLength(1);
  });
});

describe('the snapshot', () => {
  it('is calculated exactly from the account’s own records', async () => {
    await open();
    const wallet = await createWallet(ctx, 'محفظة المساعد', '1000.00', '2024-01-01');
    const salary = await idOf(ctx, 'income_sources', 'مرتب');
    const food = await idOf(ctx, 'expense_categories', 'أكل');
    expect((await ctx.post('/api/income', { date: TODAY, amount: '10000', walletId: wallet, incomeSourceId: salary })).status).toBe(201);
    expect((await ctx.post('/api/expenses', { date: TODAY, amount: '2000.10', walletId: wallet, categoryId: food })).status).toBe(201);
    expect((await ctx.post('/api/expenses', { date: TODAY, amount: '499.90', walletId: wallet, categoryId: food })).status).toBe(201);

    const s = (await ctx.get('/api/ai/snapshot')).body.data;
    expect(s.currency).toBe('EGP');
    expect(s.currentMonth).toMatchObject({ income: '10000.00', expenses: '2500.00', net: '7500.00', savingsRatePercent: '75.00' });
    expect(s.months).toHaveLength(12);
    expect(s.months.at(-1)).toEqual({ month: TODAY.slice(0, 7), income: '10000.00', expenses: '2500.00', net: '7500.00' });
    expect(s.categories[0]).toMatchObject({ name: 'أكل', thisMonth: '2500.00', sharePercent: '100.00' });
    expect(s.incomeSources[0]).toMatchObject({ name: 'مرتب', thisMonth: '10000.00' });
    const w = s.wallets.find((x: { name: string }) => x.name === 'محفظة المساعد');
    expect(w.balance).toBe('8500.00');
  });
});

describe('asking', () => {
  it('answers from the account’s own figures only — nothing of another account, no personal details or notes', async () => {
    const { provider, calls } = recordingProvider();
    await open({ aiProvider: provider });
    const b = await ctx.registerUser('b.secret@example.com', testPhone());
    const aWallet = await createWallet(ctx, 'محفظة أ', '0.00', '2024-01-01');
    const aFood = await idOf(ctx, 'expense_categories', 'أكل');
    await ctx.post('/api/expenses', { date: TODAY, amount: '777.77', walletId: aWallet, categoryId: aFood, description: 'وصف-خاص-أ', notes: 'ملاحظة-سرية-أ' });
    const bWallet = (await as(b).post('/api/wallets', { name: 'محفظة-ب-السرية', type: 'cash', openingBalance: '0.00', openingDate: '2024-01-01' })).body.data.id;
    const bCat = (await as(b).post('/api/categories', { name: 'تصنيف-ب-السري', color: '#123456' })).body.data.id;
    expect((await as(b).post('/api/expenses', { date: TODAY, amount: '999.99', walletId: bWallet, categoryId: bCat })).status).toBe(201);

    await consent();
    const res = await ask('لخّص وضعي المالي هذا الشهر');
    expect(res.status).toBe(200);
    expect(res.body.data.answer).toMatchObject({ role: 'assistant', content: 'هذه إجابة من مزود الاختبار.' });

    const sent = JSON.stringify(calls[0]);
    expect(sent).toContain('777.77');
    for (const foreign of ['999.99', 'محفظة-ب-السرية', 'تصنيف-ب-السري', 'b.secret@example.com']) expect(sent).not.toContain(foreign);
    for (const personal of [ctx.user.email, 'وصف-خاص-أ', 'ملاحظة-سرية-أ', TEST_PASSWORD]) expect(sent).not.toContain(personal);
    expect(calls[0]!.messages).toEqual([{ role: 'user', content: 'لخّص وضعي المالي هذا الشهر' }]);
  });

  it('keeps conversations: titles, history sent with follow-ups, listing and deleting', async () => {
    const { provider, calls } = recordingProvider();
    await open({ aiProvider: provider });
    await consent();
    const first = await ask('فين بصرف أكتر من اللازم؟');
    const conversationId = first.body.data.conversationId;
    const second = await ask('وإزاي أقلل ده؟', conversationId);
    expect(second.status).toBe(200);
    expect(calls[1]!.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(calls[1]!.messages[0]!.content).toBe('فين بصرف أكتر من اللازم؟');

    const list = (await ctx.get('/api/ai/conversations')).body.data;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: conversationId, title: 'فين بصرف أكتر من اللازم؟', messageCount: 4 });
    const detail = (await ctx.get(`/api/ai/conversations/${conversationId}`)).body.data;
    expect(detail.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);

    await ask('سؤال آخر');
    expect((await ctx.del(`/api/ai/conversations/${conversationId}`)).status).toBe(204);
    expect((await ctx.get('/api/ai/conversations')).body.data).toHaveLength(1);
    expect((await ctx.del('/api/ai/conversations')).body.data).toEqual({ deleted: 1 });
    expect(await messageCount()).toBe(0);
  });

  it('another account can’t read, continue or delete a conversation', async () => {
    const { provider, calls } = recordingProvider();
    await open({ aiProvider: provider });
    const b = await ctx.registerUser('b@example.com', testPhone());
    await consent();
    await consent(b);
    const conversationId = (await ask('سؤال خاص بالمستخدم أ')).body.data.conversationId;

    expect((await as(b).get('/api/ai/conversations')).body.data).toEqual([]);
    expect((await as(b).get(`/api/ai/conversations/${conversationId}`)).status).toBe(404);
    expect((await as(b).del(`/api/ai/conversations/${conversationId}`)).status).toBe(404);
    const hijack = await ask('أكمل', conversationId, b);
    expect(hijack.status).toBe(404);
    expect(calls).toHaveLength(1);
    expect((await ctx.get(`/api/ai/conversations/${conversationId}`)).body.data.messageCount).toBe(2);
  });

  it('a provider failure stores nothing and returns a clean message', async () => {
    const failing: AiProvider = {
      name: 'test',
      model: 'm',
      complete: async () => {
        throw new HttpError(503, 'AI_UNAVAILABLE', 'المساعد مشغول الآن، حاول بعد قليل');
      },
    };
    await open({ aiProvider: failing });
    await consent();
    const res = await ask('سؤال');
    expect(res.status).toBe(503);
    expect(res.body.error.message).toBe('المساعد مشغول الآن، حاول بعد قليل');
    expect(await messageCount()).toBe(0);
    expect((await ctx.get('/api/ai/conversations')).body.data).toEqual([]);
  });
});

describe('limits', () => {
  it('validates questions: size, control characters, unknown fields', async () => {
    const { provider, calls } = recordingProvider();
    await open({ aiProvider: provider });
    await consent();
    for (const body of [{ question: 'x'.repeat(2001) }, { question: '' }, { question: 'a\u0000b' }, { question: 'سؤال', userId: 5 }, { question: 'سؤال', conversationId: 'abc' }]) {
      expect((await ctx.post('/api/ai/ask', body)).status, JSON.stringify(body).slice(0, 40)).toBe(400);
    }
    const big = await ctx.inject({ method: 'POST', url: '/api/ai/ask', payload: { question: 'x'.repeat(20_000) } });
    expect([400, 413]).toContain(big.statusCode);
    expect(calls).toHaveLength(0);
  });

  it('per-minute rate limit with Retry-After', async () => {
    const { provider, calls } = recordingProvider();
    await open({ aiProvider: provider, rateLimits: { ...DEFAULT_RATE_LIMITS, aiMinute: { max: 2, windowSec: 60 } } });
    await consent();
    expect((await ask('سؤال ١')).status).toBe(200);
    expect((await ask('سؤال ٢')).status).toBe(200);
    const res = await ctx.inject({ method: 'POST', url: '/api/ai/ask', payload: { question: 'سؤال ٣' } });
    expect(res.statusCode).toBe(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(calls).toHaveLength(2);
  });

  it('daily token budget per account', async () => {
    const { provider, calls } = recordingProvider('إجابة', { input: 800, output: 400 });
    await open({ aiProvider: provider, aiLimits: { dailyTokens: 1000, maxOutputTokens: 500 } });
    await consent();
    expect((await ask('سؤال أول')).status).toBe(200);
    expect(calls[0]!.maxTokens).toBe(500);
    const res = await ask('سؤال ثاني');
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('AI_LIMIT_REACHED');
    expect(calls).toHaveLength(1);
    expect((await ctx.get('/api/ai/status')).body.data.usageToday).toEqual({ questions: 1, tokens: 1200 });
    // Another account has its own budget.
    const b = await ctx.registerUser('b@example.com', testPhone());
    await consent(b);
    expect((await ask('سؤال', undefined, b)).status).toBe(200);
  });

  it('questions a day per account (3 unless set): the status says so; a question that fails is not counted', async () => {
    let fail = true;
    const { provider: ok, calls } = recordingProvider();
    const provider: AiProvider = {
      ...ok,
      complete: async (input) => {
        if (fail) {
          fail = false;
          throw new HttpError(503, 'AI_UNAVAILABLE', 'المساعد مشغول الآن، حاول بعد قليل');
        }
        return ok.complete(input);
      },
    };
    await open({ aiProvider: provider });
    await consent();
    const status = (await ctx.get('/api/ai/status')).body.data;
    expect(status.limits.perDay).toBe(3);
    expect(status.freeTier).toBe(false);
    // The provider was busy: nothing is saved, the allowance is untouched.
    expect((await ask('سؤال فشل')).status).toBe(503);
    for (const q of ['سؤال ١', 'سؤال ٢', 'سؤال ٣']) expect((await ask(q)).status).toBe(200);
    const fourth = await ask('سؤال ٤');
    expect(fourth.status).toBe(429);
    expect(fourth.body.error.message).toBe('استخدمت أسئلتك المتاحة اليوم. يتجدد الحد غداً.');
    expect(calls).toHaveLength(3);
    expect((await ctx.get('/api/ai/status')).body.data.usageToday.questions).toBe(3);
    // Deleting the conversations doesn't give the questions back.
    expect((await as(ctx.user).del('/api/ai/conversations')).status).toBe(200);
    expect(await messageCount()).toBe(0);
    expect((await ctx.get('/api/ai/status')).body.data.usageToday.questions).toBe(3);
    expect((await ask('سؤال ٥')).status).toBe(429);
    expect(calls).toHaveLength(3);
  });

  it('the admin sees the requests against the provider\'s daily quota and today\'s questions — counts only', async () => {
    let fail = true;
    const { provider: ok } = recordingProvider();
    const provider: AiProvider = {
      ...ok,
      complete: async (input) => {
        if (fail) {
          fail = false;
          throw new HttpError(503, 'AI_UNAVAILABLE', 'المساعد مشغول الآن، حاول بعد قليل');
        }
        return ok.complete(input);
      },
    };
    await open({ aiProvider: provider, aiLimits: { dailyTokens: 60_000, maxOutputTokens: 1_200, dailyQuestions: 3, freeTier: true, dailyRequests: 500 } });
    // Accounts only see their own assistant; the usage page is the admin's.
    expect((await ctx.get('/api/admin/ai-usage')).status).toBe(403);
    await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [ctx.user.id]);
    const empty = (await ctx.get('/api/admin/ai-usage')).body.data;
    expect(empty).toMatchObject({ configured: true, model: 'test-model', freeTier: true, perUserDaily: 3, provider: { used: 0, failed: 0, limit: 500 }, today: { questions: 0, unanswered: 0, users: 0 } });
    // The provider's day: midnight Pacific time to the next one.
    const since = Date.parse(empty.provider.since);
    const resets = Date.parse(empty.provider.resetsAt);
    expect(since).toBeLessThanOrEqual(Date.now());
    expect(resets).toBeGreaterThan(Date.now());
    expect((resets - since) / 3_600_000).toBeGreaterThanOrEqual(23);
    expect((resets - since) / 3_600_000).toBeLessThanOrEqual(25);
    expect([7, 8]).toContain(new Date(since).getUTCHours());

    await consent();
    expect((await ask('سؤال فشل')).status).toBe(503);
    expect((await ask('سؤال')).status).toBe(200);
    const b = await ctx.registerUser('b@example.com', testPhone());
    await consent(b);
    expect((await ask('سؤال', undefined, b)).status).toBe(200);
    const used = (await ctx.get('/api/admin/ai-usage')).body.data;
    expect(used.provider).toMatchObject({ used: 3, failed: 1, limit: 500 });
    expect(used.today).toEqual({ questions: 2, unanswered: 1, users: 2 });
    expect(JSON.stringify(used)).not.toMatch(/سؤال|example\.com/);
  });

  it('the admin page with the assistant off: zero counts, no limit', async () => {
    await open();
    await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [ctx.user.id]);
    expect((await ctx.get('/api/admin/ai-usage')).body.data).toMatchObject({ configured: false, model: null, freeTier: false, perUserDaily: null, provider: { used: 0, failed: 0, limit: null }, today: { questions: 0, unanswered: 0, users: 0 } });
  });

  it('the allowance is set on the server (AI_DAILY_QUESTIONS), and a free-tier key is told to the account', async () => {
    const { provider } = recordingProvider();
    await open({ aiProvider: provider, aiLimits: { dailyTokens: 60_000, maxOutputTokens: 1_200, dailyQuestions: 1, freeTier: true } });
    await consent();
    const status = (await ctx.get('/api/ai/status')).body.data;
    expect(status).toMatchObject({ limits: { perDay: 1 }, freeTier: true });
    expect((await ask('سؤال')).status).toBe(200);
    expect((await ask('سؤال تاني')).status).toBe(429);
  });

  it('a very long conversation must be continued in a new one', async () => {
    const { provider } = recordingProvider();
    // The messages below are today's: a daily allowance big enough not to stop them first.
    await open({ aiProvider: provider, aiLimits: { dailyTokens: 60_000, maxOutputTokens: 1_200, dailyQuestions: 1_000 } });
    await consent();
    const id = (await ask('بداية')).body.data.conversationId;
    await ctx.rawDb.query(
      `INSERT INTO ai_messages (user_id, conversation_id, role, content) SELECT $1, $2, CASE WHEN g % 2 = 0 THEN 'user' ELSE 'assistant' END, 'رسالة' FROM generate_series(1, 58) g`,
      [ctx.user.id, id],
    );
    expect((await ask('متابعة', id)).status).toBe(422);
  });
});

describe('for Pro only (the Free plan allows no questions)', () => {
  it('a Free account can’t agree or ask, and nothing reaches the provider; a trial can; when it ends, the conversations stay to read and delete', async () => {
    const { provider, calls } = recordingProvider();
    await open({ aiProvider: provider, planLimits: true });
    const status = async () => (await ctx.get('/api/ai/status')).body.data;
    expect(await status()).toMatchObject({ available: true, requiresPro: true, consented: false, limits: { perDay: 0 } });
    for (const res of [await consent(), await ask('كم صرفت؟')]) {
      expect(res.body.error).toMatchObject({ rule: 'PLAN_LIMIT', message: 'المساعد الذكي متاح لمشتركي Pro فقط. اشترك في Pro من صفحة «الاشتراك».' });
    }
    expect(await status()).toMatchObject({ consented: false });
    expect(calls).toHaveLength(0);

    expect((await as(ctx.user).post('/api/billing/trial')).status).toBeLessThan(300);
    expect(await status()).toMatchObject({ requiresPro: false, limits: { perDay: 3 } });
    await consent();
    const { conversationId } = (await ask('كم صرفت؟')).body.data;
    expect(calls).toHaveLength(1);

    await ctx.rawDb.query('DELETE FROM user_plans WHERE user_id = $1', [ctx.user.id]);
    expect(await status()).toMatchObject({ requiresPro: true, consented: true });
    expect((await ask('سؤال تاني', conversationId)).body.error.rule).toBe('PLAN_LIMIT');
    expect(calls).toHaveLength(1);
    expect((await ctx.get(`/api/ai/conversations/${conversationId}`)).body.data.messages).toHaveLength(2);
    expect((await as(ctx.user).del(`/api/ai/conversations/${conversationId}`)).status).toBe(204);
    expect((await as(ctx.user).del('/api/ai/consent')).body.data.consented).toBe(false);
  });

  it('the administrator can open it to Free accounts with a number in the plan settings', async () => {
    const { provider } = recordingProvider();
    await open({ aiProvider: provider, planLimits: true });
    await ctx.rawDb.query(`UPDATE billing_settings SET free_limits = jsonb_set(free_limits, '{aiPerDay}', '1')`);
    expect((await ctx.get('/api/ai/status')).body.data).toMatchObject({ requiresPro: false, limits: { perDay: 1 } });
    await consent();
    expect((await ask('سؤال')).status).toBe(200);
    expect((await ask('سؤال تاني')).body.error.rule).toBe('PLAN_LIMIT');
  });
});

describe('provider adapters and configuration', () => {
  const KEY = 'sk-test-SECRET-KEY-123';

  it('reads configuration from the environment; nothing configured means no provider', () => {
    const problems: string[] = [];
    expect(aiConfigFrom({}, problems)).toBeNull();
    expect(aiConfigFrom({ AI_PROVIDER: 'anthropic' }, problems)).toBeNull();
    expect(problems.join()).toContain('no API key');
    const cfg = aiConfigFrom({ AI_PROVIDER: 'anthropic', AI_API_KEY: KEY }, []);
    expect(cfg).toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-5-5', dailyTokens: 60000, dailyQuestions: 3, dailyRequests: 500, freeTier: false });
    expect(aiConfigFrom({ GEMINI_API_KEY: 'k', AI_DAILY_QUESTIONS: '5', AI_FREE_TIER: 'true', AI_DAILY_REQUESTS: '1500' }, [])).toMatchObject({ provider: 'gemini', dailyQuestions: 5, dailyRequests: 1500, freeTier: true });
    const wrong: string[] = [];
    expect(aiConfigFrom({ GEMINI_API_KEY: 'k', AI_DAILY_QUESTIONS: '0' }, wrong)?.dailyQuestions).toBe(3);
    expect(wrong).toContain('AI_DAILY_QUESTIONS must be a whole number between 1 and 1000');
    const p2: string[] = [];
    aiConfigFrom({ AI_PROVIDER: 'other', AI_API_KEY: KEY }, p2);
    aiConfigFrom({ AI_PROVIDER: 'openai', AI_API_KEY: KEY, AI_DAILY_TOKENS: '5', AI_BASE_URL: 'http://insecure' }, p2);
    expect(p2).toHaveLength(3);
  });

  it('anthropic: sends the key only in the provider header and parses the answer', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ content: [{ type: 'text', text: 'مرحباً' }], usage: { input_tokens: 12, output_tokens: 3 } }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const p = createAiProvider({ provider: 'anthropic', apiKey: KEY, model: 'claude-sonnet-5-5', dailyTokens: 1, dailyQuestions: 3, dailyRequests: 500, maxOutputTokens: 100, timeoutMs: 5000, freeTier: false });
    const out = await p.complete({ system: 'sys', messages: [{ role: 'user', content: 'hi' }], maxTokens: 100 });
    expect(out).toEqual({ text: 'مرحباً', inputTokens: 12, outputTokens: 3 });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect((init.headers as Record<string, string>)['x-api-key']).toBe(KEY);
    expect(JSON.parse(String(init.body))).toMatchObject({ model: 'claude-sonnet-5-5', system: 'sys', max_tokens: 100 });
  });

  it('provider errors never leak the response body or the key', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { message: `invalid x-api-key ${KEY}` } }), { status: 401 })));
    const p = createAiProvider({ provider: 'openai', apiKey: KEY, model: 'm', dailyTokens: 1, dailyQuestions: 3, dailyRequests: 500, maxOutputTokens: 100, timeoutMs: 5000, freeTier: false });
    const err = await p.complete({ system: 's', messages: [{ role: 'user', content: 'x' }], maxTokens: 10 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).status).toBe(503);
    expect(JSON.stringify({ message: (err as Error).message, err })).not.toContain(KEY);

    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))));
    const slow = createAiProvider({ provider: 'anthropic', apiKey: KEY, model: 'm', dailyTokens: 1, dailyQuestions: 3, dailyRequests: 500, maxOutputTokens: 100, timeoutMs: 1000, freeTier: false });
    const timeout = await slow.complete({ system: 's', messages: [{ role: 'user', content: 'x' }], maxTokens: 10 }).catch((e: unknown) => e);
    expect((timeout as HttpError).status).toBe(504);
  });

  it('the API never exposes the key: status, config, admin overview and system status', async () => {
    const { provider } = recordingProvider();
    await open({ aiProvider: Object.assign(provider, { apiKey: KEY }) as AiProvider });
    await ctx.rawDb.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [ctx.user.id]);
    const responses = [await ctx.get('/api/ai/status'), await ctx.get('/api/config'), await ctx.get('/api/admin/overview'), await ctx.get('/api/admin/system')];
    for (const r of responses) expect(JSON.stringify(r.body)).not.toContain(KEY);
    expect(responses[3]!.body.data.ai.configured).toBe(true);
  });
});

describe('account deletion', () => {
  it('removes the account’s conversations', async () => {
    const { provider } = recordingProvider();
    await open({ aiProvider: provider });
    await consent();
    await ask('سؤال');
    expect((await ctx.post('/api/account/delete', { password: TEST_PASSWORD, confirmation: 'حذف حسابي' })).status).toBe(200);
    expect(await messageCount()).toBe(0);
    expect((await ctx.rawDb.query('SELECT 1 FROM ai_conversations')).rows).toHaveLength(0);
  });
});
