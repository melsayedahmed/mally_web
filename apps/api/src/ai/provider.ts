/**
 * AI provider abstraction. The API key is read from the server environment
 * only; it is never logged, returned or sent anywhere but the provider.
 * Provider errors are mapped to short Arabic messages — a provider's raw
 * response body is never passed to the client.
 *
 * Supported: Anthropic (Messages API) and any OpenAI-compatible chat
 * completions endpoint. Without configuration there is no provider and the
 * assistant reports that it is unavailable (it never invents answers).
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

export interface AiProvider {
  readonly name: string;
  readonly model: string;
  complete(input: { system: string; messages: AiChatMessage[]; maxTokens: number; signal?: AbortSignal }): Promise<AiCompletion>;
}

export interface AiConfig {
  provider: 'anthropic' | 'openai';
  apiKey: string;
  model: string;
  baseUrl?: string;
  /** Per-account daily token budget (input + output). */
  dailyTokens: number;
  maxOutputTokens: number;
  timeoutMs: number;
}

export const DEFAULT_AI_MODEL = { anthropic: 'claude-sonnet-5-5', openai: 'gpt-4o-mini' } as const;

/** Read AI settings from the environment; null when no key is set. Problems are reported, not thrown. */
export function aiConfigFrom(env: NodeJS.ProcessEnv, problems: string[]): AiConfig | null {
  const provider = (env.AI_PROVIDER?.trim().toLowerCase() || (env.ANTHROPIC_API_KEY ? 'anthropic' : env.OPENAI_API_KEY ? 'openai' : '')) as AiConfig['provider'] | '';
  if (!provider) return null;
  if (provider !== 'anthropic' && provider !== 'openai') {
    problems.push('AI_PROVIDER must be "anthropic" or "openai"');
    return null;
  }
  const apiKey = (env.AI_API_KEY ?? (provider === 'anthropic' ? env.ANTHROPIC_API_KEY : env.OPENAI_API_KEY))?.trim();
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
    maxOutputTokens: num('AI_MAX_OUTPUT_TOKENS', 1_200, 100, 8_000),
    timeoutMs: num('AI_TIMEOUT_MS', 25_000, 1_000, 120_000),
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

export function createAiProvider(config: AiConfig): AiProvider {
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
