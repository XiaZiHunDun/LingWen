import assert from 'node:assert/strict';
import { register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve as resolvePath } from 'node:path';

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
  pathToFileURL(resolvePath(srcRoot, 'app/api/books/[id]/rollup/route.ts')).href
);

db.initDb(':memory:');
const book = repo.createBook({ title: '滚动摘要书' });
const ch1 = repo.createChapter({
  bookId: book.id,
  seq: 1,
  title: '第一章',
  content: '正文一',
  summary: '摘要一',
});
repo.createChapter({
  bookId: book.id,
  seq: 2,
  title: '第二章',
  content: '正文二',
  summary: '摘要二',
});

const getRes = await route.GET(new Request('http://test'), {
  params: Promise.resolve({ id: String(book.id) }),
});
assert.equal(getRes.status, 200);
const getJson = await getRes.json();
assert.ok(getJson.derived.bookBody.includes('第一章') || getJson.derived.bookBody.includes('摘要'));

repo.updateBook(book.id, {
  rollupSummary: '浓缩缓存文本',
  rollupMeta: JSON.stringify({ throughChapterId: ch1.id, updatedAt: '2026-01-01' }),
});
const getCached = await route.GET(new Request('http://test'), {
  params: Promise.resolve({ id: String(book.id) }),
});
const cachedJson = await getCached.json();
assert.equal(cachedJson.cachedBookRollup, '浓缩缓存文本');

const badPost = await route.POST(
  new Request('http://test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentChapterId: Number(ch1.id) }),
  }),
  { params: Promise.resolve({ id: String(book.id) }) },
);
const badJson = await badPost.json();
assert.equal(badPost.status, 400);
assert.match(String(badJson.error ?? ''), /前文章节/);