import { register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve as resolvePath } from 'node:path';

/**
 * 由 tests/book-md-bundle-api.test.mjs 以 `node --experimental-strip-types` 子进程运行：
 * 注册极简 loader 解析 `@/` 别名，然后直接调用 GET /api/books/[id]/export/bundle 路由，
 * 验证 200（ZIP 响应体 / Content-Type / Content-Disposition 双文件名 / 包内条目）、
 * include=outline,bible 附录、空书、format 回落、400 / 404 行为。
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
  return nextResolve(specifier, context);
}
`;
register(`data:text/javascript,${encodeURIComponent(loaderSource)}`);
process.env.LINGWEN_DB_PATH = ':memory:';

const db = await import('../../src/lib/db.js');
const repo = await import('../../src/lib/repo.js');
const route = await import(
  pathToFileURL(resolvePath(srcRoot, 'app/api/books/[id]/export/bundle/route.ts')).href
);

db.initDb(':memory:');
const emptyBook = repo.createBook({ title: '空书' });
const book = repo.createBook({ title: '三卷书', genre: '玄幻', summary: '一句话简介。' });
repo.createChapter({
  bookId: book.id,
  title: '起点',
  volume: '第一卷 风起',
  content: '第一段。\n第二段。',
});
repo.createChapter({
  bookId: book.id,
  title: '风来',
  volume: '第一卷 风起',
  content: '第二章正文。',
});
repo.createChapter({
  bookId: book.id,
  title: '插曲',
  content: '无卷正文。',
});
repo.replaceOutlines(book.id, [{ seq: 1, title: '起承转合', summary: '开局' }]);
repo.addBible({ bookId: book.id, category: '人物', title: '张三', content: '主角' });

/**
 * 调用整书 Markdown 包导出路由并拆出状态码 / 响应头 / 响应体。
 * 成功响应（ZIP）以 base64 传出，JSON 错误体取出 error。
 * @param {string} rawBookId
 * @param {string} [query] 形如 '?format=zip' 的查询串（可为空）
 */
async function exportBundle(rawBookId, query = '') {
  const request = new Request(
    `http://localhost/api/books/${rawBookId}/export/bundle${query}`,
    { method: 'GET' },
  );
  const response = await route.GET(request, { params: Promise.resolve({ id: rawBookId }) });
  const contentType = response.headers.get('content-type') ?? '';
  const disposition = response.headers.get('content-disposition') ?? '';
  const buffer = Buffer.from(await response.arrayBuffer());
  let error = null;
  if (contentType.includes('application/json')) {
    let parsed = {};
    try {
      parsed = JSON.parse(buffer.toString('utf8'));
    } catch {
      parsed = {};
    }
    error = typeof parsed.error === 'string' ? parsed.error : null;
  }
  return {
    status: response.status,
    contentType,
    disposition,
    base64: contentType.includes('application/zip') ? buffer.toString('base64') : '',
    error,
  };
}

// 1) 成功（format=zip）：ZIP + README + 按卷分目录章节
const ok = await exportBundle(String(book.id), '?format=zip');
// 2) include=outline,bible：附带两篇附录文件与 README 链接
const withAppendix = await exportBundle(String(book.id), '?format=zip&include=outline,bible');
// 3) 只含 outline（附带未知值忽略）
const outlineOnly = await exportBundle(String(book.id), '?include=outline,unknown');
// 4) 空书：仅 README
const empty = await exportBundle(String(emptyBook.id), '?format=zip');
// 5) 缺省 format / 非法 format：一律回落 zip
const noFormat = await exportBundle(String(book.id));
const badFormat = await exportBundle(String(book.id), '?format=md');
// 6) 书籍 id 非法：400
const badId = await exportBundle('abc');
// 7) 书籍不存在：404
const notFound = await exportBundle('999999');

console.log(
  JSON.stringify({
    ok,
    withAppendix,
    outlineOnly,
    empty,
    noFormat,
    badFormat,
    badId,
    notFound,
  }),
);
db.closeDb();
