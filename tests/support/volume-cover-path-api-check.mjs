import { register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve as resolvePath } from 'node:path';

/**
 * 由 tests/volume-cover-path-api.test.mjs 以 `node --experimental-strip-types` 子进程运行：
 * 注册极简 loader 解析 `@/` 别名与 `next/server.js`，然后直接调用
 * PATCH / GET /api/volumes/[id] 与 GET /api/books/[id]/volumes 路由（不需要启动 Next 服务器），
 * 验证卷封面路径（volumes.cover_path，API 字段 coverPath）的读写与校验：
 *   - GET /api/books/[id]/volumes 与 GET /api/volumes/[id] 都带 coverPath，未设置时为 null；
 *   - PATCH 可写相对路径（反斜杠归成 `/`），null / 空串清空；
 *   - 绝对路径 / 含 `..` / 非字符串一律 400 且不落库，同一请求里的其它字段也不落库。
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

const book = repo.createBook({ title: '卷封面 API 测试' });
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
  const body = await response.json();
  return { status: response.status, body };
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

/** 从 GET /api/books/[id]/volumes 的结果里取某卷的 coverPath。 */
async function coverOf(volumeId) {
  const { volumes } = await getBookVolumes();
  const found = volumes.find((volume) => Number(volume.id) === Number(volumeId));
  return found === undefined ? undefined : (found.coverPath ?? null);
}

const initial = await getBookVolumes();
const firstId = Number(initial.volumes[0].id);
const secondId = Number(initial.volumes[1].id);

// 1) 未设置时两个卷都带 coverPath 字段，值为 null
const initialCovers = {
  first: await coverOf(firstId),
  second: await coverOf(secondId),
  hasField: Object.prototype.hasOwnProperty.call(initial.volumes[0], 'coverPath'),
};

// 2) 合法相对路径落库并可读回（book volumes 列表 + 单卷 GET）
const setRelative = await patchVolume(firstId, { coverPath: 'public/covers/vol1.jpg' });
const afterRelative = await coverOf(firstId);

// 3) 反斜杠归成 `/`
const setBackslash = await patchVolume(firstId, { coverPath: 'public\\covers\\vol1.jpg' });
const afterBackslash = await coverOf(firstId);

// 4) 只改 summary（未传 coverPath）→ 已设的封面保持不变
const summaryOnly = await patchVolume(firstId, { summary: '第一卷简介' });
const afterSummaryOnly = await coverOf(firstId);

// 5) null 清空封面；空串同样清空
const clearNull = await patchVolume(firstId, { coverPath: null });
const afterClear = await coverOf(firstId);
const setAgain = await patchVolume(firstId, { coverPath: 'covers/vol1.png' });
const clearEmpty = await patchVolume(firstId, { coverPath: '   ' });
const afterClearEmpty = await coverOf(firstId);
const emptyStatus = { setAgain: setAgain.status, clearEmpty: clearEmpty.status };

// 6) 非法值一律 400 且不落库
await patchVolume(firstId, { coverPath: 'public/covers/vol1.jpg' });
const invalidCases = [
  ['absolutePosix', { coverPath: '/etc/passwd' }],
  ['absolutePublic', { coverPath: '/public/covers/vol1.jpg' }],
  ['absoluteWindows', { coverPath: 'C:\\covers\\vol1.jpg' }],
  ['absoluteUnixBackslash', { coverPath: '\\public\\covers\\vol1.jpg' }],
  ['uncPath', { coverPath: '\\\\host\\share\\vol1.jpg' }],
  ['dotDotOnly', { coverPath: '..' }],
  ['dotDotLeading', { coverPath: '../secret.jpg' }],
  ['dotDotMiddle', { coverPath: 'public/../../etc/passwd' }],
  ['dotDotBackslash', { coverPath: 'public\\..\\secret.jpg' }],
  ['dotDotInName', { coverPath: 'public/covers/vol..1.jpg' }],
  ['number', { coverPath: 123 }],
  ['boolean', { coverPath: true }],
  ['object', { coverPath: { path: 'public/covers/vol1.jpg' } }],
  ['array', { coverPath: ['public/covers/vol1.jpg'] }],
];
/** @type {Record<string, { status: number, body: Record<string, unknown> }>} */
const invalid = {};
for (const [name, body] of invalidCases) {
  invalid[name] = await patchVolume(firstId, body);
}
const afterInvalid = await coverOf(firstId);

// 7) 混合请求：coverPath 非法时，同一请求里的 summary / status 也不落库
const mixedInvalid = await patchVolume(firstId, {
  summary: '不应该写入',
  status: 'finalized',
  coverPath: 'public/../secret.jpg',
});
const mixedAfter = await getBookVolumes();
const mixedVolume = mixedAfter.volumes.find((volume) => Number(volume.id) === firstId);

// 8) 单卷 GET 也带 coverPath
const single = await getVolume(firstId);
const singleCovers = {
  status: single.status,
  coverPath: single.body.volume?.coverPath ?? null,
  hasField:
    single.body.volume !== undefined &&
    Object.prototype.hasOwnProperty.call(single.body.volume, 'coverPath'),
};

// 9) 其它卷不受影响
const secondCover = await coverOf(secondId);

console.log(
  JSON.stringify({
    initialCovers,
    firstId,
    secondId,
    setRelative: { status: setRelative.status, body: setRelative.body },
    afterRelative,
    setBackslash: { status: setBackslash.status, body: setBackslash.body },
    afterBackslash,
    summaryOnly: { status: summaryOnly.status, body: summaryOnly.body },
    afterSummaryOnly,
    clearNull: { status: clearNull.status, body: clearNull.body },
    afterClear,
    clearEmpty: { status: clearEmpty.status, body: clearEmpty.body },
    afterClearEmpty,
    emptyStatus,
    invalid,
    afterInvalid,
    mixedInvalid: { status: mixedInvalid.status, body: mixedInvalid.body },
    mixedSummary: mixedVolume === undefined ? null : (mixedVolume.summary ?? null),
    mixedStatus: mixedVolume === undefined ? null : (mixedVolume.status ?? null),
    mixedCover: mixedVolume === undefined ? null : (mixedVolume.coverPath ?? null),
    singleCovers,
    secondCover,
  }),
);
