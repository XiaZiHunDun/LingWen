// OpenAI 兼容 Chat Completions 客户端（零依赖，直接用 fetch）。
// 环境变量（优先 OPENAI_*，其次 LLM_* 作为别名）：
//   OPENAI_BASE_URL  默认 https://api.openai.com/v1
//   OPENAI_API_KEY   必填
//   OPENAI_MODEL     默认 gpt-4o-mini
//
// 瞬时失败自动重试（网络错误 / 超时 / HTTP 429 / 5xx；其余 4xx 不重试）：
//   LLM_MAX_RETRIES           最大重试次数（不含首次请求），默认 2
//   LLM_RETRY_BASE_DELAY_MS   指数退避基础延迟毫秒，默认 500（第 n 次重试等待 base * 2^n）
//   也接受 OPENAI_MAX_RETRIES / OPENAI_RETRY_BASE_DELAY_MS 作为别名。

export type ChatRole = 'system' | 'user' | 'assistant';

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export interface ChatOptions {
  messages: ChatMessage[];
  model?: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface LlmConfig {
  baseURL: string;
  apiKey: string;
  model: string;
}

export interface RetryConfig {
  /** 最大重试次数（不含首次请求）。 */
  maxRetries: number;
  /** 指数退避基础延迟（毫秒）。 */
  baseDelayMs: number;
}

/** 默认最多重试 2 次。 */
export const DEFAULT_MAX_RETRIES = 2;
/** 默认退避基础延迟 500ms（等待序列：500、1000、2000…）。 */
export const DEFAULT_RETRY_BASE_DELAY_MS = 500;

function env(...names: string[]): string | undefined {
  for (const name of names) {
    const value = process.env[name];
    if (value && value.trim() !== '') return value.trim();
  }
  return undefined;
}

/** 解析非负整数环境变量；非法值（负数、NaN）回落到默认值。 */
function envInt(names: string[], fallback: number): number {
  const raw = env(...names);
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.floor(parsed);
}

export function getLlmConfig(): LlmConfig {
  return {
    baseURL: (env('OPENAI_BASE_URL', 'LLM_BASE_URL') ?? 'https://api.openai.com/v1').replace(/\/+$/, ''),
    apiKey: env('OPENAI_API_KEY', 'LLM_API_KEY') ?? '',
    model: env('OPENAI_MODEL', 'LLM_MODEL') ?? 'gpt-4o-mini',
  };
}

export function isLlmConfigured(): boolean {
  return getLlmConfig().apiKey !== '';
}

/** 读取重试配置（每次调用时读取，便于测试通过环境变量覆盖）。 */
export function getRetryConfig(): RetryConfig {
  return {
    maxRetries: envInt(['LLM_MAX_RETRIES', 'OPENAI_MAX_RETRIES'], DEFAULT_MAX_RETRIES),
    baseDelayMs: envInt(['LLM_RETRY_BASE_DELAY_MS', 'OPENAI_RETRY_BASE_DELAY_MS'], DEFAULT_RETRY_BASE_DELAY_MS),
  };
}

export class LlmError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'LlmError';
  }
}

/**
 * 取消错误：调用方 AbortSignal 已取消 / 执行中被取消时抛出。
 * name 固定为 'AbortError'，与 fetch 的取消错误保持一致，便于调用方识别。
 */
export class LlmAbortError extends LlmError {
  constructor(message = 'LLM 请求已取消') {
    super(message);
    this.name = 'AbortError';
  }
}

/** HTTP 状态码是否属于瞬时失败：429 与 5xx 可重试，其余 4xx 不重试。 */
export function isRetryableStatus(status: number): boolean {
  if (status === 429) return true;
  return status >= 500 && status <= 599;
}

/** 调用方主动取消（信号已 aborted，或本身就是取消错误）。 */
function isCancelError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted === true) return true;
  return err instanceof LlmAbortError;
}

/**
 * 判断错误是否可重试。
 * - 取消（调用方主动 abort）：不重试。
 * - HTTP 错误：429 / 5xx 可重试，其余 4xx 与其他状态不可重试。
 * - 网络错误（fetch 抛 TypeError）、超时（AbortError/TimeoutError，且调用方 signal 未取消）：可重试。
 */
function isRetryableError(err: unknown, signal?: AbortSignal): boolean {
  if (isCancelError(err, signal)) return false;

  if (err instanceof LlmError) {
    // 无状态码的 LlmError（缺少 API Key、返回格式不兼容等）不重试。
    return err.status !== undefined && isRetryableStatus(err.status);
  }

  if (err instanceof Error) {
    const name = err.name;
    // 调用方未取消时的 AbortError / TimeoutError 视为超时，可重试。
    if (name === 'AbortError' || name === 'TimeoutError') return true;
    // fetch 失败（连接被重置、DNS 失败等）通常表现为 TypeError: fetch failed。
    if (name === 'TypeError') return true;
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string' && code !== '') return true;
    if (/timeout|timed out|network|fetch failed|socket|econn|enotfound|eai_again/i.test(err.message)) return true;
  }

  // 非 Error 实例但带 name 的对象（部分运行时/工具抛出的取消或超时错误）：仅视为超时。
  const maybeName = (err as { name?: unknown } | null | undefined)?.name;
  if (maybeName === 'AbortError' || maybeName === 'TimeoutError') return true;

  return false;
}

/** 第 attempt 次重试（0 起）的等待时长：指数退避。 */
function backoffDelay(attempt: number, baseDelayMs: number): number {
  return baseDelayMs * 2 ** attempt;
}

function toAbortError(err: unknown): LlmAbortError {
  if (err instanceof LlmAbortError) return err;
  const detail = err instanceof Error && err.message !== '' ? `: ${err.message}` : '';
  return new LlmAbortError(`LLM 请求已取消${detail}`);
}

/** 是否已取消（抽成函数，避免 TS 属性收窄跨越 await 后失效）。 */
function isAborted(signal?: AbortSignal): boolean {
  return signal?.aborted === true;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (isAborted(signal)) throw new LlmAbortError();
}

/** 可被 AbortSignal 打断的等待：取消时立即抛取消错误。 */
async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  if (ms <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      cleanup();
      reject(new LlmAbortError());
    };
    const cleanup = (): void => {
      signal?.removeEventListener('abort', onAbort);
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function buildRequestBody(
  { messages, model, temperature = 0.8, maxTokens }: ChatOptions,
  config: LlmConfig,
  stream: boolean,
): string {
  return JSON.stringify({
    model: model ?? config.model,
    messages,
    temperature,
    ...(stream ? { stream: true } : {}),
    ...(maxTokens ? { max_tokens: maxTokens } : {}),
  });
}

function requestInit(options: ChatOptions, config: LlmConfig, stream: boolean): RequestInit {
  return {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: buildRequestBody(options, config, stream),
    signal: options.signal,
  };
}

/** 单次非流式请求。 */
async function chatOnce(options: ChatOptions, config: LlmConfig): Promise<string> {
  throwIfAborted(options.signal);

  const res = await fetch(`${config.baseURL}/chat/completions`, requestInit(options, config, false));

  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new LlmError(`LLM 请求失败 (${res.status})${detail ? `: ${detail.slice(0, 500)}` : ''}`, res.status);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string | null } }>;
  };
  const text = data.choices?.[0]?.message?.content;
  if (typeof text !== 'string') {
    throw new LlmError('LLM 返回内容为空或格式不兼容');
  }
  return text.trim();
}

/** 非流式调用，返回 assistant 文本内容。瞬时失败按指数退避自动重试。 */
export async function chat(options: ChatOptions): Promise<string> {
  const { signal } = options;
  const { maxRetries, baseDelayMs } = getRetryConfig();

  for (let attempt = 0; ; attempt += 1) {
    try {
      return await chatOnce(options, getLlmConfig());
    } catch (err) {
      // 取消：立即终止，不重试。
      if (isCancelError(err, signal)) throw toAbortError(err);
      if (!isRetryableError(err, signal) || attempt >= maxRetries) throw err;
      try {
        await sleep(backoffDelay(attempt, baseDelayMs), signal);
      } catch (sleepErr) {
        throw toAbortError(sleepErr);
      }
    }
  }
}

/** 单次流式请求。 */
async function* streamOnce(
  options: ChatOptions,
  config: LlmConfig,
): AsyncGenerator<string, void, unknown> {
  const { signal } = options;
  throwIfAborted(signal);

  const res = await fetch(`${config.baseURL}/chat/completions`, requestInit(options, config, true));

  if (!res.ok || !res.body) {
    const detail = await res.text().catch(() => '');
    throw new LlmError(`LLM 流式请求失败 (${res.status})${detail ? `: ${detail.slice(0, 500)}` : ''}`, res.status);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  // 客户端断开（signal abort）时尽快释放上游连接：cancel 掉 body 读取，别继续消耗 token。
  let onAbort: (() => void) | undefined;
  if (signal !== undefined) {
    if (isAborted(signal)) {
      await reader.cancel().catch(() => {});
      throw new LlmAbortError();
    }
    onAbort = (): void => {
      void reader.cancel().catch(() => {});
    };
    signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    while (true) {
      // 兜底：调用方没传 signal（或运行时未透传）时，每个 chunk 前也检查一次，断开即终止。
      if (isAborted(signal)) throw new LlmAbortError();
      const { done, value } = await reader.read();
      if (isAborted(signal)) throw new LlmAbortError();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (payload === '[DONE]') return;
        try {
          const json = JSON.parse(payload) as {
            choices?: Array<{ delta?: { content?: string | null } }>;
          };
          const delta = json.choices?.[0]?.delta?.content;
          if (delta) yield delta;
        } catch {
          // 忽略不完整的片段
        }
      }
    }
  } finally {
    if (signal !== undefined && onAbort !== undefined) {
      signal.removeEventListener('abort', onAbort);
    }
    try {
      reader.releaseLock();
    } catch {
      // 读取器已释放 / 已取消：忽略。
    }
  }
}

/**
 * 流式调用，逐块产出增量文本。
 * 仅在尚未产出任何内容时才允许重试；一旦已有内容输出，后续失败直接抛出，避免重复内容。
 */
export async function* chatStream(options: ChatOptions): AsyncGenerator<string, void, unknown> {
  const { signal } = options;
  const { maxRetries, baseDelayMs } = getRetryConfig();
  let emitted = false;

  for (let attempt = 0; ; attempt += 1) {
    try {
      for await (const delta of streamOnce(options, getLlmConfig())) {
        emitted = true;
        yield delta;
      }
      return;
    } catch (err) {
      // 取消：立即终止，不重试。
      if (isCancelError(err, signal)) throw toAbortError(err);
      // 已输出过内容：不重试，避免把重复内容推给调用方。
      if (emitted) throw err;
      if (!isRetryableError(err, signal) || attempt >= maxRetries) throw err;
      try {
        await sleep(backoffDelay(attempt, baseDelayMs), signal);
      } catch (sleepErr) {
        throw toAbortError(sleepErr);
      }
    }
  }
}
