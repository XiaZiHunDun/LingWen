import { register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve as resolvePath } from 'node:path';

/**
 * 由 tests/chapter-revision-delete.test.mjs 以 `node --experimental-strip-types` 子进程运行：
 * 注册极简 loader 解析 `@/` 别名与 `next/server.js`，然后直接调用
 * DELETE /api/chapters/[id]/revisions/[revisionId] 路由，验证 200 / 400 / 404 行为
 * （不需要启动 Next 服务器，写法与 tests/support/chapter-api-check.mjs 一致）。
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
const route = await import(
  pathToFileURL(resolvePath(srcRoot, 'app/api/chapters/[id]/revisions/[revisionId]/route.ts')).href
);

db.initDb(':memory:');
const book = repo.createBook({ title: '版本删除 API 测试' });
const chapter = repo.createChapter({ bookId: book.id, title: '第一章', content: '初始正文' });
const first = repo.createChapterRevision({ chapterId: chapter.id, content: '快照一', source: 'manual' });
const second = repo.createChapterRevision({ chapterId: chapter.id, content: '快照二', source: 'manual' });

/**
 * @param {string} rawChapterId
 * @param {string} revisionId
 * @returns {Promise<{ status: number, body: Record<string, unknown> }>}
 */
async function deleteRevision(rawChapterId, revisionId) {
  const request = new Request(
    `http://localhost/api/chapters/${rawChapterId}/revisions/${revisionId}`,
    { method: 'DELETE' },
  );
  const response = await route.DELETE(request, {
    params: Promise.resolve({ id: rawChapterId, revisionId }),
  });
  return { status: response.status, body: await response.json() };
}

// 1) 成功删除：两条快照删掉一条，剩 1 条
const deleted = await deleteRevision(String(chapter.id), first.id);
const remaining = repo.listChapterRevisions(chapter.id).length;

// 2) 只剩一条：400
const lastOne = await deleteRevision(String(chapter.id), second.id);

// 3) 404：章节不存在 / 快照不存在
const chapterNotFound = await deleteRevision('999999', second.id);
const revisionNotFound = await deleteRevision(String(chapter.id), 'no-such-revision');

console.log(
  JSON.stringify({
    deleted: { status: deleted.status, ok: deleted.body.ok, remaining },
    lastOne: { status: lastOne.status, error: lastOne.body.error },
    chapterNotFound: { status: chapterNotFound.status, error: chapterNotFound.body.error },
    revisionNotFound: { status: revisionNotFound.status, error: revisionNotFound.body.error },
  }),
);
db.closeDb();
