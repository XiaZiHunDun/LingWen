import { register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve as resolvePath } from 'node:path';

/**
 * 由 tests/chapter-save-api.test.mjs 以 `node --experimental-strip-types` 子进程运行：
 * 注册极简 loader 解析 `@/` 别名与 `next/server.js`，然后直接调用 PATCH 路由，
 * 验证乐观锁 API 的 200 / 409 行为（不需要启动 Next 服务器）。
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
const route = await import(pathToFileURL(resolvePath(srcRoot, 'app/api/chapters/[id]/route.ts')).href);

db.initDb(':memory:');
const book = repo.createBook({ title: 'API 版本测试' });
const chapter = repo.createChapter({ bookId: book.id, title: '第一章', content: '初始正文' });

/**
 * @param {Record<string, unknown>} body
 * @returns {Promise<{ status: number, body: Record<string, unknown> }>}
 */
async function patchChapter(body) {
  const request = new Request(`http://localhost/api/chapters/${chapter.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const response = await route.PATCH(request, {
    params: Promise.resolve({ id: String(chapter.id) }),
  });
  return { status: response.status, body: await response.json() };
}

const saved = await patchChapter({ content: '第一次保存', version: 1 });
const conflict = await patchChapter({ content: '过期覆盖', version: 1 });
const latest = repo.getChapter(chapter.id);
console.log(
  JSON.stringify({
    saved: { status: saved.status, version: saved.body.chapter?.version, content: saved.body.chapter?.content },
    conflict: {
      status: conflict.status,
      flag: conflict.body.conflict,
      version: conflict.body.chapter?.version,
      content: conflict.body.chapter?.content,
      error: conflict.body.error,
    },
    latest: { version: latest.version, content: latest.content },
  }),
);
