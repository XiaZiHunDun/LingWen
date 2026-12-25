import { register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve as resolvePath } from 'node:path';

/**
 * 由 tests/volume-status-api.test.mjs 以 `node --experimental-strip-types` 子进程运行：
 * 注册极简 loader 解析 `@/` 别名与 `next/server.js`，然后直接调用
 * GET / PATCH /api/volumes/[id] 与 GET /api/books/[id]/volumes 路由（不需要启动 Next 服务器），
 * 验证卷状态（volumes.status）的读写与校验：
 *   - 初始 status 为 null（未设置），GET 响应里就带该字段；
 *   - 合法值 planning / writing / finalized 落库并可从 GET /api/volumes/[id]
 *     与 GET /api/books/[id]/volumes 读回；
 *   - 首尾空白被剥掉；只改其它字段时不丢已设的 status；null 清空状态；
 *   - 非法值（draft / 空串 / 大写 / 数字 / 布尔 / 对象 / 数组）一律 400 且不落库，
 *     同一请求里的其它字段也不落库；其它卷不受影响。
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

const book = repo.createBook({ title: '卷状态 API 测试' });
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

/** 调一次 GET /api/volumes/[id]。 */
async function getVolume(id) {
  const rawId = String(id);
  const request = new Request(`http://localhost/api/volumes/${rawId}`, { method: 'GET' });
  const response = await volumeRoute.GET(request, { params: Promise.resolve({ id: rawId }) });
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

/** 从 GET /api/books/[id]/volumes 的结果里取某卷的 status。 */
async function statusOf(volumeId) {
  const { volumes } = await getBookVolumes();
  const found = volumes.find((volume) => Number(volume.id) === Number(volumeId));
  return found === undefined ? undefined : (found.status ?? null);
}

const initial = await getBookVolumes();
const firstId = Number(initial.volumes[0].id);
const secondId = Number(initial.volumes[1].id);

// 1) 未设置时两个卷的 status 都是 null（GET 响应里就带该字段）
const initialStatuses = { first: await statusOf(firstId), second: await statusOf(secondId) };
const initialHasKey = initial.volumes.every((volume) => 'status' in volume);

// 2) 合法值：planning / writing / finalized 逐个写入并读回
const setPlanning = await patchVolume(firstId, { status: 'planning' });
const afterPlanning = await statusOf(firstId);
const singleAfterPlanning = await getVolume(firstId);

const setWriting = await patchVolume(firstId, { status: 'writing' });
const afterWriting = await statusOf(firstId);

const setFinalized = await patchVolume(firstId, { status: 'finalized' });
const afterFinalized = await statusOf(firstId);
const singleAfterFinalized = await getVolume(firstId);

// 3) 首尾空白被剥掉（落库为规范值）
const setTrimmed = await patchVolume(firstId, { status: '  writing  ' });
const afterTrimmed = await statusOf(firstId);

// 4) 只改 summary（未传 status）→ 已设的 status 保持不变；只改 status 不丢其它字段
const setAgain = await patchVolume(firstId, { status: 'planning', targetWordCount: 40000 });
const summaryOnly = await patchVolume(firstId, { summary: '第一卷简介' });
const afterSummaryOnly = await getBookVolumes();
const summaryOnlyVolume = afterSummaryOnly.volumes.find(
  (volume) => Number(volume.id) === firstId,
);

// 5) null 清空状态（= 未设置）
const clearNull = await patchVolume(firstId, { status: null });
const afterClear = await statusOf(firstId);
const singleAfterClear = await getVolume(firstId);

// 6) 非法值一律 400 且不落库
await patchVolume(firstId, { status: 'writing' });
const invalidCases = [
  ['draft', { status: 'draft' }],
  ['done', { status: 'done' }],
  ['unknown', { status: 'unknown' }],
  ['emptyString', { status: '' }],
  ['blankString', { status: '   ' }],
  ['uppercase', { status: 'WRITING' }],
  ['commaJoined', { status: 'planning,writing' }],
  ['number', { status: 1 }],
  ['boolean', { status: true }],
  ['object', { status: { value: 'planning' } }],
  ['array', { status: ['planning'] }],
];
/** @type {Record<string, { status: number, body: Record<string, unknown> }>} */
const invalid = {};
for (const [name, body] of invalidCases) {
  invalid[name] = await patchVolume(firstId, body);
}
const afterInvalid = await statusOf(firstId);

// 7) 混合请求：status 非法时，同一请求里的 summary / targetWordCount 也不落库
const mixedInvalid = await patchVolume(firstId, {
  summary: '不应该写入',
  targetWordCount: 123456,
  status: 'nope',
});
const mixedAfter = await getBookVolumes();
const mixedVolume = mixedAfter.volumes.find((volume) => Number(volume.id) === firstId);

// 8) 其它卷不受影响
const secondStatus = await statusOf(secondId);

console.log(
  JSON.stringify({
    firstId,
    secondId,
    initialStatuses,
    initialHasKey,
    setPlanning: { status: setPlanning.status, body: setPlanning.body },
    afterPlanning,
    singleAfterPlanning,
    setWriting: { status: setWriting.status, body: setWriting.body },
    afterWriting,
    setFinalized: { status: setFinalized.status, body: setFinalized.body },
    afterFinalized,
    singleAfterFinalized,
    setTrimmed: { status: setTrimmed.status, body: setTrimmed.body },
    afterTrimmed,
    setAgain: { status: setAgain.status, body: setAgain.body },
    summaryOnly: {
      status: summaryOnly.status,
      summary: summaryOnlyVolume === undefined ? null : (summaryOnlyVolume.summary ?? null),
      statusValue: summaryOnlyVolume === undefined ? null : (summaryOnlyVolume.status ?? null),
      targetWordCount:
        summaryOnlyVolume === undefined ? null : (summaryOnlyVolume.target_word_count ?? null),
    },
    clearNull: { status: clearNull.status, body: clearNull.body },
    afterClear,
    singleAfterClear,
    invalid,
    afterInvalid,
    mixedInvalid: { status: mixedInvalid.status, body: mixedInvalid.body },
    mixedSummary: mixedVolume === undefined ? null : (mixedVolume.summary ?? null),
    mixedTargetWordCount:
      mixedVolume === undefined ? null : (mixedVolume.target_word_count ?? null),
    mixedStatus: mixedVolume === undefined ? null : (mixedVolume.status ?? null),
    secondStatus,
  }),
);
