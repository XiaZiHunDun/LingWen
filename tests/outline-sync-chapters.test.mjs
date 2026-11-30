import assert from 'node:assert/strict';
import { test } from 'node:test';

import { closeDb, getDb, initDb } from '../src/lib/db.js';
import {
  createBook,
  createChapter,
  getChapter,
  replaceOutlines,
} from '../src/lib/repo.js';

/**
 * replaceOutlines 的「大纲改名 → 同步已建章节标题」用例。
 * 沿用 outline-replace.test.mjs 的风格：每个用例一个全新内存库。
 *
 * @param {import('node:test').TestContext} t
 */
function freshDb(t) {
  closeDb();
  const db = initDb(':memory:');
  t.after(() => closeDb());
  return db;
}

test('勾选同步且标题变化：关联章节标题被更新，章节 id 与 outlineId 不变', (t) => {
  freshDb(t);
  const bookId = Number(createBook({ title: '同步标题' }).id);

  const created = replaceOutlines(bookId, [
    { seq: 1, title: '开端', summary: 'A' },
    { seq: 2, title: '发展', summary: 'B' },
  ]);
  const firstId = Number(created[0].id);
  const secondId = Number(created[1].id);

  const chapter = createChapter({ bookId, outlineId: firstId, seq: 1, title: '开端' });
  const chapterId = Number(chapter.id);

  const options = { syncChapterTitles: true };
  const after = replaceOutlines(
    bookId,
    [
      { id: firstId, seq: 1, title: '开端（改）', summary: 'A' },
      { id: secondId, seq: 2, title: '发展', summary: 'B' },
    ],
    options,
  );

  assert.equal(options.syncedChapters, 1, `受影响章节数应为 1，实际 ${options.syncedChapters}`);
  assert.deepEqual(
    after.map((row) => Number(row.id)),
    [firstId, secondId],
    '大纲 id 必须保持不变',
  );
  assert.equal(after[0].title, '开端（改）');

  const reloaded = getChapter(chapterId);
  assert.ok(reloaded, '章节不应消失');
  assert.equal(reloaded.title, '开端（改）', `章节标题应同步，实际 ${reloaded.title}`);
  assert.equal(Number(reloaded.id), chapterId, '章节 id 不变');
  assert.equal(Number(reloaded.outlineId), firstId, '章节 outlineId 不变');
});

test('标题没变化：章节标题不动，syncedChapters 为 0', (t) => {
  freshDb(t);
  const bookId = Number(createBook({ title: '标题未变' }).id);
  const [row] = replaceOutlines(bookId, [{ seq: 1, title: '原题', summary: 's' }]);
  const outlineId = Number(row.id);
  const chapter = createChapter({ bookId, outlineId, seq: 1, title: '原题' });

  const options = { syncChapterTitles: true };
  replaceOutlines(
    bookId,
    [{ id: outlineId, seq: 1, title: '原题', summary: '改了摘要' }],
    options,
  );

  assert.equal(options.syncedChapters, 0, '标题没变不应触发同步');
  assert.equal(getChapter(chapter.id).title, '原题', '章节标题应保持原样');
  assert.equal(getChapter(chapter.id).summary, null, '章节摘要不应被联动修改');
});

test('syncChapterTitles 缺省 / false：章节标题完全不动（回归）', (t) => {
  freshDb(t);
  const bookId = Number(createBook({ title: '缺省不同步' }).id);
  const [row] = replaceOutlines(bookId, [{ seq: 1, title: '旧', summary: 's' }]);
  const outlineId = Number(row.id);
  const chapter = createChapter({ bookId, outlineId, seq: 1, title: '旧' });

  const withoutOptions = replaceOutlines(bookId, [{ id: outlineId, seq: 1, title: '新1' }]);
  assert.equal(withoutOptions[0].title, '新1', '大纲本身照常更新');
  assert.equal(getChapter(chapter.id).title, '旧', '缺省 options 时章节标题不得变化');

  const options = { syncChapterTitles: false };
  replaceOutlines(bookId, [{ id: outlineId, seq: 1, title: '新2' }], options);
  assert.equal(options.syncedChapters, 0);
  assert.equal(getChapter(chapter.id).title, '旧', 'syncChapterTitles=false 时章节标题不得变化');

  // 非布尔真值（如字符串 'true'）也按 false 处理。
  const weird = { syncChapterTitles: 'true' };
  replaceOutlines(bookId, [{ id: outlineId, seq: 1, title: '新3' }], weird);
  assert.equal(getChapter(chapter.id).title, '旧', '字符串 "true" 不得触发同步');
});

test('章节属于别的书 / outlineId 为 null 或不匹配：不被误改', (t) => {
  freshDb(t);
  const bookA = Number(createBook({ title: '书 A' }).id);
  const bookB = Number(createBook({ title: '书 B' }).id);

  const [aRow] = replaceOutlines(bookA, [{ seq: 1, title: 'A-1', summary: '' }]);
  const [bRow] = replaceOutlines(bookB, [{ seq: 1, title: 'B-1', summary: '' }]);
  const aId = Number(aRow.id);
  const bId = Number(bRow.id);

  const chapterOfA = createChapter({ bookId: bookA, outlineId: aId, seq: 1, title: 'A-1' });
  // 书 B 的章节恰好指向书 B 自己的大纲；另建一条 outlineId 为 null 的章节。
  const chapterOfB = createChapter({ bookId: bookB, outlineId: bId, seq: 1, title: 'B-1' });
  const looseChapter = createChapter({ bookId: bookA, outlineId: null, seq: 9, title: '游离章' });
  // 书 A 里指向不存在 outline 的章节（不匹配）。
  const strayChapter = createChapter({ bookId: bookA, outlineId: 999999, seq: 10, title: '悬空章' });

  const options = { syncChapterTitles: true };
  replaceOutlines(bookA, [{ id: aId, seq: 1, title: 'A-1（改）', summary: '' }], options);

  assert.equal(options.syncedChapters, 1, '只应命中书 A 中指向该大纲的那一章');
  assert.equal(getChapter(chapterOfA.id).title, 'A-1（改）');
  assert.equal(getChapter(chapterOfB.id).title, 'B-1', '别的书的章节不得被改');
  assert.equal(getChapter(looseChapter.id).title, '游离章', 'outlineId 为 null 的章节不得被改');
  assert.equal(getChapter(strayChapter.id).title, '悬空章', 'outlineId 不匹配的章节不得被改');
});

test('删除大纲条目：不参与同步，相关章节标题保持原样', (t) => {
  freshDb(t);
  const bookId = Number(createBook({ title: '删除条目不联动' }).id);

  const created = replaceOutlines(bookId, [
    { seq: 1, title: '保留', summary: '' },
    { seq: 2, title: '将被删', summary: '' },
  ]);
  const keepId = Number(created[0].id);
  const dropId = Number(created[1].id);
  const keptChapter = createChapter({ bookId, outlineId: keepId, seq: 1, title: '保留' });
  const droppedChapter = createChapter({ bookId, outlineId: dropId, seq: 2, title: '将被删' });

  const options = { syncChapterTitles: true };
  const after = replaceOutlines(
    bookId,
    [{ id: keepId, seq: 1, title: '保留（改）', summary: '' }],
    options,
  );

  assert.equal(after.length, 1, '被删条目应从 outlines 消失');
  assert.equal(options.syncedChapters, 1, '只有标题变化的保留项命中同步');
  assert.equal(getChapter(keptChapter.id).title, '保留（改）');
  assert.equal(
    getChapter(droppedChapter.id).title,
    '将被删',
    '被删除的大纲条目不得参与标题同步（章节标题保持原样）',
  );
  assert.equal(
    getDb().prepare('SELECT COUNT(*) AS c FROM outlines WHERE book_id = ?').get(bookId).c,
    1,
  );
});
