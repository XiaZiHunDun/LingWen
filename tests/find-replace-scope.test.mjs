import assert from 'node:assert/strict';
import { test } from 'node:test';

import { initDb, closeDb } from '../src/lib/db.js';
import {
  addBible,
  createBook,
  createChapter,
  getBible,
  getChapter,
  listBible,
  listChapterRevisions,
  listChapters,
  listOutlines,
  replaceOutlines,
} from '../src/lib/repo.js';
import { previewBookReplace, replaceBookText } from '../src/lib/find-replace.js';
import { parseAliases } from '../src/lib/bible-aliases.js';

/**
 * 建一个 :memory: 临时库 + 一本临时书，测试结束自动关连接。
 * 绝不触碰 data/ 下的真实书籍数据。
 * @param {import('node:test').TestContext} t
 * @returns {number} 临时书 id
 */
function setup(t) {
  initDb(':memory:');
  t.after(() => closeDb());
  const book = createBook({ title: '临时测试书（find-replace-scope）' });
  return Number(book.id);
}

test('范围预览：章节标题 / 大纲 / 设定集都命中，计数与 grandTotal 正确且不写库', (t) => {
  const bookId = setup(t);
  createChapter({ bookId, seq: 1, title: '第1章 剑光初现', content: '剑光如虹，剑光再起。' });
  createChapter({ bookId, seq: 2, title: '第2章 无关', content: '没有那个词。' });
  replaceOutlines(bookId, [
    { seq: 1, title: '剑光线', summary: '剑光贯穿全书的伏笔' },
    { seq: 2, title: '支线', summary: '与主题无关' },
  ]);
  addBible({ bookId, title: '剑光教', content: '崇拜剑光的宗派', aliases: ['剑光门', '无关别名'] });
  addBible({ bookId, title: '无关设定', content: '没有词', aliases: [] });

  const before = JSON.stringify({
    chapters: listChapters(bookId),
    outlines: listOutlines(bookId),
    bible: listBible(bookId),
  });

  const preview = previewBookReplace(bookId, '剑光');
  assert.equal(preview.totalMatches, 2, '正文 2 处');
  assert.equal(preview.chapterCount, 1);
  assert.equal(preview.chapterTitleMatches, 1, '章节标题 1 处');
  assert.deepEqual(
    preview.chapterTitles.map((item) => [item.seq, item.matches]),
    [[1, 1]],
  );
  assert.equal(preview.outlineMatches, 2, '大纲：标题 1 + 摘要 1');
  assert.equal(preview.outlines.length, 1);
  assert.equal(preview.outlines[0].titleMatches, 1);
  assert.equal(preview.outlines[0].summaryMatches, 1);
  assert.equal(preview.outlines[0].matches, 2);
  assert.equal(preview.bibleMatches, 3, '设定：标题 1 + 内容 1 + 别名 1');
  assert.equal(preview.bible[0].titleMatches, 1);
  assert.equal(preview.bible[0].contentMatches, 1);
  assert.equal(preview.bible[0].aliasMatches, 1);
  assert.equal(preview.bible[0].matches, 3);
  assert.equal(preview.grandTotal, 2 + 1 + 2 + 3, 'grandTotal = 四类之和');
  assert.equal(preview.grandTotal, 8);

  const after = JSON.stringify({
    chapters: listChapters(bookId),
    outlines: listOutlines(bookId),
    bible: listBible(bookId),
  });
  assert.equal(after, before, '预览不写库');
});

test('范围替换：四类同时更新，只有正文写历史快照，计数正确', (t) => {
  const bookId = setup(t);
  const chapter = createChapter({
    bookId,
    seq: 1,
    title: '第1章 剑光初现',
    content: '剑光如虹，剑光再起。',
  });
  replaceOutlines(bookId, [{ seq: 1, title: '剑光线', summary: '剑光贯穿全书' }]);
  addBible({ bookId, title: '剑光教', content: '崇拜剑光的宗派', aliases: ['剑光门'] });

  const result = replaceBookText(bookId, { query: '剑光', replacement: '刀芒' });

  assert.equal(result.totalMatches, 2, '正文 2 处');
  assert.equal(result.chapterCount, 1);
  assert.equal(result.chapterTitleMatches, 1);
  assert.equal(result.outlineMatches, 2);
  assert.equal(result.bibleMatches, 3);
  assert.equal(
    result.message,
    '共替换 2 处，涉及 1 章；另替换章节标题 1 处、大纲 2 处、设定 3 处',
    '正文文案保持旧格式 + 追加新区块',
  );

  const storedChapter = getChapter(chapter.id);
  assert.equal(String(storedChapter.content), '刀芒如虹，刀芒再起。');
  assert.equal(String(storedChapter.title), '第1章 刀芒初现', '章节标题被替换');
  assert.equal(listChapterRevisions(chapter.id).length, 1, '正文命中章节写一条快照');

  const outlines = listOutlines(bookId);
  assert.equal(String(outlines[0].title), '刀芒线');
  assert.equal(String(outlines[0].summary), '刀芒贯穿全书');

  const bibleRows = listBible(bookId);
  assert.equal(String(bibleRows[0].title), '刀芒教');
  assert.equal(String(bibleRows[0].content), '崇拜刀芒的宗派');
  assert.deepEqual(parseAliases(bibleRows[0].aliases), ['刀芒门']);
});

test('范围替换：别名逐个替换、去重、与新标题相同则剔除，且落库是合法 JSON 数组', (t) => {
  const bookId = setup(t);
  addBible({
    bookId,
    title: '小李',
    content: '正文不含替换词',
    aliases: ['小李', '老李', '小李子', '小李'],
  });

  const result = replaceBookText(bookId, { query: '小李', replacement: '老李' });
  assert.equal(result.bibleMatches, 3, '标题 1 + 别名 2（重复别名只算一次）');
  assert.equal(result.totalMatches, 0);
  assert.equal(result.chapterCount, 0);
  assert.equal(
    result.message,
    '共替换 0 处，涉及 0 章；另替换设定 3 处',
    '正文 0 时旧文案 + 追加设定',
  );

  const row = getBible(Number(listBible(bookId)[0].id));
  assert.equal(String(row.title), '老李');
  const rawColumn = String(row.aliases);
  const parsed = JSON.parse(rawColumn);
  assert.ok(Array.isArray(parsed), 'aliases 列必须是 JSON 数组字符串');
  // 替换后：老李 / 老李 / 老李子 → 去重 → [老李, 老李子] → 剔除与新标题相同的「老李」
  assert.deepEqual(parsed, ['老李子']);
});

test('回归：只有正文命中时 totalMatches / chapterCount / message 与旧行为一致', (t) => {
  const bookId = setup(t);
  createChapter({ bookId, seq: 1, title: '第一章', content: '剑光如虹。剑光再起。' });
  createChapter({ bookId, seq: 2, title: '第二章', content: '剑光一闪。' });

  const result = replaceBookText(bookId, { query: '剑光', replacement: '刀芒' });
  assert.equal(result.totalMatches, 3);
  assert.equal(result.chapterCount, 2);
  assert.equal(result.chapterTitleMatches, 0);
  assert.equal(result.outlineMatches, 0);
  assert.equal(result.bibleMatches, 0);
  assert.equal(result.message, '共替换 3 处，涉及 2 章', '只有正文命中时文案原样');

  const preview = previewBookReplace(bookId, '刀芒');
  assert.equal(preview.totalMatches, 3);
  assert.equal(preview.chapterTitleMatches, 0);
  assert.equal(preview.grandTotal, 3);
});

test('回归：全 0 命中时新区块计数为 0，message 保持原样', (t) => {
  const bookId = setup(t);
  createChapter({ bookId, seq: 1, title: '第一章', content: '没有那个词。' });

  const result = replaceBookText(bookId, { query: '找不到', replacement: 'x' });
  assert.equal(result.totalMatches, 0);
  assert.equal(result.chapterCount, 0);
  assert.equal(result.chapterTitleMatches, 0);
  assert.equal(result.outlineMatches, 0);
  assert.equal(result.bibleMatches, 0);
  assert.equal(result.message, '共替换 0 处，涉及 0 章');
});

test('只有非正文命中：totalMatches / chapterCount 为 0，但 grandTotal > 0 且替换成功', (t) => {
  const bookId = setup(t);
  createChapter({ bookId, seq: 1, title: '第一章', content: '正文没有那个词。' });
  replaceOutlines(bookId, [{ seq: 1, title: '剑光线', summary: '无关' }]);
  addBible({ bookId, title: '剑光教', content: '无关内容', aliases: [] });

  const preview = previewBookReplace(bookId, '剑光');
  assert.equal(preview.totalMatches, 0);
  assert.equal(preview.chapterCount, 0);
  assert.ok(preview.grandTotal > 0, 'grandTotal 应大于 0');
  assert.equal(preview.grandTotal, 2);

  const result = replaceBookText(bookId, { query: '剑光', replacement: '刀芒' });
  assert.equal(result.totalMatches, 0);
  assert.equal(result.chapterCount, 0);
  assert.equal(result.chapterTitleMatches, 0);
  assert.deepEqual(result.chapters, []);
  assert.equal(String(listOutlines(bookId)[0].title), '刀芒线');
  assert.equal(String(listBible(bookId)[0].title), '刀芒教');

  const after = previewBookReplace(bookId, '剑光');
  assert.equal(after.grandTotal, 0, '替换后全书不再命中');
});
