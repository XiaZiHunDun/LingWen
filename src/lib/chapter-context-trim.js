/**
 * 写作上下文超预算时的自动裁块计划（纯函数）。
 *
 * 裁减顺序（耐用品靠后）：FTS 条数 → FTS 摘要长度 → 更早章节窗口 → 设定条数 →
 * 上一章结尾长度 → 更早摘要长度 → 衔接正文尾 → 书籍信息块 → 移除 FTS 块。
 */

import { MAX_FTS_RECALL_ITEMS, FTS_RECALL_SNIPPET_CHARS } from './chapter-context-fts.js';
import { ROLLUP_BOOK_MAX_CHARS, ROLLUP_VOLUME_MAX_CHARS } from './book-rollup.js';
import { DEFAULT_MEMORY_MAX_CHARS } from './chapter-context-memory.js';

const MAX_EARLIER_CHAPTERS = 20;
const MIN_ROLLUP_BOOK = 400;
const ROLLUP_BOOK_STEP = 200;
const MIN_ROLLUP_VOLUME = 240;
const ROLLUP_VOLUME_STEP = 120;
const MAX_BIBLE_ITEMS = 20;
const PREV_TAIL_CHARS = 2000;
const SUMMARY_CHARS = 200;
const FALLBACK_OPENING_CHARS = 200;
const EXISTING_TAIL_CHARS = 600;

/** @typedef {{
 *   maxEarlierChapters: number,
 *   maxBibleItems: number,
 *   prevTailChars: number,
 *   summaryChars: number,
 *   fallbackOpeningChars: number,
 *   existingTailChars: number,
 *   ftsMaxHits: number,
 *   ftsSnippetChars: number,
 *   omitBook: boolean,
 *   omitFts: boolean,
 *   rollupBookMaxChars: number,
 *   rollupVolumeMaxChars: number,
 *   omitRollup: boolean,
 *   memoryMaxChars: number,
 *   omitMemory: boolean,
 * }} ContextTrimPlan */

const MIN_FTS_HITS = 0;
const MIN_FTS_SNIPPET = 96;
const FTS_SNIPPET_STEP = 120;
const MIN_PREV_TAIL = 400;
const PREV_TAIL_STEP = 500;
const MIN_SUMMARY = 80;
const SUMMARY_STEP = 40;
const MIN_EXISTING_TAIL = 200;
const EXISTING_TAIL_STEP = 200;
const MIN_BIBLE_ITEMS = 1;
const MIN_MEMORY_CHARS = 320;
const MEMORY_CHARS_STEP = 200;

/**
 * @param {object} baseLimits resolveLimits 产物
 * @returns {ContextTrimPlan}
 */
export function createDefaultContextTrimPlan(baseLimits) {
  const limits = baseLimits !== null && typeof baseLimits === 'object' ? baseLimits : {};
  return {
    maxEarlierChapters:
      typeof limits.maxEarlierChapters === 'number' ? limits.maxEarlierChapters : MAX_EARLIER_CHAPTERS,
    maxBibleItems: typeof limits.maxBibleItems === 'number' ? limits.maxBibleItems : MAX_BIBLE_ITEMS,
    prevTailChars: typeof limits.prevTailChars === 'number' ? limits.prevTailChars : PREV_TAIL_CHARS,
    summaryChars: typeof limits.summaryChars === 'number' ? limits.summaryChars : SUMMARY_CHARS,
    fallbackOpeningChars:
      typeof limits.fallbackOpeningChars === 'number'
        ? limits.fallbackOpeningChars
        : FALLBACK_OPENING_CHARS,
    existingTailChars:
      typeof limits.existingTailChars === 'number' ? limits.existingTailChars : EXISTING_TAIL_CHARS,
    ftsMaxHits: MAX_FTS_RECALL_ITEMS,
    ftsSnippetChars:
      typeof limits.ftsRecallSnippetChars === 'number'
        ? limits.ftsRecallSnippetChars
        : FTS_RECALL_SNIPPET_CHARS,
    omitBook: false,
    omitFts: false,
    rollupBookMaxChars: ROLLUP_BOOK_MAX_CHARS,
    rollupVolumeMaxChars: ROLLUP_VOLUME_MAX_CHARS,
    omitRollup: false,
    memoryMaxChars: DEFAULT_MEMORY_MAX_CHARS,
    omitMemory: false,
  };
}

/**
 * @param {object} baseLimits
 * @param {ContextTrimPlan} trimPlan
 */
export function mergeContextTrimPlan(baseLimits, trimPlan) {
  const base = baseLimits !== null && typeof baseLimits === 'object' ? baseLimits : {};
  const plan = trimPlan !== null && typeof trimPlan === 'object' ? trimPlan : createDefaultContextTrimPlan(base);
  return {
    ...base,
    maxEarlierChapters: Math.min(
      typeof base.maxEarlierChapters === 'number' ? base.maxEarlierChapters : MAX_EARLIER_CHAPTERS,
      plan.maxEarlierChapters,
    ),
    maxBibleItems: Math.min(
      typeof base.maxBibleItems === 'number' ? base.maxBibleItems : MAX_BIBLE_ITEMS,
      plan.maxBibleItems,
    ),
    prevTailChars: Math.min(
      typeof base.prevTailChars === 'number' ? base.prevTailChars : PREV_TAIL_CHARS,
      plan.prevTailChars,
    ),
    summaryChars: Math.min(
      typeof base.summaryChars === 'number' ? base.summaryChars : SUMMARY_CHARS,
      plan.summaryChars,
    ),
    fallbackOpeningChars: Math.min(
      typeof base.fallbackOpeningChars === 'number' ? base.fallbackOpeningChars : FALLBACK_OPENING_CHARS,
      plan.fallbackOpeningChars,
    ),
    existingTailChars: Math.min(
      typeof base.existingTailChars === 'number' ? base.existingTailChars : EXISTING_TAIL_CHARS,
      plan.existingTailChars,
    ),
    ftsRecallSnippetChars: plan.ftsSnippetChars,
  };
}

/**
 * @param {ContextTrimPlan} plan
 * @param {{
 *   minBibleItems?: number,
 *   totalChars?: number,
 *   limitChars?: number,
 * }} ctx
 * @returns {{ plan: ContextTrimPlan, step: string } | null}
 */
export function advanceContextTrimPlan(plan, ctx = {}) {
  const current = { ...plan };
  const minBible =
    typeof ctx.minBibleItems === 'number' && ctx.minBibleItems > 0
      ? Math.floor(ctx.minBibleItems)
      : MIN_BIBLE_ITEMS;

  if (!current.omitFts && current.ftsMaxHits > MIN_FTS_HITS) {
    current.ftsMaxHits -= 1;
    return { plan: current, step: 'fts_hits' };
  }
  if (!current.omitFts && current.ftsSnippetChars > MIN_FTS_SNIPPET) {
    current.ftsSnippetChars = Math.max(
      MIN_FTS_SNIPPET,
      current.ftsSnippetChars - FTS_SNIPPET_STEP,
    );
    return { plan: current, step: 'fts_snippet' };
  }
  if (current.maxEarlierChapters > 0) {
    current.maxEarlierChapters -= 1;
    return { plan: current, step: 'earlier_chapters' };
  }
  if (current.maxBibleItems > minBible) {
    current.maxBibleItems -= 1;
    return { plan: current, step: 'bible_items' };
  }
  if (current.prevTailChars > MIN_PREV_TAIL) {
    current.prevTailChars = Math.max(MIN_PREV_TAIL, current.prevTailChars - PREV_TAIL_STEP);
    return { plan: current, step: 'prev_tail' };
  }
  if (current.summaryChars > MIN_SUMMARY) {
    current.summaryChars = Math.max(MIN_SUMMARY, current.summaryChars - SUMMARY_STEP);
    current.fallbackOpeningChars = Math.max(
      MIN_SUMMARY,
      current.fallbackOpeningChars - SUMMARY_STEP,
    );
    return { plan: current, step: 'earlier_summary' };
  }
  if (current.existingTailChars > MIN_EXISTING_TAIL) {
    current.existingTailChars = Math.max(
      MIN_EXISTING_TAIL,
      current.existingTailChars - EXISTING_TAIL_STEP,
    );
    return { plan: current, step: 'existing_tail' };
  }
  if (!current.omitRollup && current.rollupVolumeMaxChars > MIN_ROLLUP_VOLUME) {
    current.rollupVolumeMaxChars = Math.max(
      MIN_ROLLUP_VOLUME,
      current.rollupVolumeMaxChars - ROLLUP_VOLUME_STEP,
    );
    return { plan: current, step: 'rollup_volume' };
  }
  if (!current.omitRollup && current.rollupBookMaxChars > MIN_ROLLUP_BOOK) {
    current.rollupBookMaxChars = Math.max(
      MIN_ROLLUP_BOOK,
      current.rollupBookMaxChars - ROLLUP_BOOK_STEP,
    );
    return { plan: current, step: 'rollup_book' };
  }
  if (!current.omitMemory && current.memoryMaxChars > MIN_MEMORY_CHARS) {
    current.memoryMaxChars = Math.max(
      MIN_MEMORY_CHARS,
      current.memoryMaxChars - MEMORY_CHARS_STEP,
    );
    return { plan: current, step: 'memory_chars' };
  }
  if (!current.omitMemory) {
    current.omitMemory = true;
    return { plan: current, step: 'omit_memory' };
  }
  if (!current.omitRollup) {
    current.omitRollup = true;
    return { plan: current, step: 'omit_rollup' };
  }
  if (!current.omitBook) {
    current.omitBook = true;
    return { plan: current, step: 'omit_book' };
  }
  if (!current.omitFts) {
    current.omitFts = true;
    return { plan: current, step: 'omit_fts' };
  }
  return null;
}

/** @param {string} step */
export function describeContextTrimStep(step) {
  const map = {
    fts_hits: '减少 FTS 召回条数',
    fts_snippet: '缩短 FTS 摘要',
    earlier_chapters: '减少更早章节条数',
    bible_items: '减少设定注入条数',
    prev_tail: '缩短上一章结尾',
    earlier_summary: '缩短更早章节摘要',
    existing_tail: '缩短衔接正文尾',
    rollup_volume: '缩短卷级滚动摘要',
    rollup_book: '缩短全书滚动摘要',
    memory_chars: '缩短结构化记忆',
    omit_memory: '移除结构化记忆块',
    omit_rollup: '移除滚动摘要块',
    omit_book: '移除书籍信息块',
    omit_fts: '移除检索召回块',
  };
  return map[step] ?? step;
}