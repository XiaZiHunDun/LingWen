import { register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve as resolvePath } from 'node:path';

/**
 * 由 tests/chapter-revision-export.test.mjs 以 `node --experimental-strip-types` 子进程运行：
 * 注册极简 loader 解析 `@/` 别名，然后直接调用
 * GET /api/chapters/[id]/revisions/[revisionId]/export 路由，验证 200 / 400 / 404 行为。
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
  pathToFileURL(
    resolvePath(srcRoot, 'app/api/chapters/[id]/revisions/[revisionId]/export/route.ts'),
  ).href
);

db.initDb(':memory:');
const book = repo.createBook({ title: '版本导出 API 测试' });
const chapter = repo.createChapter({ bookId: book.id, title: '第一章 启程', content: '当前正文' });
const otherChapter = repo.createChapter({ bookId: book.id, title: '第二章', content: '别章正文' });
const snapshot = repo.createChapterRevision({
  chapterId: chapter.id,
  content: '# 快照正文\n\n第一段。',
  source: 'manual',
});
const otherSnapshot = repo.createChapterRevision({
  chapterId: otherChapter.id,
  content: '别章快照',
  source: 'manual',
});

/**
 * @param {string} rawChapterId
 * @param {string} revisionId
 */
async function exportRevision(rawChapterId, revisionId) {
  const request = new Request(
    `http://localhost/api/chapters/${rawChapterId}/revisions/${revisionId}/export`,
    { method: 'GET' },
  );
  const response = await route.GET(request, {
    params: Promise.resolve({ id: rawChapterId, revisionId }),
  });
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

// 1) 成功：200 + text/markdown; charset=utf-8 + 响应体即快照 content
const ok = await exportRevision(String(chapter.id), snapshot.id);
// 2) 章节不存在：404
const chapterNotFound = await exportRevision('999999', snapshot.id);
// 3) 版本不存在：404
const revisionNotFound = await exportRevision(String(chapter.id), 'no-such-revision');
// 4) 版本属于别的章节：404
const wrongChapter = await exportRevision(String(chapter.id), otherSnapshot.id);
// 5) 章节 id 非法：400
const badId = await exportRevision('abc', snapshot.id);

console.log(
  JSON.stringify({
    ok,
    chapterNotFound,
    revisionNotFound,
    wrongChapter,
    badId,
  }),
);
db.closeDb();
