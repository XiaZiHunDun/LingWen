import assert from 'node:assert/strict';
import test from 'node:test';

import { closeDb, initDb } from '../src/lib/db.js';
import {
  createBook,
  createChapter,
  getChapter,
  listChapters,
  renameVolume,
  setChaptersVolume,
} from '../src/lib/repo.js';

test('renameVolume 整书卷重命名 / 清空 / 边界入参', (t) => {
  closeDb();
  initDb(':memory:');
  t.after(() => closeDb());

  const book = createBook({ title: '卷重命名测试' });
  const bookId = Number(book.id);
  const c1 = Number(createChapter({ bookId, seq: 1, title: '第一章', volume: '第一卷' }).id);
  const c2 = Number(createChapter({ bookId, seq: 2, title: '第二章', volume: '第一卷' }).id);
  const c3 = Number(createChapter({ bookId, seq: 3, title: '第三章', volume: '第二卷' }).id);

  // 重命名：只改匹配的 2 章
  assert.equal(renameVolume(bookId, '第一卷', '第一卷 改'), 2);
  let rows = listChapters(bookId);
  const byId = new Map(rows.map((row) => [Number(row.id), row]));
  assert.equal(byId.get(c1).volume, '第一卷 改');
  assert.equal(byId.get(c2).volume, '第一卷 改');
  assert.equal(byId.get(c3).volume, '第二卷');

  // 清空卷：to 传 null
  assert.equal(renameVolume(bookId, '第一卷 改', null), 2);
  assert.equal(getChapter(c1).volume, null);
  assert.equal(getChapter(c2).volume, null);
  assert.equal(getChapter(c3).volume, '第二卷');

  // from 非字符串 / trim 后为空 → 0，不改任何行
  assert.equal(renameVolume(bookId, '   ', 'x'), 0);
  // from 不存在 → 0
  assert.equal(renameVolume(bookId, '不存在', 'x'), 0);
  rows = listChapters(bookId);
  assert.equal(rows.length, 3);
  assert.equal(getChapter(c3).volume, '第二卷');
});

test('setChaptersVolume 批量设置卷归属 / 跨书 id 跳过 / 边界入参', (t) => {
  closeDb();
  initDb(':memory:');
  t.after(() => closeDb());

  const book = createBook({ title: '卷批量测试' });
  const bookId = Number(book.id);
  const c1 = Number(createChapter({ bookId, seq: 1, title: '第一章' }).id);
  const c2 = Number(createChapter({ bookId, seq: 2, title: '第二章' }).id);
  const c3 = Number(createChapter({ bookId, seq: 3, title: '第三章' }).id);

  // 批量设置：两章都改到
  assert.equal(setChaptersVolume(bookId, [c1, c2], '第三卷'), 2);
  assert.equal(getChapter(c1).volume, '第三卷');
  assert.equal(getChapter(c2).volume, '第三卷');
  assert.equal(getChapter(c3).volume, null);

  // 空串卷名 → 归一为 null（清除卷）
  assert.equal(setChaptersVolume(bookId, [c1], '   '), 1);
  assert.equal(getChapter(c1).volume, null);

  // 空数组 / 非数组 → 0
  assert.equal(setChaptersVolume(bookId, [], 'x'), 0);
  assert.equal(setChaptersVolume(bookId, null, 'x'), 0);

  // 混入另一本书的章节 id：只更新本书内行，计数正确
  const other = createBook({ title: '另一本书' });
  const foreignId = Number(
    createChapter({ bookId: Number(other.id), seq: 1, title: '别书章节' }).id,
  );
  assert.equal(setChaptersVolume(bookId, [c2, foreignId], '第四卷'), 1);
  assert.equal(getChapter(c2).volume, '第四卷');
  // 别书章节未被改动（仍为 null），且不属于该书
  assert.equal(getChapter(foreignId).volume, null);
});
