import assert from 'node:assert/strict';
import { test } from 'node:test';

import { normalizeIdList, selectChapterContext } from '../src/lib/chapter-context.js';

const chapters = [
  { id: 1, seq: 1, title: '第一章', content: 'a'.repeat(100), summary: '摘要一' },
  { id: 2, seq: 2, title: '第二章', content: '第二章独有正文', summary: '摘要二' },
  { id: 3, seq: 3, title: '第三章', content: '第三章将被排除的正文标记', summary: '' },
  { id: 4, seq: 4, title: '第四章', content: '当前', summary: '' },
];

const bible = [
  { id: 10, category: '人物', title: '甲', content: '甲的内容' },
  { id: 11, category: '人物', title: '乙', content: '乙的内容' },
  { id: 12, category: '地点', title: '丙', content: '丙的内容' },
];

test('normalizeIdList：去重并忽略非法', () => {
  assert.deepEqual(normalizeIdList([10, '11,12', 10, 'x']), [10, 11, 12]);
  assert.deepEqual(normalizeIdList('3, 4'), [3, 4]);
  assert.deepEqual(normalizeIdList(null), []);
});

test('selectChapterContext：excludeBibleIds 不注入被排除设定', () => {
  const ctx = selectChapterContext({
    book: { title: '书' },
    bible,
    outlines: [],
    chapters,
    currentChapter: chapters[3],
    existingContent: '',
    pinBibleIds: [],
    excludeBibleIds: [10],
    limits: { maxBibleItems: 10 },
  });
  assert.ok(!ctx.promptText.includes('甲的内容'));
  const row = ctx.stats.bibleItems.find((item) => item.id === 10);
  assert.equal(row?.excluded, true);
  assert.equal(row?.included, false);
});

test('selectChapterContext：pinBibleIds 置顶设定优先进入注入列表', () => {
  const ctx = selectChapterContext({
    book: { title: '书' },
    bible,
    outlines: [],
    chapters,
    currentChapter: chapters[3],
    existingContent: '',
    pinBibleIds: [12],
    excludeBibleIds: [],
    limits: { maxBibleItems: 1 },
  });
  assert.ok(ctx.promptText.includes('丙的内容'));
  assert.equal(ctx.stats.bibleIncluded, 1);
  const pinned = ctx.stats.bibleItems.find((item) => item.id === 12);
  assert.equal(pinned?.pinned, true);
  assert.equal(pinned?.included, true);
});

test('selectChapterContext：excludeChapterIds 去掉上一章结尾', () => {
  const ctx = selectChapterContext({
    book: { title: '书' },
    bible: [],
    outlines: [],
    chapters,
    currentChapter: chapters[3],
    existingContent: '',
    excludeChapterIds: [3],
  });
  assert.ok(!ctx.promptText.includes('第三章将被排除的正文标记'));
  const ch3 = ctx.stats.chapterItems.find((item) => item.id === 3);
  assert.equal(ch3?.excluded, true);
  assert.equal(ch3?.included, false);
});

test('selectChapterContext：pinChapterIds 可把窗口外更早章节拉回', () => {
  const ctx = selectChapterContext({
    book: { title: '书' },
    bible: [],
    outlines: [],
    chapters,
    currentChapter: chapters[3],
    existingContent: '',
    pinChapterIds: [1],
    limits: { maxEarlierChapters: 1 },
  });
  assert.ok(ctx.promptText.includes('摘要一'));
  const ch1 = ctx.stats.chapterItems.find((item) => item.id === 1);
  assert.equal(ch1?.pinned, true);
  assert.equal(ch1?.included, true);
});