import assert from 'node:assert/strict';
import test from 'node:test';

import { closeDb, getDb, initDb } from '../src/lib/db.js';
import {
  createBook,
  createChapter,
  getChapter,
  listChapters,
  renameVolume,
  setChaptersVolume,
} from '../src/lib/repo.js';
import { isSameVolumeName, toVolumeValue, volumeMatchKey } from '../src/lib/volume-match.js';

test('volumeMatchKey / toVolumeValue：只剥首尾空白，其余原样', () => {
  // 半角空白与常见空白符
  assert.equal(volumeMatchKey('  第一卷  '), '第一卷');
  assert.equal(volumeMatchKey('\t第一卷\n'), '第一卷');
  // 全角空格 U+3000、不间断空格 U+00A0、BOM、零宽空格、词连接符
  assert.equal(volumeMatchKey('\u3000第一卷\u3000'), '第一卷');
  assert.equal(volumeMatchKey('\u00a0第一卷\u00a0'), '第一卷');
  assert.equal(volumeMatchKey('\ufeff第一卷'), '第一卷');
  assert.equal(volumeMatchKey('\u200b第一卷\u2060'), '第一卷');
  assert.equal(volumeMatchKey('\u180e\u3000\u00a0 第一卷 \u3000\u200b'), '第一卷');
  // 中间空白、大小写、全半角一律保持原样
  assert.equal(volumeMatchKey(' Volume  A '), 'Volume  A');
  assert.equal(volumeMatchKey('第一卷　A'), '第一卷　A');
  // 纯空白 / 非字符串 → 空键
  assert.equal(volumeMatchKey(''), '');
  assert.equal(volumeMatchKey(' \u3000\u00a0\u200b '), '');
  assert.equal(volumeMatchKey(null), '');
  assert.equal(volumeMatchKey(undefined), '');
  assert.equal(volumeMatchKey(12), '');
  assert.equal(volumeMatchKey({}), '');

  // toVolumeValue：同口径，但空值统一成 null
  assert.equal(toVolumeValue('　第一卷　'), '第一卷');
  assert.equal(toVolumeValue(' \u3000 '), null);
  assert.equal(toVolumeValue(''), null);
  assert.equal(toVolumeValue(null), null);
  assert.equal(toVolumeValue(undefined), null);
  assert.equal(toVolumeValue(0), null);
});

test('isSameVolumeName：规范化后严格相等才算同一个卷', () => {
  assert.equal(isSameVolumeName('第一卷', ' 第一卷\u3000'), true);
  assert.equal(isSameVolumeName('第一卷', '\u00a0第一卷\u200b'), true);
  // 大小写不同 → 不是同一个卷
  assert.equal(isSameVolumeName('Volume A', 'volume a'), false);
  // 中间空白不同 → 不是同一个卷
  assert.equal(isSameVolumeName('第一卷 A', '第一卷  A'), false);
  assert.equal(isSameVolumeName('第一卷', '第二卷'), false);
  // 「无卷」永不匹配（避免清除卷时命中未分卷的章节）
  assert.equal(isSameVolumeName(null, null), false);
  assert.equal(isSameVolumeName('   ', '\u3000'), false);
  assert.equal(isSameVolumeName('', undefined), false);
  assert.equal(isSameVolumeName('第一卷', null), false);
});

test('renameVolume：历史脏卷名（首尾不可见空白）也能命中改名 / 合并 / 清除', (t) => {
  closeDb();
  initDb(':memory:');
  t.after(() => closeDb());

  const book = createBook({ title: '卷名规范化-改名' });
  const bookId = Number(book.id);
  const c1 = Number(createChapter({ bookId, seq: 1, title: '第一章' }).id);
  const c2 = Number(createChapter({ bookId, seq: 2, title: '第二章' }).id);
  const c3 = Number(createChapter({ bookId, seq: 3, title: '第三章' }).id);
  const c4 = Number(createChapter({ bookId, seq: 4, title: '第四章' }).id);

  // 直接写库，模拟历史数据里的脏卷名（不经过任何归一）
  const dirty = getDb().prepare('UPDATE chapters SET volume = ? WHERE id = ?');
  dirty.run('第一卷\u3000', c1); // 尾部全角空格
  dirty.run('\u00a0第一卷', c2); // 头部不间断空格
  dirty.run('第一卷\u200b', c3); // 尾部零宽空格
  dirty.run('第二卷', c4);

  // 改名：三个脏卷名都规范化成「第一卷」→ 全部命中
  assert.equal(renameVolume(bookId, '\u3000第一卷 ', '第一卷 风起'), 3);
  assert.equal(getChapter(c1).volume, '第一卷 风起');
  assert.equal(getChapter(c2).volume, '第一卷 风起');
  assert.equal(getChapter(c3).volume, '第一卷 风起');
  assert.equal(getChapter(c4).volume, '第二卷');

  // 合并：把脏卷名合并进已存在的另一卷
  dirty.run('第二卷\u3000', c4);
  assert.equal(renameVolume(bookId, '第二卷', '第一卷 风起'), 1);
  assert.equal(getChapter(c4).volume, '第一卷 风起');

  // 清除：from 传带空白，to 传 null
  assert.equal(renameVolume(bookId, ' 第一卷 风起\u3000', null), 4);
  for (const id of [c1, c2, c3, c4]) assert.equal(getChapter(id).volume, null);

  // 规范化后为空的 from 不动数据
  assert.equal(renameVolume(bookId, '\u3000\u200b ', 'x'), 0);
  assert.equal(listChapters(bookId).length, 4);
});

test('renameVolume：只影响本书，且不改动未命中的卷', (t) => {
  closeDb();
  initDb(':memory:');
  t.after(() => closeDb());

  const book = createBook({ title: '卷名规范化-跨书' });
  const bookId = Number(book.id);
  const c1 = Number(createChapter({ bookId, seq: 1, title: '第一章' }).id);
  const c2 = Number(createChapter({ bookId, seq: 2, title: '第二章' }).id);

  const other = createBook({ title: '别的书' });
  const otherId = Number(other.id);
  const f1 = Number(createChapter({ bookId: otherId, seq: 1, title: '别书章节' }).id);

  const dirty = getDb().prepare('UPDATE chapters SET volume = ? WHERE id = ?');
  dirty.run('第三卷\u3000', c1);
  dirty.run('第三卷', f1);
  dirty.run('第三卷 外传', c2); // 只是前缀相同，不是同一个卷

  assert.equal(renameVolume(bookId, '第三卷', '第三卷 新'), 1);
  assert.equal(getChapter(c1).volume, '第三卷 新');
  assert.equal(getChapter(c2).volume, '第三卷 外传');
  // 别书同名卷不受影响
  assert.equal(getChapter(f1).volume, '第三卷');
});

test('setChaptersVolume：目标卷名走同一套规范化（含全角空格 / 零宽空格）', (t) => {
  closeDb();
  initDb(':memory:');
  t.after(() => closeDb());

  const book = createBook({ title: '卷名规范化-批量设卷' });
  const bookId = Number(book.id);
  const c1 = Number(createChapter({ bookId, seq: 1, title: '第一章' }).id);
  const c2 = Number(createChapter({ bookId, seq: 2, title: '第二章' }).id);

  assert.equal(setChaptersVolume(bookId, [c1, c2], '\u3000第四卷\u00a0'), 2);
  assert.equal(getChapter(c1).volume, '第四卷');
  assert.equal(getChapter(c2).volume, '第四卷');

  // 只有不可见空白的卷名 → 清除卷（null）
  assert.equal(setChaptersVolume(bookId, [c1], '\u3000\u200b '), 1);
  assert.equal(getChapter(c1).volume, null);
  // 中间空白 / 大小写保持原样
  assert.equal(setChaptersVolume(bookId, [c2], ' Volume  A '), 1);
  assert.equal(getChapter(c2).volume, 'Volume  A');
});
