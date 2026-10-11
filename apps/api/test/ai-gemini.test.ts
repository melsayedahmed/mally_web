/**
 * The Gemini adapter against a stubbed fetch: configuration, the exact
 * generateContent request (function declarations, system instruction, the
 * key in a header — never the URL), parsing text and function calls, and
 * provider failures mapped to short Arabic errors without the key or the
 * provider's body.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { aiConfigFrom, createAiProvider } from '../src/ai/provider';
import { TOOL_DECLARATIONS } from '../src/ai/tools';
import { HttpError } from '../src/lib/errors';

const KEY = 'gm-secret-key-123';
afterEach(() => vi.unstubAllGlobals());

function provider() {
  const config = aiConfigFrom({ GEMINI_API_KEY: KEY } as NodeJS.ProcessEnv, []);
  return createAiProvider(config!);
}

function stub(status: number, body: unknown) {
  const fetchMock = vi.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('configuration', () => {
  it('GEMINI_API_KEY selects Gemini with its default model; AI_PROVIDER=gemini works with AI_API_KEY', () => {
    expect(aiConfigFrom({ GEMINI_API_KEY: KEY } as NodeJS.ProcessEnv, [])).toMatchObject({ provider: 'gemini', apiKey: KEY, model: 'gemini-2.5-flash' });
    expect(aiConfigFrom({ AI_PROVIDER: 'gemini', AI_API_KEY: KEY, AI_MODEL: 'gemini-2.5-pro' } as NodeJS.ProcessEnv, [])).toMatchObject({ provider: 'gemini', model: 'gemini-2.5-pro' });
    const problems: string[] = [];
    expect(aiConfigFrom({ AI_PROVIDER: 'gemini' } as NodeJS.ProcessEnv, problems)).toBeNull();
    expect(problems[0]).toMatch(/no API key/);
  });

  it('only Gemini offers function calling', () => {
    expect(typeof provider().chat).toBe('function');
    expect(createAiProvider(aiConfigFrom({ OPENAI_API_KEY: 'x' } as NodeJS.ProcessEnv, [])!).chat).toBeUndefined();
  });
});

describe('function calling request and response', () => {
  it('sends the declarations, the system instruction and the turns; the key only in a header', async () => {
    const fetchMock = stub(200, {
      candidates: [{ content: { parts: [{ functionCall: { name: 'record_expense', args: { amount: '350', wallet: 'InstaPay' } } }] } }],
      usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 15 },
    });
    const r = await provider().chat!({ system: 'SYS', turns: [{ role: 'user', parts: [{ text: 'سجل مصروف 350' }] }], tools: TOOL_DECLARATIONS, maxTokens: 500 });
    expect(r).toEqual({ text: '', calls: [{ name: 'record_expense', args: { amount: '350', wallet: 'InstaPay' } }], inputTokens: 120, outputTokens: 15 });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
    expect(url).not.toContain(KEY);
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe(KEY);
    const body = JSON.parse(String(init.body));
    expect(body.systemInstruction).toEqual({ parts: [{ text: 'SYS' }] });
    expect(body.contents).toEqual([{ role: 'user', parts: [{ text: 'سجل مصروف 350' }] }]);
    expect(body.toolConfig).toEqual({ functionCallingConfig: { mode: 'AUTO' } });
    expect(body.tools[0].functionDeclarations.map((d: { name: string }) => d.name)).toEqual(TOOL_DECLARATIONS.map((d) => d.name));
    expect(body.generationConfig.maxOutputTokens).toBe(500);
  });

  it('Gemini 3: keeps the thought signature of a call and counts thinking tokens as output', async () => {
    stub(200, {
      candidates: [{ content: { parts: [{ functionCall: { name: 'get_spending', args: {} }, thoughtSignature: 'sig-abc' }] } }],
      usageMetadata: { promptTokenCount: 46, candidatesTokenCount: 16, thoughtsTokenCount: 169 },
    });
    const r = await provider().chat!({ system: 's', turns: [], tools: TOOL_DECLARATIONS, maxTokens: 100 });
    expect(r).toEqual({ text: '', calls: [{ name: 'get_spending', args: {}, signature: 'sig-abc' }], inputTokens: 46, outputTokens: 185 });
  });

  it('every declaration takes words, never ids, users, balances or fees', () => {
    for (const d of TOOL_DECLARATIONS) {
      const props = Object.keys((d.parameters as { properties: Record<string, unknown> }).properties);
      expect(props.filter((p) => /id$|Id$|user|balance|^fee$|fee_amount/i.test(p)), d.name).toEqual([]);
    }
  });

  it('text answers and plain completions', async () => {
    stub(200, { candidates: [{ content: { parts: [{ text: 'صرفت ' }, { text: '230 ج.م' }] } }] });
    expect((await provider().chat!({ system: 's', turns: [], tools: [], maxTokens: 100 })).text).toBe('صرفت 230 ج.م');
    stub(200, { candidates: [{ content: { parts: [{ text: 'إجابة' }] } }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2 } });
    expect(await provider().complete({ system: 's', messages: [{ role: 'user', content: 'سؤال' }], maxTokens: 100 })).toEqual({ text: 'إجابة', inputTokens: 3, outputTokens: 2 });
  });
});

describe('provider failures', () => {
  it.each([
    ['rate limited', 429, { error: { message: `quota for ${KEY}` } }],
    ['server error', 500, 'internal'],
    ['bad request', 400, { error: { message: 'invalid' } }],
    ['no candidates (blocked)', 200, { promptFeedback: { blockReason: 'SAFETY' } }],
    ['an empty reply', 200, { candidates: [{ content: { parts: [] } }] }],
    ['not JSON', 200, '<html>'],
  ])('%s → a short Arabic 503, never the key or the body', async (_name, status, body) => {
    stub(status as number, body);
    const err = await provider()
      .chat!({ system: 's', turns: [], tools: [], maxTokens: 100 })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).status).toBe(503);
    expect((err as Error).message).not.toContain(KEY);
    expect((err as Error).message).toMatch(/المساعد/);
  });

  it('a network failure → 503; a timeout → 504', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('fetch failed'))));
    expect(((await provider().chat!({ system: 's', turns: [], tools: [], maxTokens: 100 }).catch((e: unknown) => e)) as HttpError).status).toBe(503);
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' }))));
    expect(((await provider().chat!({ system: 's', turns: [], tools: [], maxTokens: 100 }).catch((e: unknown) => e)) as HttpError).status).toBe(504);
  });
});
