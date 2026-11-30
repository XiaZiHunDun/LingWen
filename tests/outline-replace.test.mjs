import assert from 'node:assert/strict';
import { test } from 'node:test';

import { closeDb, getDb, initDb } from '../src/lib/db.js';
import {
  createBook,
  createChapter,
  getChapter,
  listOutlines,
  replaceOutlines,
} from '../src/lib/repo.js';

/**
 * repo.js 用单例连接，这里沿用 db.test.mjs 的做法：
 * 每个用例先 closeDb() 再 initDb(':memory:') 拿一个全新内存库，结束时 closeDb()。
 *
 * @param {import('node:test').TestContext} t
 * @returns {import('better-sqlite3').Database}
 */
function freshDb(t) {
  closeDb();
  const db = initDb(':memory:');
  t.after(() => closeDb());
  return db;
}

test('带 id 保存并改标题：id 不变，已有章节的 outlineId 仍指向该大纲', (t) => {
  freshDb(t);
  const book = createBook({ title: '关联测试' });
  const bookId = Number(book.id);

  const created = replaceOutlines(bookId, [
    { seq: 1, title: '开端', summary: '少年持灯' },
    { seq: 2, title: '发展', summary: '夜行' },
  ]);
  assert.equal(created.length, 2, `初始应落库 2 条大纲，实际 ${created.length}`);
  const firstId = Number(created[0].id);
  const secondId = Number(created[1].id);
  assert.ok(firstId > 0 && secondId > 0, '新增大纲应拿到真实 id');

  const chapter = createChapter({ bookId, outlineId: firstId, seq: 1, title: '第一章 开端' });
  assert.equal(Number(chapter.outlineId), firstId, '章节应指向第一条大纲');

  const after = replaceOutlines(bookId, [
    { id: firstId, seq: 1, title: '开端（改）', summary: '少年持灯夜行' },
    { id: secondId, seq: 2, title: '发展', summary: '夜行' },
  ]);

  assert.deepEqual(
    after.map((row) => Number(row.id)),
    [firstId, secondId],
    '带合法 id 保存后大纲 id 必须保持不变（否则 chapters.outline_id 会悬空）',
  );
  assert.equal(after[0].title, '开端（改）', '标题应被原地更新');
  assert.equal(after[0].summary, '少年持灯夜行', '摘要应被原地更新');

  const reloaded = getChapter(chapter.id);
  assert.ok(reloaded, '章节不应消失');
  assert.equal(
    Number(reloaded.outlineId),
    firstId,
    `章节 outlineId 应仍为 ${firstId}，实际 ${reloaded.outlineId}`,
  );
  assert.ok(
    listOutlines(bookId).some((row) => Number(row.id) === Number(reloaded.outlineId)),
    '章节 outlineId 必须仍能在 outlines 表里找到对应行',
  );
});

test('新增条目拿到新 id，本次未提交的条目被删除', (t) => {
  freshDb(t);
  const bookId = Number(createBook({ title: '增删测试' }).id);

  const created = replaceOutlines(bookId, [
    { seq: 1, title: 'A' },
    { seq: 2, title: 'B' },
    { seq: 3, title: 'C' },
  ]);
  const [a, b, c] = created.map((row) => Number(row.id));
  assert.equal(created.length, 3, '初始应有 3 条');

  const after = replaceOutlines(bookId, [
    { id: a, seq: 1, title: 'A' },
    { seq: 2, title: 'D（新增）' },
  ]);

  assert.equal(after.length, 2, `覆盖后应只剩 2 条，实际 ${after.length}`);
  assert.equal(Number(after[0].id), a, '保留条目的 id 不变');
  const newId = Number(after[1].id);
  assert.ok(![a, b, c].includes(newId), `新增条目应拿到新 id，实际仍是旧 id ${newId}`);
  assert.equal(after[1].title, 'D（新增）');
  assert.equal(
    listOutlines(bookId).some((row) => Number(row.id) === b),
    false,
    '未提交的 B 必须被删除',
  );
  assert.equal(
    listOutlines(bookId).some((row) => Number(row.id) === c),
    false,
    '未提交的 C 必须被删除',
  );
});

test('传入别的书的 outline id：不篡改任何一方的既有记录，按新增处理', (t) => {
  freshDb(t);
  const bookA = Number(createBook({ title: '书 A' }).id);
  const bookB = Number(createBook({ title: '书 B' }).id);

  const [aRow] = replaceOutlines(bookA, [{ seq: 1, title: 'A-1', summary: 'A 的摘要' }]);
  const [bRow] = replaceOutlines(bookB, [{ seq: 1, title: 'B-1', summary: 'B 的摘要' }]);
  const aId = Number(aRow.id);
  const bId = Number(bRow.id);
  assert.ok(aId > 0 && bId > 0 && aId !== bId, '两本书应各自有独立 outline id');

  const after = replaceOutlines(bookA, [
    { id: bId, seq: 1, title: '企图覆盖 B', summary: 'x' },
    { id: aId, seq: 2, title: 'A-1（改）', summary: 'A 的摘要' },
  ]);

  const bRowNow = getDb().prepare('SELECT * FROM outlines WHERE id = ?').get(bId);
  assert.ok(bRowNow, '书 B 的大纲行不应被删除');
  assert.equal(bRowNow.book_id, bookB, '书 B 的行必须仍属于书 B');
  assert.equal(bRowNow.title, 'B-1', `书 B 的标题不应被跨书改写，实际 ${bRowNow.title}`);
  assert.equal(bRowNow.summary, 'B 的摘要', '书 B 的摘要不应被跨书改写');

  const aRows = listOutlines(bookA);
  assert.equal(aRows.length, 2, '跨书 id 应按新增处理，书 A 保留 2 条');
  const crossBook = aRows.find((row) => Number(row.id) !== aId);
  assert.ok(crossBook, '应存在一条新增的副本行');
  assert.notEqual(Number(crossBook.id), bId, '新增行的 id 不能等于别的书的 id');
  assert.equal(Number(crossBook.bookId), bookA, '新增行必须属于书 A');
  assert.equal(crossBook.title, '企图覆盖 B');
  assert.equal(
    aRows.find((row) => Number(row.id) === aId).title,
    'A-1（改）',
    '书 A 自己的行照常原地更新',
  );
});

test('传入不存在的 id：按新增处理，不影响既有行', (t) => {
  freshDb(t);
  const bookId = Number(createBook({ title: '无效 id' }).id);
  const [existing] = replaceOutlines(bookId, [{ seq: 1, title: '原有' }]);
  const existingId = Number(existing.id);

  const after = replaceOutlines(bookId, [
    { id: 999999, seq: 1, title: '假 id 条目' },
    { id: existingId, seq: 2, title: '原有' },
  ]);

  assert.equal(after.length, 2, '不存在的 id 应新增一行');
  const fake = after.find((row) => Number(row.id) !== existingId);
  assert.ok(fake, '应存在新增行');
  assert.notEqual(Number(fake.id), 999999, '不会凭空沿用不存在的 id');
  assert.equal(fake.title, '假 id 条目');
  assert.equal(
    after.find((row) => Number(row.id) === existingId).title,
    '原有',
    '既有行不被无效 id 影响',
  );
});

test('更新时未传 status 保留旧值；新增行 status 为 null', (t) => {
  freshDb(t);
  const bookId = Number(createBook({ title: 'status 语义' }).id);

  const [seeded] = replaceOutlines(bookId, [
    { seq: 1, title: '已定稿', summary: 's', status: 'final' },
  ]);
  const id = Number(seeded.id);
  assert.equal(seeded.status, 'final', '入参显式给 status 时应写入');

  const afterKeep = replaceOutlines(bookId, [{ id, seq: 1, title: '已定稿（改）' }]);
  assert.equal(afterKeep[0].status, 'final', `未传 status 时应保留旧值，实际 ${afterKeep[0].status}`);
  assert.equal(afterKeep[0].title, '已定稿（改）');

  const afterClear = replaceOutlines(bookId, [
    { id, seq: 1, title: '已定稿（改）', status: null },
  ]);
  assert.equal(afterClear[0].status, null, '显式传 null 时应清空 status');

  const withNew = replaceOutlines(bookId, [
    { id, seq: 1, title: '已定稿（改）' },
    { seq: 2, title: '新条目' },
  ]);
  const fresh = withNew.find((row) => row.title === '新条目');
  assert.ok(fresh, '新条目应存在');
  assert.equal(fresh.status, null, '新增行 status 缺省为 null');
});

test('不带 id 的旧入参仍可用：全部新增 + 覆盖删除', (t) => {
  freshDb(t);
  const bookId = Number(createBook({ title: '旧入参兼容' }).id);

  const first = replaceOutlines(bookId, [
    { seq: 1, title: '一' },
    { seq: 2, title: '二' },
  ]);
  const firstIds = first.map((row) => Number(row.id));
  assert.equal(first.length, 2);

  const second = replaceOutlines(bookId, [
    { seq: 1, title: '甲' },
    { seq: 2, title: '乙' },
    { seq: 3, title: '丙' },
  ]);
  assert.equal(second.length, 3, '旧入参按全新增 + 覆盖语义处理');
  assert.deepEqual(
    second.map((row) => row.title),
    ['甲', '乙', '丙'],
  );
  for (const row of second) {
    assert.ok(
      !firstIds.includes(Number(row.id)),
      `旧入参（无 id）应全部新建，实际复用了旧 id ${row.id}`,
    );
  }
  assert.equal(getDb().prepare('SELECT COUNT(*) AS c FROM outlines WHERE book_id = ?').get(bookId).c, 3);
});
