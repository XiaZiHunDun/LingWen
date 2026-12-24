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
const route = await import(pathToFileURL(resolvePath(srcRoot, 'app/api/search/route.ts')).href);

db.initDb(':memory:');
const book = repo.createBook({ title: '搜索测试书' });
repo.createChapter({
  bookId: book.id,
  title: '剑指苍穹',
  content: '少年离乡上山修道，剑意初成。',
});
repo.replaceOutlines(book.id, [
  { seq: 1, title: '卷末高潮', summary: '宗门大比与剑阵对决。', status: 'draft' },
]);
repo.addBible({
  bookId: book.id,
  category: '地点',
  title: '青云宗',
  content: '主角拜师的山门。',
});

async function search(q, limit) {
  const query = limit === undefined ? `?q=${encodeURIComponent(q)}` : `?q=${encodeURIComponent(q)}&limit=${limit}`;
  const request = new Request(`http://localhost/api/search${query}`, { method: 'GET' });
  const response = await route.GET(request);
  const json = await response.json();
  return { status: response.status, json };
}

const empty = await search('');
assert.equal(empty.status, 200);
assert.equal(empty.json.total, 0);
assert.deepEqual(empty.json.items, []);

const hit = await search('剑');
assert.equal(hit.status, 200);
assert.ok(hit.json.total >= 1, '应命中章节标题或正文中的「剑」');
assert.ok(hit.json.items.some((item) => item.type === 'chapter' && item.title.includes('剑')));

const ranked = await search('宗门');
assert.equal(ranked.status, 200);
assert.ok(ranked.json.items.length >= 1);

const limited = await search('剑', 1);
assert.equal(limited.status, 200);
assert.equal(limited.json.items.length, 1);

console.log('search-api-check: ok');