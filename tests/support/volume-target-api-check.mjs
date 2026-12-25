import { register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve as resolvePath } from 'node:path';

/**
 * 由 tests/volume-target-api.test.mjs 以 `node --experimental-strip-types` 子进程运行：
 * 注册极简 loader 解析 `@/` 别名与 `next/server.js`，然后直接调用
 * PATCH /api/volumes/[id] 与 GET /api/books/[id]/volumes 路由（不需要启动 Next 服务器），
 * 验证卷目标字数（volumes.target_word_count）的读写与校验：
 *   - 合法值（正整数 / 整数字符串 / 0 / null）落库并可从 GET /api/books/[id]/volumes 读回；
 *   - 非法值（负数 / 小数 / 非数字字符串 / 空串 / 布尔 / 对象 / 数组）一律 400 且不落库；
 *   - 只改 summary 时不丢已设的目标字数；校验失败时同一请求里的其它字段也不落库。
 */
const srcRoot = fileURLToPath(new URL('../../src', import.meta.url));
const loaderSource = `
import { pathToFileURL } from 'node:url';
import { resolve as resolvePath } from 'node:path';
const root = ${JSON.stringify(srcRoot)};
export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('@/')) {
    return { url: pathToFileURL(resolvePath(root, specifier.slice(2))).href, shortCircuit: true };
  }
  if (specifier === 'next/server') return nextResolve('next/server.js', context);
  return nextResolve(specifier, context);
}
`;
register(`data:text/javascript,${encodeURIComponent(loaderSource)}`);
process.env.LINGWEN_DB_PATH = ':memory:';

const db = await import('../../src/lib/db.js');
const repo = await import('../../src/lib/repo.js');
const volumeRoute = await import(
  pathToFileURL(resolvePath(srcRoot, 'app/api/volumes/[id]/route.ts')).href
);
const bookVolumesRoute = await import(
  pathToFileURL(resolvePath(srcRoot, 'app/api/books/[id]/volumes/route.ts')).href
);

db.initDb(':memory:');

const book = repo.createBook({ title: '卷目标字数 API 测试' });
const bookId = Number(book.id);
repo.createChapter({ bookId, seq: 1, title: '第一章', volume: '第一卷' });
repo.createChapter({ bookId, seq: 2, title: '第二章', volume: '第二卷' });

/**
 * 调一次 PATCH /api/volumes/[id]。
 * @param {string | number} id 卷 id（路径参数）
 * @param {Record<string, unknown>} body 请求体
 * @returns {Promise<{ status: number, body: Record<string, unknown> }>}
 */
async function patchVolume(id, body) {
  const rawId = String(id);
  const request = new Request(`http://localhost/api/volumes/${rawId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const response = await volumeRoute.PATCH(request, { params: Promise.resolve({ id: rawId }) });
  return { status: response.status, body: await response.json() };
}

/** 调一次 GET /api/books/[id]/volumes，返回卷实体列表。 */
async function getBookVolumes() {
  const request = new Request(`http://localhost/api/books/${bookId}/volumes`, { method: 'GET' });
  const response = await bookVolumesRoute.GET(request, {
    params: Promise.resolve({ id: String(bookId) }),
  });
  const body = await response.json();
  return { status: response.status, volumes: body.volumes ?? [] };
}

/** 从 GET /api/books/[id]/volumes 的结果里取某卷的 target_word_count。 */
async function targetOf(volumeId) {
  const { volumes } = await getBookVolumes();
  const found = volumes.find((volume) => Number(volume.id) === Number(volumeId));
  return found === undefined ? undefined : (found.target_word_count ?? null);
}

const initial = await getBookVolumes();
const firstId = Number(initial.volumes[0].id);
const secondId = Number(initial.volumes[1].id);

// 1) 未设置时两个卷的 target_word_count 都是 null（GET 响应里就带该字段）
const initialTargets = { first: await targetOf(firstId), second: await targetOf(secondId) };

// 2) 合法值：正整数 / 整数字符串 / 0 / null
const setNumber = await patchVolume(firstId, { targetWordCount: 150000 });
const afterNumber = await targetOf(firstId);

const setString = await patchVolume(firstId, { targetWordCount: '90000' });
const afterString = await targetOf(firstId);

const setZero = await patchVolume(firstId, { targetWordCount: 0 });
const afterZero = await targetOf(firstId);

// 3) 只改 summary（未传 targetWordCount）→ 已设的目标字数保持不变
const setAgain = await patchVolume(firstId, { targetWordCount: 60000 });
const summaryOnly = await patchVolume(firstId, { summary: '第一卷简介' });
const afterSummaryOnly = await targetOf(firstId);

// 4) null 清空目标
const clearNull = await patchVolume(firstId, { targetWordCount: null });
const afterClear = await targetOf(firstId);

// 5) 非法值一律 400 且不落库
await patchVolume(firstId, { targetWordCount: 30000 });
const invalidCases = [
  ['negative', { targetWordCount: -1 }],
  ['negativeBig', { targetWordCount: -99999 }],
  ['float', { targetWordCount: 1.5 }],
  ['nan', { targetWordCount: 'abc' }],
  ['emptyString', { targetWordCount: '' }],
  ['blankString', { targetWordCount: '   ' }],
  ['decimalString', { targetWordCount: '12.5' }],
  ['boolean', { targetWordCount: true }],
  ['object', { targetWordCount: { value: 100 } }],
  ['array', { targetWordCount: [100] }],
];
/** @type {Record<string, { status: number, body: Record<string, unknown> }>} */
const invalid = {};
for (const [name, body] of invalidCases) {
  invalid[name] = await patchVolume(firstId, body);
}
const afterInvalid = await targetOf(firstId);

// 6) 混合请求：targetWordCount 非法时，同一请求里的 summary 也不落库
const mixedInvalid = await patchVolume(firstId, { summary: '不应该写入', targetWordCount: -5 });
const mixedAfter = await getBookVolumes();
const mixedVolume = mixedAfter.volumes.find((volume) => Number(volume.id) === firstId);

// 7) 其它卷不受影响
const secondTarget = await targetOf(secondId);

console.log(
  JSON.stringify({
    initialTargets,
    firstId,
    secondId,
    setNumber: { status: setNumber.status, body: setNumber.body },
    afterNumber,
    setString: { status: setString.status, body: setString.body },
    afterString,
    setZero: { status: setZero.status, body: setZero.body },
    afterZero,
    setAgain: { status: setAgain.status },
    summaryOnly: { status: summaryOnly.status, body: summaryOnly.body },
    afterSummaryOnly,
    clearNull: { status: clearNull.status, body: clearNull.body },
    afterClear,
    invalid,
    afterInvalid,
    mixedInvalid: { status: mixedInvalid.status, body: mixedInvalid.body },
    mixedSummary: mixedVolume === undefined ? null : (mixedVolume.summary ?? null),
    secondTarget,
  }),
);
