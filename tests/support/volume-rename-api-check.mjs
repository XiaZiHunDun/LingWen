import { register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve as resolvePath } from 'node:path';

/**
 * 由 tests/volume-rename-api.test.mjs 以 `node --experimental-strip-types` 子进程运行：
 * 注册极简 loader 解析 `@/` 别名与 `next/server.js`，然后直接调用
 * PATCH /api/books/[id]/volumes 路由（不需要启动 Next 服务器），
 * 验证「旧卷名首尾空格兼容 / 新卷名 trim / 清除卷 / 空旧卷名 400 / 不波及其它卷与其它书」。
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
const route = await import(pathToFileURL(resolvePath(srcRoot, 'app/api/books/[id]/volumes/route.ts')).href);

db.initDb(':memory:');

const book = repo.createBook({ title: '卷改名 API 测试' });
const bookId = Number(book.id);
const otherBook = repo.createBook({ title: '其它书' });
const otherBookId = Number(otherBook.id);

const c1 = Number(repo.createChapter({ bookId, seq: 1, title: '第一章' }).id);
const c2 = Number(repo.createChapter({ bookId, seq: 2, title: '第二章' }).id);
const c3 = Number(repo.createChapter({ bookId, seq: 3, title: '第三章' }).id);
const otherChapter = Number(repo.createChapter({ bookId: otherBookId, seq: 1, title: '别书第一章' }).id);

// 直接写库，模拟历史章节里带首尾空白的卷名（不经过任何归一）
const dirty = db.getDb().prepare('UPDATE chapters SET volume = ? WHERE id = ?');
dirty.run(' 第一卷 ', c1); // 半角空格
dirty.run('\u3000第一卷\u3000', c2); // 全角空格
dirty.run('第二卷', c3);
dirty.run(' 第一卷 ', otherChapter);

/**
 * 调一次 PATCH /api/books/[id]/volumes。
 * @param {Record<string, unknown>} body 请求体
 * @param {{ id?: string | number }} [options] 覆盖路径参数（验证非法 id / 不存在书）
 * @returns {Promise<{ status: number, body: Record<string, unknown> }>}
 */
async function patchVolumes(body, options = {}) {
  const rawId = options.id === undefined ? String(bookId) : String(options.id);
  const request = new Request(`http://localhost/api/books/${rawId}/volumes`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const response = await route.PATCH(request, { params: Promise.resolve({ id: rawId }) });
  return { status: response.status, body: await response.json() };
}

/** 汇总某章当前的卷名与版本号。 */
function snapshot(id) {
  const chapter = repo.getChapter(id);
  return { volume: chapter.volume ?? null, version: chapter.version };
}

const beforeRename = { c1: snapshot(c1), c2: snapshot(c2), c3: snapshot(c3), other: snapshot(otherChapter) };

// 1) 改名：库里旧卷名带首尾空格 / 入参旧卷名带首尾空格 / 新卷名带首尾空格
const rename = await patchVolumes({ from: '  第一卷 ', to: '  第一卷 风起  ' });
const afterRename = { c1: snapshot(c1), c2: snapshot(c2), c3: snapshot(c3), other: snapshot(otherChapter) };

// 2) 再次改名时把旧卷名写成带全角空格的脏值，确认照旧命中
dirty.run('\u3000第一卷 风起\u3000', c1);
const renameDirtyAgain = await patchVolumes({ from: '\u00a0第一卷 风起 ', to: '第一卷 续' });

// 3) 清除卷：to 传 null
const clearNull = await patchVolumes({ from: ' 第一卷 续 ', to: null });
const afterClearNull = { c1: snapshot(c1), c2: snapshot(c2) };

// 4) 清除卷：to 传纯空白字符串（trim 后为空 → 同样按清除处理）
dirty.run(' 第三卷 ', c1);
const clearBlank = await patchVolumes({ from: '第三卷', to: '   ' });
const afterClearBlank = { c1: snapshot(c1) };

// 5) 空旧卷名 / 非法入参仍按原校验拒绝
const emptyFrom = await patchVolumes({ from: '', to: '新卷' });
const blankFrom = await patchVolumes({ from: ' \u3000 ', to: '新卷' });
const missingFrom = await patchVolumes({ to: '新卷' });
const numericFrom = await patchVolumes({ from: 123, to: '新卷' });
const badTo = await patchVolumes({ from: '第二卷', to: 42 });

// 6) 路径参数校验 + 不存在的书
const badId = await patchVolumes({ from: '第二卷', to: '第三卷' }, { id: 'abc' });
const missingBook = await patchVolumes({ from: '第二卷', to: '第三卷' }, { id: '999999' });

const afterAll = {
  c1: snapshot(c1),
  c2: snapshot(c2),
  c3: snapshot(c3),
  other: snapshot(otherChapter),
};

console.log(
  JSON.stringify({
    beforeRename,
    rename: { status: rename.status, body: rename.body },
    afterRename,
    renameDirtyAgain: { status: renameDirtyAgain.status, body: renameDirtyAgain.body },
    clearNull: { status: clearNull.status, body: clearNull.body },
    afterClearNull,
    clearBlank: { status: clearBlank.status, body: clearBlank.body },
    afterClearBlank,
    emptyFrom: { status: emptyFrom.status, body: emptyFrom.body },
    blankFrom: { status: blankFrom.status, body: blankFrom.body },
    missingFrom: { status: missingFrom.status, body: missingFrom.body },
    numericFrom: { status: numericFrom.status, body: numericFrom.body },
    badTo: { status: badTo.status, body: badTo.body },
    badId: { status: badId.status, body: badId.body },
    missingBook: { status: missingBook.status, body: missingBook.body },
    afterAll,
  }),
);
