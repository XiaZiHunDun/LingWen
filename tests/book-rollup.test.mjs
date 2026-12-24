import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildRollupPromptBlock,
  buildRollingRollupTexts,
  isRollupCacheFresh,
  isVolumeRollupCacheFresh,
  parseRollupMeta,
  pickCachedVolumeRollup,
  evaluateRollupCacheStatus,
  resolveRollupThroughChapterId,
  resolveVolumeRollupThroughChapterId,
  stitchChapterRollupLines,
} from '../src/lib/book-rollup.js';
import { volumeMatchKey } from '../src/lib/volume-match.js';
import { buildBookRollupPrompt } from '../src/lib/book-rollup-prompt.js';
import { selectChapterContext } from '../src/lib/chapter-context.js';

test('stitchChapterRollupLines 近章优先并标注省略', () => {
  const chapters = [
    { id: 1, seq: 1, title: '甲', summary: '甲摘要' },
    { id: 2, seq: 2, title: '乙', summary: '乙摘要' },
    { id: 3, seq: 3, title: '丙', summary: '丙摘要很长'.repeat(30) },
  ];
  const text = stitchChapterRollupLines(chapters, 120);
  assert.match(text, /第 3 章 丙/);
  assert.ok(!text.includes('第 1 章') || text.includes('更早'), '超长时应省略早期章节');
});

test('buildRollingRollupTexts 区分全书与当前卷', () => {
  const chapters = [
    { id: 1, seq: 1, title: '一', summary: '卷一卷', volume: '第一卷' },
    { id: 2, seq: 2, title: '二', summary: '卷一二', volume: '第一卷' },
    { id: 3, seq: 3, title: '三', summary: '卷二', volume: '第二卷' },
  ];
  const current = { id: 4, seq: 4, title: '写', volume: '第二卷' };
  const rollup = buildRollingRollupTexts(chapters, current);
  assert.equal(rollup.chapterCount, 3);
  assert.equal(rollup.volumeChapterCount, 1);
  assert.match(rollup.volumeBody, /第 3 章/);
  assert.ok(rollup.bookBody.includes('第 2 章'));
});

test('selectChapterContext 注入 rollup 块且可排除', () => {
  const chapters = [
    { id: 1, seq: 1, title: '开端', summary: '主角出发。' },
    { id: 2, seq: 2, title: '当前', summary: '' },
  ];
  const ctx = selectChapterContext({
    book: { title: '书', rollupSummary: '缓存浓缩脉络。', rollupMeta: JSON.stringify({ throughChapterId: 1 }) },
    chapters,
    currentChapter: chapters[1],
  });
  assert.ok(ctx.blocks.some((block) => block.key === 'rollup'));
  assert.match(ctx.promptText, /滚动摘要/);
  assert.match(ctx.promptText, /缓存浓缩/);
  assert.equal(ctx.stats.rollup.usedCache, true);

  const excluded = selectChapterContext({
    book: { title: '书' },
    chapters,
    currentChapter: chapters[1],
    excludeKeys: ['rollup'],
  });
  assert.equal(excluded.blocks.some((block) => block.key === 'rollup'), false);
});

test('buildBookRollupPrompt 与缓存新鲜度', () => {
  const prompt = buildBookRollupPrompt({ bookTitle: '夜行记', lines: ['第 1 章：……'] });
  assert.ok(prompt.user.includes('夜行记'));
  assert.ok(isRollupCacheFresh({ throughChapterId: 5 }, { id: 3 }));
  assert.equal(isRollupCacheFresh({ throughChapterId: 2 }, { id: 5 }), false);
});

test('buildRollupPromptBlock 无内容时返回 null', () => {
  assert.equal(buildRollupPromptBlock({}), null);
});

test('resolveRollupThroughChapterId 返回上一章 id', () => {
  const chapters = [
    { id: 1, seq: 1, title: '一' },
    { id: 2, seq: 2, title: '二' },
  ];
  assert.equal(resolveRollupThroughChapterId(chapters, 2), 1);
  assert.equal(resolveRollupThroughChapterId(chapters, 1), null);
});

test('卷级浓缩缓存解析、新鲜度与 prompt 块', () => {
  const chapters = [
    { id: 1, seq: 1, title: '一', volume: '第一卷', summary: 'a' },
    { id: 2, seq: 2, title: '二', volume: '第一卷', summary: 'b' },
    { id: 3, seq: 3, title: '三', volume: '第二卷', summary: 'c' },
  ];
  const current = { id: 4, seq: 4, title: '写', volume: '第二卷' };
  assert.equal(resolveVolumeRollupThroughChapterId(chapters, current), 3);
  assert.equal(
    resolveVolumeRollupThroughChapterId(chapters, { id: 2, seq: 2, title: '二', volume: '第一卷' }),
    1,
  );

  const volKey = volumeMatchKey('第二卷');
  const meta = parseRollupMeta(
    JSON.stringify({
      volumes: { [volKey]: { summary: '卷二脉络缓存', throughChapterId: 3 } },
    }),
  );
  const entry = meta.volumes[volKey];
  assert.ok(isVolumeRollupCacheFresh(entry, chapters, current));
  assert.equal(pickCachedVolumeRollup(meta, chapters, current), '卷二脉络缓存');

  const block = buildRollupPromptBlock({
    cachedVolumeRollup: '卷二脉络缓存',
    volumeLabel: '第二卷',
    volumeBody: '不应再出现滚动提要',
    omitVolumeDerived: true,
  });
  assert.match(block.content, /卷二脉络缓存/);
  assert.ok(!block.content.includes('不应再出现'));
});

test('evaluateRollupCacheStatus 标记过期全书与本卷缓存', () => {
  const chapters = [
    { id: 1, seq: 1, title: '一', volume: '第一卷' },
    { id: 2, seq: 2, title: '二', volume: '第一卷' },
    { id: 3, seq: 3, title: '三', volume: '第二卷' },
  ];
  const current = { id: 4, seq: 4, title: '写', volume: '第二卷' };
  const volKey = volumeMatchKey('第二卷');
  const status = evaluateRollupCacheStatus(
    {
      rollupSummary: '旧全书浓缩',
      rollupMeta: JSON.stringify({ throughChapterId: 1, volumes: { [volKey]: { summary: '旧卷浓缩', throughChapterId: 2 } } }),
    },
    chapters,
    current,
  );
  assert.equal(status.bookCacheStale, true);
  assert.equal(status.volumeCacheStale, true);
  assert.equal(status.bookCacheFresh, false);
});

test('selectChapterContext 注入本卷浓缩缓存', () => {
  const chapters = [
    { id: 1, seq: 1, title: '一', volume: '第一卷', summary: '卷一' },
    { id: 2, seq: 2, title: '二', volume: '第一卷', summary: '卷一二' },
  ];
  const current = { id: 3, seq: 3, title: '续', volume: '第一卷' };
  const volKey = volumeMatchKey('第一卷');
  const ctx = selectChapterContext({
    book: {
      title: '书',
      rollupMeta: JSON.stringify({
        volumes: { [volKey]: { summary: '第一卷浓缩。', throughChapterId: 2 } },
      }),
    },
    chapters,
    currentChapter: current,
  });
  assert.match(ctx.promptText, /第一卷浓缩/);
  assert.equal(ctx.stats.rollup.usedVolumeCache, true);
});