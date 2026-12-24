/**
 * AI provider abstraction. The API key is read from the server environment
 * only; it is never logged, returned or sent anywhere but the provider.
 * Provider errors are mapped to short Arabic messages — a provider's raw
 * response body is never passed to the client.
 *
 * Supported: Anthropic (Messages API), any OpenAI-compatible chat
 * completions endpoint, and Google Gemini (generateContent). Gemini also
 * supports function calling (`chat`), which the assistant uses to prepare
 * financial operations; the others answer questions only. Without
 * configuration there is no provider and the assistant reports that it is
 * unavailable (it never invents answers).
 */
import { HttpError } from '../lib/errors';

export interface AiChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AiCompletion {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

/** One part of a function-calling turn. */
export type AiPart =
  | { text: string }
  | { functionCall: { name: string; args: Record<string, unknown> }; thoughtSignature?: string }
  | { functionResponse: { name: string; response: Record<string, unknown> } };

export interface AiTurn {
  role: 'user' | 'model';
  parts: AiPart[];
}

/** A function the model may call (Gemini functionDeclarations: an OpenAPI-style parameter schema). */
export interface AiToolDeclaration {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface AiToolCall {
  name: string;
  /** As the model sent them — untrusted, validated by the server before any use. */
  args: unknown;
  /** Gemini 3 thought signature: must be sent back with the call in the next turn, unchanged. */
  signature?: string;
}

export interface AiToolCompletion {
  text: string;
  calls: AiToolCall[];
  inputTokens: number;
  outputTokens: number;
}

export interface AiProvider {
  readonly name: string;
  readonly model: string;
  complete(input: { system: string; messages: AiChatMessage[]; maxTokens: number; signal?: AbortSignal }): Promise<AiCompletion>;
  /** Function calling (Gemini). Providers without it answer questions only. */
  chat?(input: { system: string; turns: AiTurn[]; tools: AiToolDeclaration[]; maxTokens: number; signal?: AbortSignal }): Promise<AiToolCompletion>;
}

export interface AiConfig {
  provider: 'anthropic' | 'openai' | 'gemini';
  apiKey: string;
  model: string;
  baseUrl?: string;
  /** Per-account daily token budget (input + output). */
  dailyTokens: number;
  /** Per-account questions answered a day (the app's day); a question that fails is not counted. */
  dailyQuestions: number;
  /** The provider's requests a day for the whole key (every account together), e.g. 500 on Gemini Flash-Lite's free
   * tier: shown on the admin page next to what was used since the provider's day began (midnight Pacific time). */
  dailyRequests: number;
  maxOutputTokens: number;
  timeoutMs: number;
  /** The key is on the provider's free tier, whose terms let the provider use what it receives to improve its
   * products (Gemini's unpaid services): the privacy policy and the assistant's consent say so. */
  freeTier: boolean;
}

export const DEFAULT_AI_MODEL = { anthropic: 'claude-sonnet-5-5', openai: 'gpt-4o-mini', gemini: 'gemini-2.5-flash' } as const;

/** Read AI settings from the environment; null when no key is set. Problems are reported, not thrown. */
export function aiConfigFrom(env: NodeJS.ProcessEnv, problems: string[]): AiConfig | null {
  const provider = (env.AI_PROVIDER?.trim().toLowerCase() ||
    (env.ANTHROPIC_API_KEY ? 'anthropic' : env.OPENAI_API_KEY ? 'openai' : env.GEMINI_API_KEY ? 'gemini' : '')) as AiConfig['provider'] | '';
  if (!provider) return null;
  if (provider !== 'anthropic' && provider !== 'openai' && provider !== 'gemini') {
    problems.push('AI_PROVIDER must be "anthropic", "openai" or "gemini"');
    return null;
  }
  const providerKey = { anthropic: env.ANTHROPIC_API_KEY, openai: env.OPENAI_API_KEY, gemini: env.GEMINI_API_KEY }[provider];
  const apiKey = (env.AI_API_KEY ?? providerKey)?.trim();
  if (!apiKey) {
    problems.push(`AI_PROVIDER is "${provider}" but no API key is set (AI_API_KEY)`);
    return null;
  }
  const baseUrl = env.AI_BASE_URL?.trim().replace(/\/+$/, '') || undefined;
  // https, or plain http only to this machine (a local model server such as Ollama).
  if (baseUrl && !/^(https:\/\/\S+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/\S*)?)$/.test(baseUrl)) {
    problems.push('AI_BASE_URL must be an https:// URL (http is allowed only for localhost)');
  }
  const num = (name: string, fallback: number, min: number, max: number) => {
    const raw = env[name];
    if (raw === undefined || raw === '') return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) {
      problems.push(`${name} must be a whole number between ${min} and ${max}`);
      return fallback;
    }
    return n;
  };
  return {
    provider,
    apiKey,
    model: env.AI_MODEL?.trim() || DEFAULT_AI_MODEL[provider],
    baseUrl,
    dailyTokens: num('AI_DAILY_TOKENS', 60_000, 1_000, 10_000_000),
    dailyQuestions: num('AI_DAILY_QUESTIONS', 3, 1, 1_000),
    dailyRequests: num('AI_DAILY_REQUESTS', 500, 1, 10_000_000),
    maxOutputTokens: num('AI_MAX_OUTPUT_TOKENS', 1_200, 100, 8_000),
    timeoutMs: num('AI_TIMEOUT_MS', 25_000, 1_000, 120_000),
    freeTier: /^(1|true|yes)$/i.test(env.AI_FREE_TIER?.trim() ?? ''),
  };
}

const unavailable = (message = 'المساعد الذكي غير متاح حالياً، حاول لاحقاً') => new HttpError(503, 'AI_UNAVAILABLE', message);

async function post(url: string, headers: Record<string, string>, body: unknown, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
  const timeout = AbortSignal.timeout(timeoutMs);
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (err) {
    if ((err as Error).name === 'TimeoutError' || timeout.aborted) throw new HttpError(504, 'AI_TIMEOUT', 'استغرق المساعد وقتاً أطول من المعتاد. حاول مرة أخرى بسؤال أقصر.');
    throw unavailable();
  }
  if (res.status === 429 || res.status === 529 || res.status >= 500) throw unavailable('المساعد مشغول الآن، حاول بعد قليل');
  if (!res.ok) throw unavailable();
  return res.json().catch(() => {
    throw unavailable();
  });
}

/**
 * Gemini generateContent: plain answers (`complete`) and function calling
 * (`chat`). The key travels in the x-goog-api-key header, never the URL.
 */
function geminiProvider(config: AiConfig): AiProvider {
  const url = `${config.baseUrl ?? 'https://generativelanguage.googleapis.com/v1beta'}/models/${encodeURIComponent(config.model)}:generateContent`;
  type Response = {
    candidates?: { content?: { parts?: Record<string, unknown>[] } }[];
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  };
  const call = async (body: Record<string, unknown>, signal?: AbortSignal) => {
    const data = (await post(url, { 'x-goog-api-key': config.apiKey }, body, config.timeoutMs, signal)) as Response;
    const parts = data?.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) throw unavailable();
    const text = parts.map((p) => (typeof p.text === 'string' ? p.text : '')).join('').trim();
    const calls: AiToolCall[] = [];
    for (const p of parts) {
      const fc = p.functionCall as { name?: unknown; args?: unknown } | undefined;
      if (fc && typeof fc.name === 'string') {
        calls.push({ name: fc.name, args: fc.args ?? {}, ...(typeof p.thoughtSignature === 'string' ? { signature: p.thoughtSignature } : {}) });
      }
    }
    // Thinking tokens are billed as output: they count toward the account's daily budget too.
    const usage = data.usageMetadata;
    return { text, calls, inputTokens: usage?.promptTokenCount ?? 0, outputTokens: (usage?.candidatesTokenCount ?? 0) + (usage?.thoughtsTokenCount ?? 0) };
  };
  const generation = (maxTokens: number) => ({ maxOutputTokens: maxTokens, temperature: 0.2 });
  return {
    name: 'gemini',
    model: config.model,
    async complete({ system, messages, maxTokens, signal }) {
      const r = await call(
        {
          systemInstruction: { parts: [{ text: system }] },
          contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
          generationConfig: generation(maxTokens),
        },
        signal,
      );
      if (!r.text) throw unavailable();
      return { text: r.text, inputTokens: r.inputTokens, outputTokens: r.outputTokens };
    },
    async chat({ system, turns, tools, maxTokens, signal }) {
      const r = await call(
        {
          systemInstruction: { parts: [{ text: system }] },
          contents: turns,
          tools: [{ functionDeclarations: tools }],
          toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
          generationConfig: generation(maxTokens),
        },
        signal,
      );
      if (!r.text && r.calls.length === 0) throw unavailable();
      return r;
    },
  };
}

export function createAiProvider(config: AiConfig): AiProvider {
  if (config.provider === 'gemini') return geminiProvider(config);
  if (config.provider === 'anthropic') {
    const url = `${config.baseUrl ?? 'https://api.anthropic.com'}/v1/messages`;
    return {
      name: 'anthropic',
      model: config.model,
      async complete({ system, messages, maxTokens, signal }) {
        const data = (await post(
          url,
          { 'x-api-key': config.apiKey, 'anthropic-version': '2023-06-01' },
          { model: config.model, max_tokens: maxTokens, system, messages },
          config.timeoutMs,
          signal,
        )) as { content?: { type: string; text?: string }[]; usage?: { input_tokens?: number; output_tokens?: number } };
        const text = (data.content ?? []).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('').trim();
        if (!text) throw unavailable();
        return { text, inputTokens: data.usage?.input_tokens ?? 0, outputTokens: data.usage?.output_tokens ?? 0 };
      },
    };
  }
  const url = `${config.baseUrl ?? 'https://api.openai.com/v1'}/chat/completions`;
  return {
    name: 'openai',
    model: config.model,
    async complete({ system, messages, maxTokens, signal }) {
      const data = (await post(
        url,
        { authorization: `Bearer ${config.apiKey}` },
        { model: config.model, max_tokens: maxTokens, messages: [{ role: 'system', content: system }, ...messages] },
        config.timeoutMs,
        signal,
      )) as { choices?: { message?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
      const text = data.choices?.[0]?.message?.content?.trim();
      if (!text) throw unavailable();
      return { text, inputTokens: data.usage?.prompt_tokens ?? 0, outputTokens: data.usage?.completion_tokens ?? 0 };
    },
  };
}
