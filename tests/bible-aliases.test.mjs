/**
 * 设定集别名（aliases）单测：解析 / 归一化 / 落库 / 覆盖率 / 上下文注入 / 搜索。
 *
 * 全部使用内存库（:memory:）或 /tmp 下的临时文件库，不触碰 data/lingwen.db，
 * 也不改动既有测试里的 book1 / book2 数据。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import Database from 'better-sqlite3';

import {
  parseAliases,
  normalizeAliases,
  withAliases,
  aliasesToColumn,
} from '../src/lib/bible-aliases.js';
import { initDb, getDb, closeDb } from '../src/lib/db.js';
import { createBook, addBible, updateBible, listBible } from '../src/lib/repo.js';
import { selectChapterContext } from '../src/lib/chapter-context.js';
import { summarizeBibleCoverage } from '../src/lib/bible-coverage.js';
import { filterBibleItems } from '../src/lib/bible-filter.js';

/* ------------------------------ parseAliases ------------------------------ */

test('parseAliases：JSON 数组字符串 / 中英文逗号分隔串 / 数组 都归一为 string[]', () => {
  assert.deepEqual(parseAliases('["甲","乙"]'), ['甲', '乙']);
  assert.deepEqual(parseAliases('甲, 乙，甲'), ['甲', '乙']);
  assert.deepEqual(parseAliases(['甲', ' 甲 ', '', '乙']), ['甲', '乙']);
  assert.deepEqual(parseAliases(['["甲","乙"]', '丙']), ['甲', '乙', '丙']);
});

test('parseAliases：null / undefined / 数字 / 对象 / 空串 一律返回 []', () => {
  assert.deepEqual(parseAliases(null), []);
  assert.deepEqual(parseAliases(undefined), []);
  assert.deepEqual(parseAliases(123), []);
  assert.deepEqual(parseAliases({ a: 1 }), []);
  assert.deepEqual(parseAliases('   '), []);
  assert.deepEqual(parseAliases('[]'), []);
});

test('parseAliases：trim、去空、去重且保序', () => {
  assert.deepEqual(parseAliases(' 阿李 , 小李子 , 阿李 ,, 老王 '), ['阿李', '小李子', '老王']);
});

/* ----------------------------- normalizeAliases ---------------------------- */

test('normalizeAliases：合法输入返回 { aliases }，去掉与标题相同的别名', () => {
  assert.deepEqual(normalizeAliases('小李子, 阿李').aliases, ['小李子', '阿李']);
  assert.deepEqual(normalizeAliases(['小李', '小李子'], '小李').aliases, ['小李子']);
  assert.deepEqual(normalizeAliases({ title: '小李', aliases: ['小李', '小李子'] }).aliases, [
    '小李子',
  ]);
  assert.deepEqual(normalizeAliases(null).aliases, []);
  assert.deepEqual(normalizeAliases(['阿李', '阿李']).aliases, ['阿李']);
});

test('normalizeAliases：单个别名超过 20 字报错', () => {
  const result = normalizeAliases(['x'.repeat(21)]);
  assert.match(result.error, /不能超过 20 字/);
  // 20 字正好合法（按字符计数）
  assert.deepEqual(normalizeAliases(['字'.repeat(20)]).aliases, ['字'.repeat(20)]);
});

test('normalizeAliases：超过 10 个报错', () => {
  const many = Array.from({ length: 11 }, (_, index) => `别名${index}`);
  assert.match(normalizeAliases(many).error, /最多 10 个/);
  const ten = Array.from({ length: 10 }, (_, index) => `别名${index}`);
  assert.equal(normalizeAliases(ten).aliases.length, 10);
});

test('normalizeAliases：类型非法报错', () => {
  assert.match(normalizeAliases(123).error, /别名必须是数组/);
  assert.match(normalizeAliases({ aliases: 42 }).error, /别名必须是数组/);
});

test('aliasesToColumn / withAliases：数组落库为 JSON 字符串，对外统一为数组', () => {
  assert.equal(aliasesToColumn(['小李子', '阿李']), '["小李子","阿李"]');
  assert.equal(aliasesToColumn('阿李'), '阿李');
  assert.equal(aliasesToColumn(null), null);
  assert.deepEqual(withAliases({ id: 1, aliases: '["小李子"]' }), {
    id: 1,
    aliases: ['小李子'],
  });
  assert.deepEqual(withAliases({ id: 2, aliases: null }), { id: 2, aliases: [] });
});

/* --------------------------------- 存储层 --------------------------------- */

test('db：bible 表含 aliases 列，迁移可重复执行', () => {
  const db = initDb(':memory:');
  const columns = db.pragma('table_info(bible)').map((col) => col.name);
  assert.ok(columns.includes('aliases'));
  initDb(':memory:');
  assert.deepEqual(
    db.pragma('table_info(bible)').map((col) => col.name),
    columns,
  );
});

test('repo：addBible / updateBible 支持 aliases（写库 JSON 字符串，读出不解析）', () => {
  initDb(':memory:');
  const book = createBook({ title: '别名测试书' });
  const added = addBible({
    bookId: book.id,
    category: '角色',
    title: '小李',
    content: '主角',
    aliases: ['小李子', '阿李'],
  });
  // 读出不解析：仍是 JSON 字符串
  assert.equal(added.aliases, '["小李子","阿李"]');
  assert.equal(typeof added.aliases, 'string');
  // 对外响应走 withAliases 转数组
  assert.deepEqual(withAliases(added).aliases, ['小李子', '阿李']);

  const patched = updateBible(added.id, { aliases: ['阿李'] });
  assert.deepEqual(withAliases(patched).aliases, ['阿李']);

  // 只传 aliases 也算有效更新（分隔串同样支持）
  const aliasOnly = updateBible(added.id, { aliases: '阿李，小李子' });
  assert.deepEqual(withAliases(aliasOnly).aliases, ['阿李', '小李子']);
  assert.equal(aliasOnly.category, '角色');

  const listed = listBible(book.id);
  assert.equal(listed.length, 1);
  assert.deepEqual(withAliases(listed[0]).aliases, ['阿李', '小李子']);
});

test('API 校验口径：POST / PATCH 的别名经 normalizeAliases 校验（失败 400）', () => {
  // POST：数组或分隔串均合法
  assert.deepEqual(normalizeAliases(['小李子', '阿李'], '小李').aliases, ['小李子', '阿李']);
  assert.deepEqual(normalizeAliases('小李子，阿李', '小李').aliases, ['小李子', '阿李']);
  // PATCH：只传 aliases 时的归一与校验
  assert.deepEqual(normalizeAliases(['阿李'], '小李').aliases, ['阿李']);
  assert.match(normalizeAliases(['y'.repeat(21)]).error, /不能超过 20 字/);
  assert.match(
    normalizeAliases(Array.from({ length: 12 }, (_, i) => `a${i}`)).error,
    /最多 10 个/,
  );
});

/* -------------------------------- 覆盖率 --------------------------------- */

test('bible-coverage：别名命中计入 occurrences / chapterCount / outlineCount', () => {
  const result = summarizeBibleCoverage({
    bible: [
      { id: 1, title: '李四', category: '角色', aliases: ['四哥'] },
      { id: 2, title: '王五', category: '角色', aliases: [] },
    ],
    chapters: [
      { id: 1, title: '第一章', content: '四哥登场' },
      { id: 2, title: '第二章', content: '无关内容' },
    ],
    outlines: [{ id: 1, title: '李四线', summary: '四哥' }],
  });

  const byTitle = Object.fromEntries(result.items.map((item) => [item.title, item]));
  assert.deepEqual(byTitle['李四'].aliases, ['四哥']);
  // 正文 1 次（四哥）+ 大纲标题 1 次（李四）+ 大纲摘要 1 次（四哥）
  assert.equal(byTitle['李四'].occurrences, 3);
  assert.equal(byTitle['李四'].chapterCount, 1);
  assert.equal(byTitle['李四'].outlineCount, 1);

  assert.deepEqual(byTitle['王五'].aliases, []);
  assert.equal(byTitle['王五'].occurrences, 0);
  assert.equal(byTitle['王五'].chapterCount, 0);
  assert.equal(byTitle['王五'].outlineCount, 0);
});

/* ------------------------------ 上下文注入 -------------------------------- */

test('chapter-context：别名参与相关性排序，并在设定块里展示「（别名：…）」', () => {
  const result = selectChapterContext({
    bible: [
      { id: 1, category: '角色', title: '老王', content: '配角', aliases: [] },
      { id: 2, category: '角色', title: '小李', content: '主角', aliases: ['小李子', '阿李'] },
    ],
    chapters: [{ id: 10, seq: 1, title: '雨夜' }],
    currentChapter: { id: 10, seq: 1, title: '雨夜' },
    instruction: '小李子与阿李登场',
  });

  const block = result.blocks.find((item) => item.key === 'bible');
  assert.ok(block, '应有设定集块');
  const lines = block.content.split('\n');
  // 命中别名的「小李」排第一
  assert.match(lines[1], /角色·小李（别名：小李子、阿李）：主角/);
  // 无别名的条目保持原格式
  assert.match(lines[2], /角色·老王：配角/);
  assert.equal(result.stats.bibleMentioned, 1);
});

/* -------------------------------- 搜索 ----------------------------------- */

test('bible-filter：搜索能按别名命中（数组与 JSON 串两种形态）', () => {
  const items = [
    { id: 1, title: '小李', content: '主角', category: '角色', aliases: ['小李子', '阿李'] },
    { id: 2, title: '老王', content: '配角', category: '角色', aliases: '["隔壁老王"]' },
    { id: 3, title: '城门', content: '地点', category: '地点', aliases: [] },
  ];
  assert.deepEqual(
    filterBibleItems(items, { query: '小李子' }).map((item) => item.id),
    [1],
  );
  assert.deepEqual(
    filterBibleItems(items, { query: '阿李' }).map((item) => item.id),
    [1],
  );
  assert.deepEqual(
    filterBibleItems(items, { query: '隔壁老王' }).map((item) => item.id),
    [2],
  );
  assert.deepEqual(
    filterBibleItems(items, { query: '无关词' }).map((item) => item.id),
    [],
  );
});

/* ------------------------- 老库兼容（最后执行，会换库） ---------------------- */

test('db：老库（bible 无 aliases 列）启动时自动补列且不丢数据', () => {
  const file = '/tmp/lingwen-alias-legacy.db';
  fs.rmSync(file, { force: true });
  const raw = new Database(file);
  raw.exec(`
    CREATE TABLE books (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      genre TEXT,
      summary TEXT,
      style TEXT,
      created_at TEXT,
      updated_at TEXT
    );
    CREATE TABLE bible (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
      category TEXT,
      title TEXT,
      content TEXT
    );
    INSERT INTO books (title) VALUES ('老书');
    INSERT INTO bible (book_id, category, title, content) VALUES (1, '角色', '小李', '主角');
  `);
  raw.close();

  initDb(file);
  const db = getDb();
  assert.ok(db.pragma('table_info(bible)').map((col) => col.name).includes('aliases'));
  const row = db.prepare('SELECT * FROM bible WHERE id = 1').get();
  assert.equal(row.title, '小李');
  assert.equal(row.content, '主角');
  assert.equal(row.aliases, null);
  closeDb();
  fs.rmSync(file, { force: true });
});
