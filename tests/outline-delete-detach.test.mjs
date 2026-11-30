import assert from 'node:assert/strict';
import { test } from 'node:test';

import { closeDb, initDb } from '../src/lib/db.js';
import {
  createBook,
  createChapter,
  getChapter,
  listOutlines,
  replaceOutlines,
} from '../src/lib/repo.js';

/**
 * 沿用 outline-replace.test.mjs 的 freshDb 写法：repo.js 用单例连接，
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

test('删除大纲条目：解除关联章节的 outline_id，正文与标题保留', (t) => {
  freshDb(t);
  const book = createBook({ title: '删除大纲 A' });
  const bookId = Number(book.id);

  const created = replaceOutlines(bookId, [
    { seq: 1, title: '开端', summary: '少年持灯' },
    { seq: 2, title: '发展', summary: '夜行' },
    { seq: 3, title: '高潮', summary: '灯灭' },
  ]);
  assert.equal(created.length, 3, `初始应落库 3 条大纲，实际 ${created.length}`);
  const id1 = Number(created[0].id);
  const id2 = Number(created[1].id);
  const id3 = Number(created[2].id);

  const chapterA = createChapter({ bookId, outlineId: id1, seq: 1, title: '第一章 开端' });
  const chapterB = createChapter({ bookId, outlineId: id2, seq: 2, title: '第二章 发展' });
  // 不挂大纲的章节，删除大纲后不应被影响。
  const chapterFree = createChapter({ bookId, seq: 3, title: '番外 无大纲' });

  const beforeA = getChapter(chapterA.id);
  const beforeB = getChapter(chapterB.id);
  const beforeFree = getChapter(chapterFree.id);
  assert.ok(beforeA && beforeB && beforeFree, '三个章节都应创建成功');

  // 只保留 id3；id1 / id2 被删除（标题不动，仅整体覆盖列表）。
  const options = {};
  const remaining = replaceOutlines(
    bookId,
    [{ id: id3, seq: 1, title: '高潮', summary: '灯灭' }],
    options,
  );

  assert.equal(options.detachedChapters, 2, `应解除 2 章关联，实际 ${options.detachedChapters}`);
  assert.equal(remaining.length, 1, '删除后应只剩 1 条大纲');

  const afterA = getChapter(chapterA.id);
  const afterB = getChapter(chapterB.id);
  assert.ok(afterA && afterB, '解除关联不应删除章节');
  assert.equal(afterA.outlineId ?? null, null, '章节 A 的 outlineId 应被置空');
  assert.equal(afterB.outlineId ?? null, null, '章节 B 的 outlineId 应被置空');
  assert.equal(afterA.title, beforeA.title, '章节 A 标题应保留');
  assert.equal(afterB.title, beforeB.title, '章节 B 标题应保留');
  assert.equal(afterA.content, beforeA.content, '章节 A 正文应保留');
  assert.equal(afterB.content, beforeB.content, '章节 B 正文应保留');

  const afterFree = getChapter(chapterFree.id);
  assert.ok(afterFree, '未挂大纲的章节不应消失');
  assert.equal(afterFree.title, beforeFree.title, '未挂大纲的章节标题不受影响');
  assert.equal(afterFree.content, beforeFree.content, '未挂大纲的章节正文不受影响');
  assert.equal(afterFree.outlineId ?? null, null, '未挂大纲的章节 outlineId 仍为 null');

  // 同一列表再保存一次：没有新的删除，detachedChapters 归零。
  const againOptions = {};
  const again = replaceOutlines(bookId, [{ id: id3, seq: 1, title: '高潮', summary: '灯灭' }], againOptions);
  assert.equal(again.length, 1, '再次保存后仍只剩 1 条大纲');
  assert.equal(againOptions.detachedChapters, 0, '无删除时 detachedChapters 应为 0');
});

test('跨书隔离：删除书 A 的大纲不影响书 B 的章节关联', (t) => {
  freshDb(t);
  const bookA = createBook({ title: '删除大纲 A' });
  const bookAId = Number(bookA.id);
  const aOutlines = replaceOutlines(bookAId, [
    { seq: 1, title: 'A 开端', summary: 'A1' },
    { seq: 2, title: 'A 发展', summary: 'A2' },
  ]);
  const aId1 = Number(aOutlines[0].id);
  const aId2 = Number(aOutlines[1].id);
  createChapter({ bookId: bookAId, outlineId: aId1, seq: 1, title: 'A 第一章' });

  const bookB = createBook({ title: '书 B' });
  const bookBId = Number(bookB.id);
  const bOutlines = replaceOutlines(bookBId, [{ seq: 1, title: 'B 开端', summary: 'B1' }]);
  const bOutlineId = Number(bOutlines[0].id);
  const bChapter = createChapter({
    bookId: bookBId,
    outlineId: bOutlineId,
    seq: 1,
    title: 'B 第一章',
  });

  // 对书 A 执行删除（只保留 aId2）。
  const options = {};
  replaceOutlines(bookAId, [{ id: aId2, seq: 1, title: 'A 发展', summary: 'A2' }], options);
  assert.equal(options.detachedChapters, 1, '书 A 应解除 1 章关联');

  const bAfter = getChapter(bChapter.id);
  assert.ok(bAfter, '书 B 的章节不应消失');
  assert.equal(Number(bAfter.outlineId), bOutlineId, '书 B 章节的 outlineId 不应被跨书清空');
  assert.equal(listOutlines(bookBId).length, 1, '书 B 的大纲不应被跨书删除');
});

test('删除没有章节的大纲：detachedChapters 为 0，syncedChapters 正常回传', (t) => {
  freshDb(t);
  const book = createBook({ title: '删除大纲 C' });
  const bookId = Number(book.id);

  const created = replaceOutlines(bookId, [
    { seq: 1, title: '开端', summary: '少年持灯' },
    { seq: 2, title: '无人章节', summary: '未被建章' },
  ]);
  const keepId = Number(created[0].id);
  const dropId = Number(created[1].id);
  const chapter = createChapter({ bookId, outlineId: keepId, seq: 1, title: '第一章 开端' });

  const options = { syncChapterTitles: true };
  const remaining = replaceOutlines(
    bookId,
    [{ id: keepId, seq: 1, title: '开端（改）', summary: '少年持灯' }],
    options,
  );

  assert.equal(remaining.length, 1, '应只剩 1 条大纲');
  assert.ok(!remaining.some((row) => Number(row.id) === dropId), '被删除的大纲不应残留');
  assert.equal(options.detachedChapters, 0, '被删大纲没有章节，detachedChapters 应为 0');
  assert.equal(options.syncedChapters, 1, `应回传同步了 1 章标题，实际 ${options.syncedChapters}`);

  const after = getChapter(chapter.id);
  assert.ok(after, '章节不应消失');
  assert.equal(after.title, '开端（改）', '保留大纲的标题联动应生效');
  assert.equal(Number(after.outlineId), keepId, '章节仍关联到保留的大纲');
});
