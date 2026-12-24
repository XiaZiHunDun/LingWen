import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildContextFtsQuery,
  buildFtsRecallBlock,
  boostBibleRankFromFts,
  mergeFtsChapterPins,
  normalizeFtsRecallHits,
} from '../src/lib/chapter-context-fts.js';
import { selectChapterContext } from '../src/lib/chapter-context.js';

test('buildContextFtsQuery：空输入与多行 OR 短语', () => {
  assert.equal(buildContextFtsQuery(''), null);
  assert.equal(buildContextFtsQuery('  \n  '), null);
  const q = buildContextFtsQuery('第 2 章 夜行\n沈九斤在雨夜登场，与主角对峙。');
  assert.ok(q !== null);
  assert.match(q, /沈九斤/);
  assert.match(q, / OR /);
});

test('normalizeFtsRecallHits 去重并限制条数', () => {
  const hits = normalizeFtsRecallHits([
    { entityType: 'bible', entityId: 1, title: '甲', body: 'x' },
    { entityType: 'bible', entityId: 1, title: '甲', body: 'y' },
    { entityType: 'chapter', entityId: 3, title: '第三章', body: 'z' },
    { entityType: 'bogus', entityId: 9, title: '', body: '' },
  ]);
  assert.equal(hits.length, 2);
  assert.equal(hits[0].entityId, 1);
  assert.equal(hits[1].entityType, 'chapter');
});

test('mergeFtsChapterPins 只拉回当前章之前的章节', () => {
  const allowed = new Set([1, 2]);
  const merged = mergeFtsChapterPins(
    [],
    [{ entityType: 'chapter', entityId: 1, title: '', body: '' }],
    allowed,
    5,
    new Set(),
  );
  assert.deepEqual(merged, [1]);
  const skip = mergeFtsChapterPins(
    [],
    [{ entityType: 'chapter', entityId: 99, title: '', body: '' }],
    allowed,
    5,
    new Set(),
  );
  assert.deepEqual(skip, []);
});

test('selectChapterContext：ftsRecall 产出块并前移设定、拉回章节', () => {
  const book = { id: 1, title: '书' };
  const outline = { id: 7, order: 2, title: '转折', summary: '沈九斤雨夜登场。' };
  const chapters = [
    {
      id: 1,
      seq: 1,
      title: '伏笔章',
      content: '很久以前沈九斤留下的伏笔。',
      summary: '伏笔摘要',
    },
    { id: 2, seq: 2, title: '当前', content: '', summary: '', outlineId: 7 },
  ];
  const bible = [];
  for (let i = 1; i <= 25; i += 1) {
    bible.push({
      id: i,
      title: `人物${i}`,
      category: '人物',
      content: `设定 ${i}`,
    });
  }
  bible.push({ id: 99, title: '沈九斤', category: '人物', content: '主角对手。' });

  const ctx = selectChapterContext({
    book,
    bible,
    outlines: [outline],
    chapters,
    currentChapter: chapters[1],
    ftsRecall: [
      {
        entityType: 'bible',
        entityId: 99,
        title: '沈九斤',
        body: '对手设定正文',
      },
      {
        entityType: 'chapter',
        entityId: 1,
        title: '伏笔章',
        body: '很久以前沈九斤留下的伏笔。',
      },
    ],
    ftsQuery: '"沈九斤"*',
  });

  assert.ok(ctx.blocks.some((block) => block.key === 'fts'), '应有检索召回块');
  const bibleBlock = ctx.blocks.find((block) => block.key === 'bible');
  assert.ok(bibleBlock?.content.includes('沈九斤'), 'FTS 命中设定应进入设定块前排');
  const ch1 = ctx.stats.chapterItems.find((row) => row.id === 1);
  assert.equal(ch1?.ftsRecall, true);
  assert.equal(ch1?.included, true);
  assert.equal(ctx.stats.ftsRecall.hitCount, 2);
});

test('excludeKeys fts 时不注入召回块', () => {
  const ctx = selectChapterContext({
    outlines: [{ id: 1, seq: 1, title: '章', summary: '关键词 AlphaBeta' }],
    chapters: [{ id: 1, seq: 1, title: '写', content: '' }],
    currentChapter: { id: 1, seq: 1, title: '写', content: '' },
    ftsRecall: [{ entityType: 'outline', entityId: 1, title: '章', body: 'AlphaBeta 内容' }],
    ftsQuery: '"AlphaBeta"*',
    excludeKeys: ['fts'],
  });
  assert.equal(ctx.blocks.some((block) => block.key === 'fts'), false);
  assert.equal(ctx.stats.ftsRecall.blockLines, 1);
  assert.ok(!ctx.promptText.includes('检索召回'), '排除后 prompt 不含召回块');
});

test('boostBibleRankFromFts 加分后重排', () => {
  const ranked = [
    { item: { id: 1 }, score: 0, index: 0 },
    { item: { id: 2 }, score: 1, index: 1 },
  ];
  const boosted = boostBibleRankFromFts(ranked, [
    { entityType: 'bible', entityId: 1, title: '', body: '' },
  ]);
  assert.ok(boosted[0].item.id === 1);
  assert.ok(boosted[0].score > boosted[1].score);
});

test('buildFtsRecallBlock 空命中不产出', () => {
  const built = buildFtsRecallBlock([], 'needle');
  assert.equal(built.block, null);
  assert.equal(built.lines, 0);
});