import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DEFAULT_CONTEXT_CHAR_LIMIT,
  buildContextBudgetSummary,
  estimatePromptTokens,
  resolveContextCharLimit,
} from '../src/lib/chapter-context-budget.js';
import { selectChapterContext } from '../src/lib/chapter-context.js';

test('resolveContextCharLimit 与 estimatePromptTokens', () => {
  assert.equal(resolveContextCharLimit(undefined), DEFAULT_CONTEXT_CHAR_LIMIT);
  assert.equal(resolveContextCharLimit('12000'), 12_000);
  assert.equal(resolveContextCharLimit(-1), DEFAULT_CONTEXT_CHAR_LIMIT);
  assert.equal(estimatePromptTokens(100.2), 101);
});

test('buildContextBudgetSummary：按块汇总与超限标记', () => {
  const summary = buildContextBudgetSummary({
    limitChars: 100,
    blocks: [
      { key: 'book', label: '书籍信息', chars: 40 },
      { key: 'bible', label: '设定集', chars: 70 },
    ],
  });
  assert.equal(summary.totalChars, 110);
  assert.equal(summary.overLimit, true);
  assert.equal(summary.remainingChars, 0);
  assert.equal(summary.breakdown.length, 2);
});

test('selectChapterContext 返回 budget 与设定条 chars', () => {
  const ctx = selectChapterContext({
    book: { title: '书' },
    bible: [{ id: 1, category: '人', title: '甲', content: '内容' }],
    outlines: [],
    chapters: [{ id: 2, seq: 1, title: '章一', content: 'x' }],
    currentChapter: { id: 3, seq: 2, title: '章二', content: '' },
    limitChars: 5000,
  });
  assert.ok(ctx.budget);
  assert.equal(ctx.budget.totalChars, ctx.totalChars);
  assert.equal(ctx.budget.limitChars, 5000);
  assert.ok(ctx.stats.bibleItems[0].chars > 0);
});