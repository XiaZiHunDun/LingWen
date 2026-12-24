import { register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve as resolvePath } from 'node:path';

/**
 * 由 tests/chapter-export-api.test.mjs 以 `node --experimental-strip-types` 子进程运行：
 * 注册极简 loader 解析 `@/` 别名，然后直接调用 GET /api/chapters/[id]/export 路由，
 * 验证 200（正文 / Content-Type / Content-Disposition 的 filename 与 filename*）/ 400 / 404 行为。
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
const route = await import(pathToFileURL(resolvePath(srcRoot, 'app/api/chapters/[id]/export/route.ts')).href);

db.initDb(':memory:');
const book = repo.createBook({ title: '单章导出 API 测试' });
const chapter = repo.createChapter({
  bookId: book.id,
  title: '风起',
  volume: '第一卷',
  content: '正文第一段。\n正文第二段。',
});
const plainChapter = repo.createChapter({
  bookId: book.id,
  title: '第二夜',
  content: '无卷正文。',
});

/**
 * 调用单章导出路由并拆出状态码 / 响应头 / 响应体。
 * @param {string} rawChapterId
 * @param {string} [query] 形如 '?format=txt' 的查询串（可为空）
 */
async function exportChapter(rawChapterId, query = '') {
  const request = new Request(`http://localhost/api/chapters/${rawChapterId}/export${query}`, {
    method: 'GET',
  });
  const response = await route.GET(request, { params: Promise.resolve({ id: rawChapterId }) });
  const contentType = response.headers.get('content-type') ?? '';
  const disposition = response.headers.get('content-disposition') ?? '';
  const raw = await response.text();
  let error = null;
  if (contentType.includes('application/json')) {
    let parsed = {};
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = {};
    }
    error = typeof parsed.error === 'string' ? parsed.error : null;
  }
  return { status: response.status, contentType, disposition, raw, error };
}

// 1) 成功（缺省 format = md）：200 + Markdown 正文 + filename / filename* 双文件名
const ok = await exportChapter(String(chapter.id));
// 2) 无卷章节：正文不出现卷信息行
const noVolume = await exportChapter(String(plainChapter.id));
// 3) 显式 txt：text/plain + .txt 文件名
const okTxt = await exportChapter(String(chapter.id), '?format=txt');
// 4) 非法 format 回落 md
const badFormat = await exportChapter(String(chapter.id), '?format=html');
// 5) 章节 id 非法：400
const badId = await exportChapter('abc');
// 6) 章节不存在：404
const notFound = await exportChapter('999999');

console.log(JSON.stringify({ ok, noVolume, okTxt, badFormat, badId, notFound }));
db.closeDb();
