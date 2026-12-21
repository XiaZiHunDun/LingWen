import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

// src/lib/llm.ts 是 TypeScript 且本仓库的 node --test 未开启 type stripping，
// 因此用 typescript 的 transpileModule 现场转译成 JS，再通过 data: URL 动态导入。
const here = path.dirname(fileURLToPath(import.meta.url));
const source = readFileSync(path.join(here, '..', 'src', 'lib', 'llm.ts'), 'utf8');
const { outputText, diagnostics } = ts.transpileModule(source, {
  fileName: 'llm.ts',
  reportDiagnostics: true,
  compilerOptions: {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
  },
});
assert.equal(diagnostics?.length ?? 0, 0, 'llm.ts 转译不应有诊断错误');

const llm = await import(
  `data:text/javascript;base64,${Buffer.from(outputText, 'utf8').toString('base64')}`
);
const { chat, chatStream } = llm;

const ENV_KEYS = [
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'OPENAI_MODEL',
  'LLM_MAX_RETRIES',
  'OPENAI_MAX_RETRIES',
  'LLM_RETRY_BASE_DELAY_MS',
  'OPENAI_RETRY_BASE_DELAY_MS',
];

/**
 * 每个用例独立设置环境变量与 fetch 替身，用例结束后完整还原（含默认退避延迟 0）。
 * @param {import('node:test').TestContext} t
 * @param {{ env?: Record<string, string | undefined>, fetchImpl: typeof fetch }} options
 */
function setup(t, { env = {}, fetchImpl }) {
  const saved = new Map();
  const setEnv = (key, value) => {
    if (!saved.has(key)) saved.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };

  const defaults = {
    OPENAI_API_KEY: 'test-key',
    OPENAI_BASE_URL: 'https://llm.test/v1',
    OPENAI_MODEL: undefined,
    LLM_MAX_RETRIES: undefined,
    OPENAI_MAX_RETRIES: undefined,
    // 默认退避延迟设为 0，避免用例真的等待；需要计时的用例自行覆盖。
    LLM_RETRY_BASE_DELAY_MS: '0',
    OPENAI_RETRY_BASE_DELAY_MS: undefined,
  };
  for (const [key, value] of Object.entries({ ...defaults, ...env })) setEnv(key, value);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;

  t.after(() => {
    globalThis.fetch = originalFetch;
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  return { setEnv };
}

function okChatResponse(content) {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function errorResponse(status, body = '') {
  return new Response(body, { status });
}

function sseResponse(chunks) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: chunk } }] })}\n\n`),
        );
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

/** 先吐一块内容，随后读取报错（模拟流中途断连）。 */
function brokenSseResponse(chunk) {
  const encoder = new TextEncoder();
  let step = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (step === 0) {
        step = 1;
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: chunk } }] })}\n\n`),
        );
        return;
      }
      controller.error(new TypeError('fetch failed'));
    },
  });
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

/** 记录调用次数的 fetch 替身：按序调用 handlers[i]，用完后一直复用最后一个。 */
function sequencedFetch(handlers) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const index = Math.min(calls.length, handlers.length - 1);
    calls.push({ url, init });
    return handlers[index](url, init, calls.length - 1);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

const messages = [{ role: 'user', content: 'hi' }];

async function collect(gen) {
  const chunks = [];
  for await (const chunk of gen) chunks.push(chunk);
  return chunks;
}

test('chat：瞬时失败后重试成功，返回内容（共 3 次请求）', async (t) => {
  const fetchImpl = sequencedFetch([
    () => errorResponse(500, 'boom'),
    () => errorResponse(503, 'unavailable'),
    () => okChatResponse('  重试成功  '),
  ]);
  setup(t, { fetchImpl });

  const text = await chat({ messages });
  assert.equal(text, '重试成功');
  assert.equal(fetchImpl.calls.length, 3);
  assert.equal(fetchImpl.calls[0].url, 'https://llm.test/v1/chat/completions');
  assert.equal(fetchImpl.calls[0].init.method, 'POST');
});

test('chat：超过重试上限（默认 2 次）后抛出最后一个错误', async (t) => {
  const fetchImpl = sequencedFetch([() => errorResponse(500, 'always down')]);
  setup(t, { fetchImpl });

  await assert.rejects(
    () => chat({ messages }),
    (err) => {
      assert.equal(err.name, 'LlmError');
      assert.equal(err.status, 500);
      assert.match(err.message, /LLM 请求失败 \(500\)/);
      return true;
    },
  );
  // 首次请求 + 2 次重试
  assert.equal(fetchImpl.calls.length, 3);
});

test('chat：4xx（非 429）不重试，直接抛出', async (t) => {
  for (const status of [400, 401, 403, 404, 408, 422]) {
    const fetchImpl = sequencedFetch([() => errorResponse(status, 'bad request')]);
    setup(t, { fetchImpl });

    await assert.rejects(
      () => chat({ messages }),
      (err) => {
        assert.equal(err.status, status);
        return true;
      },
    );
    assert.equal(fetchImpl.calls.length, 1, `HTTP ${status} 不应重试`);
  }
});

test('chat：HTTP 429 会重试', async (t) => {
  const fetchImpl = sequencedFetch([
    () => errorResponse(429, 'rate limited'),
    () => errorResponse(429, 'rate limited'),
    () => okChatResponse('限流后成功'),
  ]);
  setup(t, { fetchImpl });

  assert.equal(await chat({ messages }), '限流后成功');
  assert.equal(fetchImpl.calls.length, 3);
});

test('chat：HTTP 5xx（500/502/503/504）会重试', async (t) => {
  for (const status of [500, 502, 503, 504]) {
    const fetchImpl = sequencedFetch([() => errorResponse(status, 'server error'), () => okChatResponse('ok')]);
    setup(t, { fetchImpl });

    assert.equal(await chat({ messages }), 'ok');
    assert.equal(fetchImpl.calls.length, 2, `HTTP ${status} 应重试一次后成功`);
  }
});

test('chat：网络错误（TypeError: fetch failed）会重试', async (t) => {
  const fetchImpl = sequencedFetch([
    () => {
      throw new TypeError('fetch failed');
    },
    () => okChatResponse('网络恢复'),
  ]);
  setup(t, { fetchImpl });

  assert.equal(await chat({ messages }), '网络恢复');
  assert.equal(fetchImpl.calls.length, 2);
});

test('chat：超时（TimeoutError / AbortError，且未由调用方取消）会重试', async (t) => {
  const timeoutError = Object.assign(new Error('The operation was aborted due to timeout'), {
    name: 'TimeoutError',
  });
  const abortError = Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });

  const fetchImpl = sequencedFetch([
    () => {
      throw timeoutError;
    },
    () => {
      throw abortError;
    },
    () => okChatResponse('超时后成功'),
  ]);
  setup(t, { fetchImpl });

  assert.equal(await chat({ messages }), '超时后成功');
  assert.equal(fetchImpl.calls.length, 3);
});

test('chat：网络错误超过重试上限后抛出原错误', async (t) => {
  const fetchImpl = sequencedFetch([
    () => {
      throw new TypeError('fetch failed');
    },
  ]);
  setup(t, { fetchImpl, env: { LLM_MAX_RETRIES: '1' } });

  await assert.rejects(
    () => chat({ messages }),
    (err) => {
      assert.equal(err.name, 'TypeError');
      assert.match(err.message, /fetch failed/);
      return true;
    },
  );
  assert.equal(fetchImpl.calls.length, 2);
});

test('chat：signal 已取消时立即抛出取消错误且不发请求', async (t) => {
  const fetchImpl = sequencedFetch([() => okChatResponse('不应被调用')]);
  setup(t, { fetchImpl });

  const controller = new AbortController();
  controller.abort();

  await assert.rejects(
    () => chat({ messages, signal: controller.signal }),
    (err) => {
      assert.equal(err.name, 'AbortError');
      assert.match(err.message, /取消/);
      return true;
    },
  );
  assert.equal(fetchImpl.calls.length, 0);
});

test('chat：请求执行中被取消时立即终止，不重试', async (t) => {
  const controller = new AbortController();
  let calls = 0;
  const fetchImpl = (_url, init) => {
    calls += 1;
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener(
        'abort',
        () => reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })),
        { once: true },
      );
    });
  };
  setup(t, { fetchImpl });

  const pending = chat({ messages, signal: controller.signal });
  setTimeout(() => controller.abort(), 10);

  await assert.rejects(pending, (err) => {
    assert.equal(err.name, 'AbortError');
    return true;
  });
  assert.equal(calls, 1, '取消后不应重试');
});

test('chat：退避等待期间被取消时立即终止，不重试', async (t) => {
  const controller = new AbortController();
  const fetchImpl = sequencedFetch([
    () => {
      // 首次请求即失败并立刻取消信号：此刻正处于退避等待中。
      queueMicrotask(() => controller.abort());
      return errorResponse(500, 'boom');
    },
  ]);
  // 基础延迟故意设得很大：若取消未能打断等待，用例会明显超时。
  setup(t, { fetchImpl, env: { LLM_RETRY_BASE_DELAY_MS: '5000', LLM_MAX_RETRIES: '2' } });

  const startedAt = Date.now();
  await assert.rejects(
    () => chat({ messages, signal: controller.signal }),
    (err) => {
      assert.equal(err.name, 'AbortError');
      return true;
    },
  );
  assert.equal(fetchImpl.calls.length, 1, '取消后不应重试');
  assert.ok(Date.now() - startedAt < 1000, '取消应立即打断退避等待');
});

test('chatStream：尚未输出内容时失败会重试并正常产出', async (t) => {
  const fetchImpl = sequencedFetch([
    () => errorResponse(500, 'boom'),
    () => errorResponse(429, 'rate limited'),
    () => sseResponse(['你', '好']),
  ]);
  setup(t, { fetchImpl });

  const chunks = await collect(chatStream({ messages }));
  assert.deepEqual(chunks, ['你', '好']);
  assert.equal(fetchImpl.calls.length, 3);
  assert.equal(JSON.parse(fetchImpl.calls[0].init.body).stream, true);
});

test('chatStream：已输出内容后发生错误不再重试（避免重复内容）', async (t) => {
  const fetchImpl = sequencedFetch([
    () => brokenSseResponse('第一段'),
    () => sseResponse(['不应重来']),
  ]);
  setup(t, { fetchImpl, env: { LLM_MAX_RETRIES: '2' } });

  const gen = chatStream({ messages });
  const first = await gen.next();
  assert.equal(first.value, '第一段');

  await assert.rejects(
    () => gen.next(),
    (err) => {
      assert.equal(err.name, 'TypeError');
      return true;
    },
  );
  assert.equal(fetchImpl.calls.length, 1, '已输出内容后不应再次请求');
});

test('chatStream：4xx（非 429）不重试；超过重试上限后抛出', async (t) => {
  const badRequest = sequencedFetch([() => errorResponse(400, 'bad request')]);
  setup(t, { fetchImpl: badRequest });
  await assert.rejects(
    () => collect(chatStream({ messages })),
    (err) => {
      assert.equal(err.status, 400);
      return true;
    },
  );
  assert.equal(badRequest.calls.length, 1);

  const alwaysDown = sequencedFetch([() => errorResponse(503, 'down')]);
  setup(t, { fetchImpl: alwaysDown });
  await assert.rejects(
    () => collect(chatStream({ messages })),
    (err) => {
      assert.equal(err.status, 503);
      return true;
    },
  );
  assert.equal(alwaysDown.calls.length, 3, '首次请求 + 默认 2 次重试');
});

test('chatStream：信号已取消时立刻抛出取消错误且不发起请求', async (t) => {
  const controller = new AbortController();
  let calls = 0;
  const fetchImpl = () => {
    calls += 1;
    return Promise.resolve(sseResponse(['不应产出']));
  };
  setup(t, { fetchImpl, env: { LLM_MAX_RETRIES: '2' } });

  controller.abort();
  await assert.rejects(
    () => collect(chatStream({ messages, signal: controller.signal })),
    (err) => {
      assert.equal(err.name, 'AbortError');
      return true;
    },
  );
  assert.equal(calls, 0, '信号已取消时不应发起请求');
});

test('环境变量：LLM_MAX_RETRIES 控制重试次数上限', async (t) => {
  const fetchImpl = sequencedFetch([() => errorResponse(500, 'boom')]);
  setup(t, { fetchImpl, env: { LLM_MAX_RETRIES: '3' } });

  await assert.rejects(() => chat({ messages }));
  assert.equal(fetchImpl.calls.length, 4, '首次请求 + 3 次重试');
});

test('环境变量：LLM_MAX_RETRIES=0 关闭重试', async (t) => {
  const fetchImpl = sequencedFetch([() => errorResponse(500, 'boom')]);
  setup(t, { fetchImpl, env: { LLM_MAX_RETRIES: '0' } });

  await assert.rejects(() => chat({ messages }));
  assert.equal(fetchImpl.calls.length, 1);
});

test('环境变量：OPENAI_MAX_RETRIES 作为别名生效；非法值回落默认 2', async (t) => {
  const aliased = sequencedFetch([() => errorResponse(502, 'boom')]);
  setup(t, { fetchImpl: aliased, env: { OPENAI_MAX_RETRIES: '1' } });
  await assert.rejects(() => chat({ messages }));
  assert.equal(aliased.calls.length, 2);

  const bogus = sequencedFetch([() => errorResponse(502, 'boom')]);
  setup(t, { fetchImpl: bogus, env: { LLM_MAX_RETRIES: 'abc' } });
  await assert.rejects(() => chat({ messages }));
  assert.equal(bogus.calls.length, 3, '非法值应回落到默认 2 次重试');
});

test('环境变量：LLM_RETRY_BASE_DELAY_MS 控制指数退避基础延迟', async (t) => {
  const fetchImpl = sequencedFetch([() => errorResponse(500, 'boom')]);
  setup(t, { fetchImpl, env: { LLM_RETRY_BASE_DELAY_MS: '20', LLM_MAX_RETRIES: '2' } });

  const startedAt = Date.now();
  await assert.rejects(() => chat({ messages }));
  const elapsed = Date.now() - startedAt;

  assert.equal(fetchImpl.calls.length, 3);
  // 退避序列：20ms、40ms，合计约 60ms。
  assert.ok(elapsed >= 55, `退避应等待约 60ms，实际 ${elapsed}ms`);
});

test('环境变量：基础延迟为 0 时重试不额外等待', async (t) => {
  const fetchImpl = sequencedFetch([() => errorResponse(500, 'boom')]);
  setup(t, { fetchImpl, env: { LLM_RETRY_BASE_DELAY_MS: '0', LLM_MAX_RETRIES: '2' } });

  const startedAt = Date.now();
  await assert.rejects(() => chat({ messages }));
  const elapsed = Date.now() - startedAt;

  assert.equal(fetchImpl.calls.length, 3);
  assert.ok(elapsed < 1000, `延迟为 0 时不应等待，实际 ${elapsed}ms`);
});
