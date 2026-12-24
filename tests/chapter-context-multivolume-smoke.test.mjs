/**
 * 多卷全书上下文工程烟测：预算 + 裁块 + FTS + 全书/本卷浓缩缓存，单测一次串验证。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { selectChapterContext } from '../src/lib/chapter-context.js';
import { volumeMatchKey } from '../src/lib/volume-match.js';

/**
 * @returns {{
 *   book: object,
 *   bible: object[],
 *   outlines: object[],
 *   chapters: object[],
 *   current: object,
 * }}
 */
function buildMultiVolumeBook() {
  const chapters = [
    {
      id: 1,
      seq: 1,
      title: '入局',
      volume: '第一卷',
      summary: '主角离开家乡踏入江湖。',
      content: '家乡'.repeat(120),
    },
    {
      id: 2,
      seq: 2,
      title: '试炼',
      volume: '第一卷',
      summary: '通过宗门试炼结识同门。',
      content: '试炼'.repeat(120),
    },
    {
      id: 3,
      seq: 3,
      title: '南行',
      volume: '第二卷',
      summary: '踏上南行之路，雨夜遇见沈九斤。',
      content: '南行'.repeat(120),
    },
  ];
  const current = {
    id: 4,
    seq: 4,
    title: '雨夜对峙',
    volume: '第二卷',
    summary: '',
    content: '对峙'.repeat(40),
    outlineId: 10,
  };
  const vol2Key = volumeMatchKey('第二卷');
  const book = {
    title: '夜行记',
    genre: '玄幻',
    summary: '少年夜行的成长史诗。',
    rollupSummary: '全书浓缩：从家乡试炼到南行江湖，主线紧扣羁绊与抉择。',
    rollupMeta: JSON.stringify({
      throughChapterId: 3,
      updatedAt: '2026-12-24T12:00:00.000Z',
      volumes: {
        [vol2Key]: {
          summary: '第二卷浓缩：南行线开启，沈九斤在雨夜现身，对立关系埋下。',
          throughChapterId: 3,
          updatedAt: '2026-12-24T12:00:00.000Z',
          volumeLabel: '第二卷',
        },
      },
    }),
  };
  const bible = [
    {
      id: 1,
      category: '人物',
      title: '沈九斤',
      content: '南行路上的神秘剑客，与主角曾多次擦肩而过。',
      tags: ['反派候选'],
    },
    {
      id: 2,
      category: '地点',
      title: '青石镇',
      content: '第一卷起点，雨季后道路泥泞。',
    },
  ];
  const outlines = [
    { id: 10, seq: 4, title: '雨夜对峙', summary: '沈九斤在雨夜登楼，与主角正面对话。' },
  ];
  return { book, bible, outlines, chapters, current };
}

test('多卷上下文：预算内注入全书/本卷浓缩、FTS 与滚动摘要', () => {
  const { book, bible, outlines, chapters, current } = buildMultiVolumeBook();
  const ctx = selectChapterContext({
    book,
    bible,
    outlines,
    chapters,
    currentChapter: current,
    instruction: '写雨夜对白，语气紧逼。',
    ftsRecall: [
      {
        entityType: 'chapter',
        entityId: 3,
        title: '南行',
        body: '雨夜遇见沈九斤的对峙伏笔。',
      },
      {
        entityType: 'bible',
        entityId: 1,
        title: '沈九斤',
        body: '神秘剑客设定片段。',
      },
    ],
    ftsQuery: '"沈九斤"*',
    limitChars: 28_000,
  });

  assert.ok(ctx.blocks.some((block) => block.key === 'rollup'));
  assert.ok(ctx.blocks.some((block) => block.key === 'fts'));
  assert.match(ctx.promptText, /全书浓缩/);
  assert.match(ctx.promptText, /第二卷浓缩/);
  assert.match(ctx.promptText, /沈九斤/);
  assert.equal(ctx.stats.rollup.usedCache, true);
  assert.equal(ctx.stats.rollup.usedVolumeCache, true);
  assert.equal(ctx.stats.rollup.volumeChapterCount, 1);
  assert.equal(ctx.stats.rollup.chapterCount, 3);
  assert.ok(ctx.stats.ftsRecall.hitCount >= 2);
  assert.equal(ctx.budget.overLimit, false);
  assert.ok(ctx.totalChars <= ctx.budget.limitChars);
});

test('多卷上下文：超低预算触发自动裁块后仍保留本卷浓缩缓存', () => {
  const { book, bible, outlines, chapters, current } = buildMultiVolumeBook();
  const heavyBible = bible.concat(
    Array.from({ length: 24 }, (_, index) => ({
      id: 10 + index,
      category: '道具',
      title: `法宝${index}`,
      content: '设定冗长描述'.repeat(30),
    })),
  );
  const ctx = selectChapterContext({
    book,
    bible: heavyBible,
    outlines,
    chapters,
    currentChapter: current,
    existingContent: '已有正文'.repeat(300),
    instruction: '补充环境描写',
    ftsRecall: [
      {
        entityType: 'bible',
        entityId: 1,
        title: '沈九斤',
        body: '片段'.repeat(50),
      },
    ],
    ftsQuery: '"沈九斤"*',
    limitChars: 3_500,
  });

  assert.ok(ctx.stats.budgetTrim.trimmed, '应触发自动裁块');
  assert.ok(ctx.stats.budgetTrim.steps.length > 0);
  assert.equal(ctx.budget.overLimit, false);
  assert.ok(ctx.totalChars <= 3_500);
  assert.match(ctx.promptText, /第二卷浓缩/);
  assert.equal(ctx.stats.rollup.usedVolumeCache, true);
});

test('多卷上下文：排除 rollup 块时不注入滚动摘要', () => {
  const { book, bible, outlines, chapters, current } = buildMultiVolumeBook();
  const ctx = selectChapterContext({
    book,
    bible,
    outlines,
    chapters,
    currentChapter: current,
    excludeKeys: ['rollup'],
  });

  assert.equal(ctx.blocks.some((block) => block.key === 'rollup'), false);
  assert.ok(!ctx.promptText.includes('滚动摘要'));
  assert.ok(!ctx.promptText.includes('全书浓缩'));
  assert.ok(ctx.stats.rollup.chapterCount > 0, 'stats 仍统计纳入章数，与块排除独立');
});