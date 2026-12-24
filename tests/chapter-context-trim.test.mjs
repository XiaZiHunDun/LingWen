import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  advanceContextTrimPlan,
  createDefaultContextTrimPlan,
  describeContextTrimStep,
} from '../src/lib/chapter-context-trim.js';
import { PREV_TAIL_CHARS, selectChapterContext } from '../src/lib/chapter-context.js';

test('advanceContextTrimPlan 按固定顺序递进', () => {
  const plan = createDefaultContextTrimPlan({
    maxEarlierChapters: 5,
    maxBibleItems: 10,
    prevTailChars: PREV_TAIL_CHARS,
    ftsRecallSnippetChars: 280,
  });
  const first = advanceContextTrimPlan(plan, { minBibleItems: 1 });
  assert.equal(first.step, 'fts_hits');
  assert.equal(first.plan.ftsMaxHits, plan.ftsMaxHits - 1);
  assert.ok(describeContextTrimStep(first.step).includes('FTS'));
});

test('selectChapterContext 超预算时自动裁块并消除超限', () => {
  const chapters = [];
  for (let i = 1; i <= 25; i += 1) {
    chapters.push({
      id: i,
      seq: i,
      title: `第 ${i} 章`,
      content: 'X'.repeat(800),
      summary: `摘要${i}`.repeat(20),
    });
  }
  const current = {
    id: 26,
    seq: 26,
    title: '续写',
    content: '',
    outlineId: 1,
  };
  chapters.push(current);
  const bible = [];
  for (let i = 1; i <= 30; i += 1) {
    bible.push({
      id: i,
      category: '人物',
      title: `角色${i}`,
      content: '设定内容'.repeat(40),
    });
  }
  const ctx = selectChapterContext({
    book: { title: '长篇', summary: '简介'.repeat(50), genre: '玄幻', style: '克制' },
    bible,
    outlines: [{ id: 1, seq: 26, title: '终章', summary: '大纲'.repeat(30) }],
    chapters,
    currentChapter: current,
    existingContent: '已有'.repeat(200),
    instruction: '写决战',
    limitChars: 4_000,
    ftsRecall: [
      { entityType: 'chapter', entityId: 1, title: '旧章', body: '伏笔'.repeat(80) },
      { entityType: 'bible', entityId: 5, title: '角色5', body: '设定'.repeat(50) },
    ],
    ftsQuery: '"伏笔"*',
  });

  assert.ok(ctx.stats.budgetTrim.trimmed, '应记录已裁块');
  assert.ok(ctx.stats.budgetTrim.steps.length > 0);
  assert.equal(ctx.budget.trimmed, true);
  assert.equal(ctx.totalChars, ctx.budget.totalChars);
  assert.ok(ctx.totalChars <= 4_000, `裁后应不超预算，实际 ${ctx.totalChars}`);
  assert.equal(ctx.budget.overLimit, false);
});