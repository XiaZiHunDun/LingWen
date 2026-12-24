/**
 * 章节续写上下文组装（纯函数）。
 *
 * 目标：让「AI 记得前文」——把上一章正文结尾、更早章节摘要、设定集、本章大纲、
 * 已有正文衔接段、目标字数与任务要求拼成稳定的用户提示词（userPrompt）。
 *
 * 设计约束：
 *   1. 纯函数：不读环境变量、不访问网络 / 数据库、不修改入参、无随机与时间依赖；
 *   2. generate 路由与只读预览接口共用本模块，保证「预览 = 实际注入」；
 *   3. 所有截断都带「…」标记，且截断后总长度不超过给定上限。
 */

import { parseAliases } from './bible-aliases.js';
import {
  buildContextBudgetSummary,
  estimatePromptTokens,
  resolveContextCharLimit,
} from './chapter-context-budget.js';
import {
  boostBibleRankFromFts,
  buildFtsRecallBlock,
  FTS_RECALL_SNIPPET_CHARS,
  mergeFtsChapterPins,
  normalizeFtsRecallHits,
} from './chapter-context-fts.js';
import {
  advanceContextTrimPlan,
  createDefaultContextTrimPlan,
  describeContextTrimStep,
  mergeContextTrimPlan,
} from './chapter-context-trim.js';
import {
  buildRollupPromptBlock,
  buildRollingRollupTexts,
  isRollupCacheFresh,
  parseRollupMeta,
  evaluateRollupCacheStatus,
  pickCachedVolumeRollup,
  ROLLUP_BOOK_MAX_CHARS,
  ROLLUP_VOLUME_MAX_CHARS,
} from './book-rollup.js';
import {
  buildStructuredMemoryBlock,
  DEFAULT_MEMORY_MAX_CHARS,
  partitionBibleByForeshadow,
} from './chapter-context-memory.js';

/** 上一章正文结尾注入 prompt 的最大字符数。 */
export const PREV_TAIL_CHARS = 2000;
/** 更早章节摘要每章最大字符数。 */
export const SUMMARY_CHARS = 200;
/** 更早章节没有摘要时，取正文开头的最大字符数。 */
export const FALLBACK_OPENING_CHARS = 200;
/** 更早章节最多注入多少章（保留最近的若干章）。 */
export const MAX_EARLIER_CHAPTERS = 20;
/** 设定集最多注入多少条。 */
export const MAX_BIBLE_ITEMS = 20;
/** 单条设定集内容最大字符数。 */
export const BIBLE_SNIPPET_CHARS = 300;
/** 本章大纲摘要最大字符数。 */
export const OUTLINE_SUMMARY_CHARS = 300;
/** 本章已有正文回灌 prompt 时只取末尾多少字符。 */
export const EXISTING_TAIL_CHARS = 600;
/** 额外要求最大字符数。 */
export const INSTRUCTION_CHARS = 800;

/**
 * 可手动排除的上下文块 key（固定集合，顺序即前端勾选框顺序）。
 * title / task / target / instruction 永远不可排除：传了也忽略。
 */
export const EXCLUDABLE_BLOCK_KEYS = [
  'book',
  'rollup',
  'memory',
  'bible',
  'previous',
  'outline',
  'fts',
  'existing',
];

/** 截断标记。 */
const ELLIPSIS = '…';

/**
 * 归一化「要排除的块 key」。
 *
 * 接受字符串数组（可含重复、可含 "a,b" 这种逗号串，用于 query 重复参数场景）
 * 或逗号分隔字符串；只保留 {@link EXCLUDABLE_BLOCK_KEYS} 内的合法 key 并去重。
 * 非法输入（非数组 / 非字符串 / 未知 key / 非字符串元素）一律静默忽略，不抛错。
 *
 * @param {unknown} value
 * @returns {string[]} 去重后的合法 key 数组（无法识别时返回 []）
 */
/**
 * 归一化正整数 id 列表（置顶/排除设定条、章节条）。
 * 接受数组、逗号分隔字符串；去重并保留首见顺序；非法元素静默忽略。
 *
 * @param {unknown} value
 * @returns {number[]}
 */
export function normalizeIdList(value) {
  const pieces = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'number' && Number.isInteger(item) && item > 0) {
        pieces.push(String(item));
        continue;
      }
      if (typeof item === 'string') pieces.push(...item.split(','));
    }
  } else if (typeof value === 'string') {
    pieces.push(...value.split(','));
  } else {
    return [];
  }
  const ids = [];
  for (const piece of pieces) {
    const raw = piece.trim();
    if (!/^\d+$/.test(raw)) continue;
    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) continue;
    if (ids.includes(parsed)) continue;
    ids.push(parsed);
  }
  return ids;
}

export function normalizeExcludeKeys(value) {
  const pieces = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item !== 'string') continue;
      pieces.push(...item.split(','));
    }
  } else if (typeof value === 'string') {
    pieces.push(...value.split(','));
  } else {
    return [];
  }
  const keys = [];
  for (const piece of pieces) {
    const key = piece.trim();
    if (!EXCLUDABLE_BLOCK_KEYS.includes(key)) continue;
    if (keys.includes(key)) continue;
    keys.push(key);
  }
  return keys;
}

/** 字符串归一：非字符串一律空串，避免 prompt 里出现 [object Object]。 */
function toText(value) {
  return typeof value === 'string' ? value : '';
}

/** 数值归一：非有限数一律 null。 */
function toNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 正整数字段归一：非法值回退到 fallback。 */
function toPositiveInt(value, fallback) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const rounded = Math.floor(value);
  return rounded > 0 ? rounded : fallback;
}

/** 内部：按上限截断，超长时保留 limit-1 个字符 + 「…」，结果长度恰好 ≤ limit。 */
function truncate(text, limit, fromEnd) {
  const raw = toText(text);
  const max = toPositiveInt(limit, 1);
  if (raw.length <= max) return raw;
  const keep = Math.max(1, max - ELLIPSIS.length);
  const piece = fromEnd ? raw.slice(raw.length - keep) : raw.slice(0, keep);
  return `${piece}${ELLIPSIS}`;
}

/**
 * 取文本开头，超长时以「…」收尾。
 * @param {unknown} text
 * @param {number} [limit]
 * @returns {string}
 */
export function clipText(text, limit = BIBLE_SNIPPET_CHARS) {
  return truncate(text, limit, false);
}

/**
 * 取文本开头（等价于 clipText，语义更明确：用于「正文开头」）。
 * @param {unknown} text
 * @param {number} [limit]
 * @returns {string}
 */
export function takeHead(text, limit = FALLBACK_OPENING_CHARS) {
  return truncate(text, limit, false);
}

/**
 * 取文本结尾，超长时保留尾部并以「…」收尾。
 * @param {unknown} text
 * @param {number} [limit]
 * @returns {string}
 */
export function takeTail(text, limit = PREV_TAIL_CHARS) {
  return truncate(text, limit, true);
}

/** 章节排序键：seq 升序、其次 id 升序；缺失值排最后。 */
function seqOf(chapter) {
  const value = toNumber(chapter?.seq);
  return value === null ? Number.MAX_SAFE_INTEGER : value;
}

function idOf(chapter) {
  const value = toNumber(chapter?.id);
  return value === null ? Number.MAX_SAFE_INTEGER : value;
}

/** 章节展示名：第 N 章 标题。 */
function chapterLabel(chapter) {
  const seq = toNumber(chapter?.seq);
  const title = toText(chapter?.title).trim();
  if (seq !== null && title !== '') return `第 ${seq} 章 ${title}`;
  if (seq !== null) return `第 ${seq} 章`;
  if (title !== '') return title;
  const id = toNumber(chapter?.id);
  return id === null ? '未命名章节' : `章节 ${id}`;
}

/** 章节编号（用于 stats）。 */
function chapterNo(chapter) {
  const seq = toNumber(chapter?.seq);
  return seq === null ? idOf(chapter) : seq;
}

/**
 * 挑出当前章节之前的章节（保持 seq / id 升序）。
 * 优先按 id 在当前列表里定位；定位不到时退化为按 seq / id 比较。
 */
function chaptersBefore(sorted, current) {
  if (current === null) return [];
  const currentId = toNumber(current?.id);
  if (currentId !== null) {
    const index = sorted.findIndex((chapter) => toNumber(chapter?.id) === currentId);
    if (index >= 0) return sorted.slice(0, index);
  }
  const currentSeq = toNumber(current?.seq);
  const fallbackId = currentId === null ? Number.MAX_SAFE_INTEGER : currentId;
  return sorted.filter((chapter) => {
    const seq = toNumber(chapter?.seq);
    const id = idOf(chapter);
    if (currentSeq !== null && seq !== null && seq !== currentSeq) return seq < currentSeq;
    return id < fallbackId;
  });
}

/** limits 归一：调用方可覆盖任意上限，非法值回落默认常量。 */
function resolveLimits(raw) {
  const source = raw !== null && typeof raw === 'object' ? raw : {};
  return {
    prevTailChars: toPositiveInt(source.prevTailChars, PREV_TAIL_CHARS),
    summaryChars: toPositiveInt(source.summaryChars, SUMMARY_CHARS),
    fallbackOpeningChars: toPositiveInt(source.fallbackOpeningChars, FALLBACK_OPENING_CHARS),
    maxEarlierChapters: toPositiveInt(source.maxEarlierChapters, MAX_EARLIER_CHAPTERS),
    maxBibleItems: toPositiveInt(source.maxBibleItems, MAX_BIBLE_ITEMS),
    bibleSnippetChars: toPositiveInt(source.bibleSnippetChars, BIBLE_SNIPPET_CHARS),
    outlineSummaryChars: toPositiveInt(source.outlineSummaryChars, OUTLINE_SUMMARY_CHARS),
    existingTailChars: toPositiveInt(source.existingTailChars, EXISTING_TAIL_CHARS),
    instructionChars: toPositiveInt(source.instructionChars, INSTRUCTION_CHARS),
    ftsRecallSnippetChars: toPositiveInt(source.ftsRecallSnippetChars, FTS_RECALL_SNIPPET_CHARS),
  };
}

/** 组装一个 block：正文为空则不产出（返回 null）。 */
function makeBlock(key, label, body) {
  const text = toText(body).trim();
  if (text === '') return null;
  const content = `【${label}】\n${text}`;
  return { key, label, content, chars: content.length };
}

/** 书籍信息块。 */
function buildBookBlock(book, limits) {
  if (book === null || typeof book !== 'object') return null;
  const lines = [];
  const title = toText(book.title).trim();
  const genre = toText(book.genre).trim();
  const style = toText(book.style).trim();
  const summary = toText(book.summary).trim();
  if (title !== '') lines.push(`书名：${title}`);
  if (genre !== '') lines.push(`类型：${genre}`);
  if (style !== '') lines.push(`风格：${style}`);
  if (summary !== '') lines.push(`全书简介：${clipText(summary, limits.bibleSnippetChars)}`);
  if (lines.length === 0) return null;
  return makeBlock('book', '书籍信息', lines.join('\n'));
}

/** 在 haystack 中统计 needle 的非重叠出现次数。 */
function countOccurrences(haystack, needle) {
  if (haystack === '' || needle === '') return 0;
  let count = 0;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at < 0) break;
    count += 1;
    from = at + needle.length;
  }
  return count;
}

/**
 * 读取条目的别名数组（数组 / JSON 数组串 / 分隔串都行），口径与 bible-aliases.js 一致。
 * @param {object} item
 * @returns {string[]}
 */
function aliasList(item) {
  const record = /** @type {{ aliases?: unknown }} */ (item ?? {});
  return parseAliases(record.aliases);
}

/**
 * 设定相关性排序：标题在本章相关文本里出现次数越多越靠前。
 * 标题 trim 后长度 < 2 不参与评分（避免单字噪声）；同分保持原有数组顺序（稳定排序）。
 *
 * @param {object[]} bible
 * @param {string} relevanceText
 * @returns {Array<{ item: object, score: number, index: number }>}
 */
function rankBibleItems(bible, relevanceText) {
  const scored = bible.map((item, index) => {
    const title = toText(item?.title).trim();
    // 标题 + 每个别名分别计数后求和：任一名在本章相关文本里出现都算相关。
    const names = [title, ...aliasList(item)];
    let score = 0;
    for (const name of names) {
      if (name.length < 2) continue;
      score += countOccurrences(relevanceText, name);
    }
    return { item, score, index };
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored;
}

/**
 * 设定集 / 人物块：按相关性排序后最多 limits.maxBibleItems 条，每条内容截 bibleSnippetChars 字。
 *
 * @param {Array<{ item: object, score: number, index: number }>} ranked
 * @param {object} limits
 * @returns {{ block: object | null, included: number, mentioned: number }}
 */
/**
 * 设定集：先去掉 exclude，再按 pinIds 顺序置顶，最后截断 maxBibleItems。
 *
 * @param {Array<{ item: object, score: number, index: number }>} ranked
 * @param {number[]} pinIds
 * @param {number[]} excludeIds
 * @param {object} limits
 */
function applyBibleSelection(ranked, pinIds, excludeIds, limits) {
  const excludeSet = new Set(excludeIds);
  const pinOrder = new Map(pinIds.map((id, index) => [id, index]));
  const pinned = [];
  const rest = [];
  for (const entry of ranked) {
    const itemId = idOf(entry.item);
    if (excludeSet.has(itemId)) continue;
    if (pinOrder.has(itemId)) pinned.push(entry);
    else rest.push(entry);
  }
  pinned.sort((a, b) => pinOrder.get(idOf(a.item)) - pinOrder.get(idOf(b.item)));
  return [...pinned, ...rest].slice(0, limits.maxBibleItems);
}

function buildBibleBlock(ranked, limits) {
  const lines = [];
  const entryChars = [];
  let mentioned = 0;
  for (const entry of ranked) {
    const item = entry.item;
    const category = toText(item?.category).trim();
    const title = toText(item?.title).trim();
    const content = toText(item?.content).trim();
    const head = [category, title].filter((part) => part !== '').join('·');
    if (head === '' && content === '') continue;
    const aliases = aliasList(item);
    // 有别名时在「分类·标题」后追加（别名：甲、乙）；无别名时保持原格式。
    const label = head !== '' && aliases.length > 0 ? `${head}（别名：${aliases.join('、')}）` : head;
    const snippet = clipText(content, limits.bibleSnippetChars);
    const line = `- ${label === '' ? '设定' : label}：${snippet === '' ? '（暂无内容）' : snippet}`;
    lines.push(line);
    entryChars.push({ id: idOf(item), chars: line.length });
    if (entry.score > 0) mentioned += 1;
  }
  if (lines.length === 0) return { block: null, included: 0, mentioned: 0, entryChars: [] };
  const body = lines.join('\n');
  return {
    block: makeBlock('bible', '设定集/人物', body),
    included: lines.length,
    mentioned,
    entryChars,
  };
}

/**
 * 前情提要块：
 *   ① 上一章正文结尾（takeTail，默认 2000 字），标注「第 N 章 标题 · 正文结尾」；
 *   ② 更早章节摘要（每章 ≤200 字），无摘要时取正文开头 200 字并标注「（无摘要，取正文开头）」。
 */
function buildPreviousBlock(previousChapter, earlier, limits, stats) {
  if (previousChapter === null && earlier.length === 0) return null;
  const lines = [];
  if (previousChapter !== null) {
    const tail = takeTail(toText(previousChapter.content), limits.prevTailChars);
    const label = chapterLabel(previousChapter);
    if (tail !== '') {
      stats.hasPreviousTail = true;
      lines.push(`- ${label} · 正文结尾（最后 ${limits.prevTailChars} 字）：\n${tail}`);
    } else {
      lines.push(`- ${label} · 正文结尾：（上一章正文为空）`);
    }
  }
  if (earlier.length > 0) {
    lines.push(`- 更早章节（共 ${earlier.length} 章）：`);
    for (const chapter of earlier) {
      const summary = clipText(toText(chapter?.summary).trim(), limits.summaryChars);
      if (summary !== '') {
        lines.push(`  · ${chapterLabel(chapter)}：${summary}`);
      } else {
        stats.chaptersWithoutSummary.push(chapterNo(chapter));
        const head = takeHead(toText(chapter?.content), limits.fallbackOpeningChars);
        lines.push(
          `  · ${chapterLabel(chapter)}（无摘要，取正文开头）：${head === '' ? '（正文为空）' : head}`,
        );
      }
    }
  }
  return makeBlock('previous', '前情提要', lines.join('\n'));
}

/**
 * 根据置顶/排除规则选出上一章与更早章节列表。
 *
 * @param {object[]} before 当前章之前的章节（已排序）
 * @param {object} limits
 * @param {number[]} pinChapterIds
 * @param {number[]} excludeChapterIds
 */
function resolvePreviousAndEarlier(before, limits, pinChapterIds, excludeChapterIds) {
  const excludeSet = new Set(excludeChapterIds);
  const pinOrder = new Map(pinChapterIds.map((id, index) => [id, index]));
  const filtered = before.filter((chapter) => !excludeSet.has(idOf(chapter)));
  const previousChapter = filtered.length > 0 ? filtered[filtered.length - 1] : null;
  const allEarlier =
    filtered.length > 1 ? filtered.slice(0, filtered.length - 1) : [];
  let earlier =
    allEarlier.length > limits.maxEarlierChapters
      ? allEarlier.slice(allEarlier.length - limits.maxEarlierChapters)
      : allEarlier.slice();
  const earlierIds = new Set(earlier.map((chapter) => idOf(chapter)));
  for (const pinId of pinChapterIds) {
    if (excludeSet.has(pinId)) continue;
    if (previousChapter !== null && idOf(previousChapter) === pinId) continue;
    const chapter = allEarlier.find((item) => idOf(item) === pinId);
    if (chapter === undefined) continue;
    if (!earlierIds.has(pinId)) {
      earlier.push(chapter);
      earlierIds.add(pinId);
    }
  }
  earlier.sort((a, b) => seqOf(a) - seqOf(b) || idOf(a) - idOf(b));
  return { previousChapter, earlier, allEarlier, filteredBefore: filtered };
}

/**
 * 定位本章对应的大纲（唯一查找实现，大纲块与设定相关性评分共用，不写第二份）：
 * 先按 currentChapter.outlineId 精确匹配；没有 outlineId 时回落「章节 seq → 大纲 order / seq」。
 */
/**
 * 当前章的紧邻上一章（无则 null）。
 *
 * @param {object[]} chapters
 * @param {object | null} current
 */
export function resolvePreviousChapterForContext(chapters, current) {
  const list = Array.isArray(chapters) ? chapters : [];
  const sorted = list.slice().sort((a, b) => {
    const bySeq = seqOf(a) - seqOf(b);
    return bySeq !== 0 ? bySeq : idOf(a) - idOf(b);
  });
  const before = chaptersBefore(sorted, current);
  return before.length > 0 ? before[before.length - 1] : null;
}

export function findOutlineForChapter(outlines, current) {
  if (current === null || current === undefined) return null;
  const outlineId = toNumber(current?.outlineId);
  if (outlineId !== null) {
    const matched = outlines.find((item) => toNumber(item?.id) === outlineId);
    return matched === undefined || matched === null ? null : matched;
  }
  const seq = toNumber(current?.seq);
  if (seq === null) return null;
  const fallback = outlines.find((item) => {
    const order = toNumber(item?.order);
    const itemSeq = toNumber(item?.seq);
    return order === seq || itemSeq === seq;
  });
  return fallback === undefined || fallback === null ? null : fallback;
}

/** 本章大纲块：复用 findOutlineForChapter 的查找逻辑。 */
function buildOutlineBlock(outlines, current, limits) {
  const matched = findOutlineForChapter(outlines, current);
  if (matched === null) return null;
  const lines = [];
  const title = toText(matched.title).trim();
  const summary = clipText(toText(matched.summary).trim(), limits.outlineSummaryChars);
  if (title !== '') lines.push(`标题：${title}`);
  if (summary !== '') lines.push(`摘要：${summary}`);
  if (lines.length === 0) return null;
  lines.push('要求：本章情节须围绕上面的大纲展开，不要偏移主线。');
  return makeBlock('outline', '本章大纲', lines.join('\n'));
}

/**
 * 设定相关性评分用的文本：本章标题 + 本章大纲（标题/摘要）+ 上一章标题与摘要 + 额外要求。
 * 只在评分内部使用，不进入 prompt。
 */
export function buildContextRelevanceText(current, outline, previousChapter, instruction) {
  const parts = [];
  if (current !== null) parts.push(chapterLabel(current));
  if (outline !== null) {
    parts.push(toText(outline.title).trim());
    parts.push(toText(outline.summary).trim());
  }
  if (previousChapter !== null) {
    parts.push(chapterLabel(previousChapter));
    parts.push(toText(previousChapter.summary).trim());
  }
  parts.push(toText(instruction).trim());
  return parts.filter((part) => part !== '').join('\n');
}

/** 任务块文案：append / replace 两种。 */
function taskText(mode) {
  return mode === 'replace'
    ? '【任务】重写本章正文：在保留已有设定与前文脉络的前提下，输出全新的完整章节正文。'
    : '【任务】承接已有正文继续往下写，不要重复已有的句子，直接从新的内容写起。';
}

/**
 * 选择并组装本章写作上下文。
 *
 * @param {{
 *   book?: object | null,
 *   bible?: object[],
 *   outlines?: object[],
 *   chapters?: object[],
 *   currentChapter?: object | null,
 *   existingContent?: string,
 *   targetWords?: number,
 *   mode?: 'append' | 'replace',
 *   instruction?: string,
 *   excludeKeys?: string[],
 *   pinBibleIds?: number[],
 *   excludeBibleIds?: number[],
 *   pinChapterIds?: number[],
 *   excludeChapterIds?: number[],
 *   limitChars?: number,
 *   limits?: object,
 *   ftsRecall?: object[],
 *   ftsQuery?: string | null,
 *   characters?: object[],
 *   characterRelations?: object[],
 *   timelineEvents?: object[],
 * }} [input]
 * @returns {{
 *   blocks: Array<{ key: string, label: string, content: string, chars: number }>,
 *   promptText: string,
 *   totalChars: number,
 *   budget: import('./chapter-context-budget.js').ContextBudgetSummary,
 *   stats: { hasPreviousTail: boolean, previousChapterTitle: string | null, earlierCount: number, chaptersWithoutSummary: number[] },
 * }}
 */
const MAX_CONTEXT_TRIM_ROUNDS = 48;

/**
 * @param {object} input
 * @param {import('./chapter-context-trim.js').ContextTrimPlan} trimPlan
 */
function assembleChapterContext(input, trimPlan) {
  const source = input !== null && typeof input === 'object' ? input : {};
  const book = source.book === undefined ? null : source.book;
  const bibleAll = Array.isArray(source.bible) ? source.bible : [];
  const biblePartition = partitionBibleByForeshadow(bibleAll);
  const bible = biblePartition.main;
  const foreshadowBible = biblePartition.foreshadow;
  const characters = Array.isArray(source.characters) ? source.characters : [];
  const characterRelations = Array.isArray(source.characterRelations)
    ? source.characterRelations
    : [];
  const timelineEvents = Array.isArray(source.timelineEvents) ? source.timelineEvents : [];
  const outlines = Array.isArray(source.outlines) ? source.outlines : [];
  const chapters = Array.isArray(source.chapters) ? source.chapters : [];
  const current =
    source.currentChapter !== null && typeof source.currentChapter === 'object'
      ? source.currentChapter
      : null;
  const existingContent = toText(source.existingContent);
  const instruction = toText(source.instruction).trim();
  const mode = source.mode === 'replace' ? 'replace' : 'append';
  const baseLimits = resolveLimits(source.limits);
  const limits = mergeContextTrimPlan(baseLimits, trimPlan);
  // 手动排除的块：只影响 blocks / promptText；stats 口径保持不变。
  // 未知 key、非字符串元素、整体非数组都静默忽略（title/task/target/instruction 永不可排除）。
  const excludedKeys = new Set(normalizeExcludeKeys(source.excludeKeys));
  const pinBibleIds = normalizeIdList(source.pinBibleIds);
  const excludeBibleIds = normalizeIdList(source.excludeBibleIds);
  const pinChapterIds = normalizeIdList(source.pinChapterIds);
  const excludeChapterIds = normalizeIdList(source.excludeChapterIds);
  const pinBibleSet = new Set(pinBibleIds);
  const excludeBibleSet = new Set(excludeBibleIds);
  const pinChapterSet = new Set(pinChapterIds);
  const excludeChapterSet = new Set(excludeChapterIds);
  const limitChars = resolveContextCharLimit(source.limitChars);
  let ftsHits = normalizeFtsRecallHits(source.ftsRecall);
  if (trimPlan.omitFts) {
    ftsHits = [];
  } else if (trimPlan.ftsMaxHits < ftsHits.length) {
    ftsHits = ftsHits.slice(0, trimPlan.ftsMaxHits);
  }
  const ftsQuery = typeof source.ftsQuery === 'string' ? source.ftsQuery.trim() : '';

  // 复制后排序，绝不动入参。
  const sorted = chapters.slice().sort((a, b) => {
    const bySeq = seqOf(a) - seqOf(b);
    return bySeq !== 0 ? bySeq : idOf(a) - idOf(b);
  });
  const before = chaptersBefore(sorted, current);
  const beforeIdSet = new Set(before.map((chapter) => idOf(chapter)));
  const currentChapterId = current === null ? null : idOf(current);
  const effectivePinChapterIds = mergeFtsChapterPins(
    pinChapterIds,
    ftsHits,
    beforeIdSet,
    currentChapterId,
    excludeChapterSet,
  );
  const ftsBoostedChapterIds = effectivePinChapterIds.filter((id) => !pinChapterSet.has(id));
  const resolved = resolvePreviousAndEarlier(
    before,
    limits,
    effectivePinChapterIds,
    excludeChapterIds,
  );
  const previousChapter = resolved.previousChapter;
  const earlier = resolved.earlier;
  const allEarlier = resolved.allEarlier;

  const stats = {
    hasPreviousTail: false,
    previousChapterTitle: previousChapter === null ? null : chapterLabel(previousChapter),
    earlierCount: earlier.length,
    chaptersWithoutSummary: [],
    droppedEarlierCount: allEarlier.length - earlier.length,
  };

  // 设定相关性排序后截断：命中的设定前移，未命中保持原有顺序（稳定排序）。
  const currentOutline = findOutlineForChapter(outlines, current);
  const relevanceText = buildContextRelevanceText(
    current,
    currentOutline,
    previousChapter,
    instruction,
  );
  const ftsBibleHitIds = new Set(
    ftsHits.filter((hit) => hit.entityType === 'bible').map((hit) => hit.entityId),
  );
  const rankedBible = boostBibleRankFromFts(rankBibleItems(bible, relevanceText), ftsHits);
  const selectedBible = applyBibleSelection(
    rankedBible,
    pinBibleIds,
    excludeBibleIds,
    limits,
  );
  const selectedBibleIds = new Set(selectedBible.map((entry) => idOf(entry.item)));
  const bibleResult = buildBibleBlock(selectedBible, limits);
  const bibleCharById = new Map(
    (bibleResult.entryChars ?? []).map((row) => [row.id, row.chars]),
  );
  // bible 被 exclude（或整块为空）时注入数 / 命中数记 0，总数与省略数仍按全量口径统计。
  const bibleInjected = !excludedKeys.has('bible') && bibleResult.included > 0;
  stats.bibleTotal = bibleAll.length;
  stats.bibleIncluded = bibleInjected ? bibleResult.included : 0;
  stats.bibleMentioned = bibleInjected ? bibleResult.mentioned : 0;
  stats.bibleOmitted = bibleAll.length - stats.bibleIncluded;
  stats.bibleItems = bibleAll.map((item) => {
    const itemId = idOf(item);
    const title = toText(item?.title).trim() || `设定 ${itemId}`;
    const excluded = excludeBibleSet.has(itemId);
    const pinned = pinBibleSet.has(itemId);
    const included = !excluded && selectedBibleIds.has(itemId);
    const scored = rankedBible.find((entry) => idOf(entry.item) === itemId);
    return {
      id: itemId,
      title,
      excluded,
      pinned,
      included,
      mentioned: included && (scored?.score ?? 0) > 0,
      ftsRecall: ftsBibleHitIds.has(itemId),
      chars: included ? bibleCharById.get(itemId) ?? 0 : 0,
    };
  });
  const previousBlock = buildPreviousBlock(previousChapter, earlier, limits, stats);
  const previousBlockChars = previousBlock === null ? 0 : previousBlock.chars;
  const previousShare =
    previousChapter !== null && previousBlockChars > 0 ? Math.ceil(previousBlockChars * 0.55) : 0;
  const earlierShare =
    earlier.length > 0 && previousBlockChars > 0
      ? Math.max(1, Math.floor((previousBlockChars - previousShare) / earlier.length))
      : 0;

  stats.chapterItems = before.map((chapter) => {
    const chapterId = idOf(chapter);
    const title = chapterLabel(chapter);
    const excluded = excludeChapterSet.has(chapterId);
    const pinned = pinChapterSet.has(chapterId);
    const ftsRecall = ftsBoostedChapterIds.includes(chapterId);
    const isPrevious = previousChapter !== null && idOf(previousChapter) === chapterId;
    const inEarlier = earlier.some((item) => idOf(item) === chapterId);
    const included = !excluded && (isPrevious || inEarlier);
    const role = isPrevious ? 'previous' : inEarlier ? 'earlier' : 'omitted';
    const chars = !included
      ? 0
      : isPrevious
        ? previousShare
        : inEarlier
          ? earlierShare
          : 0;
    return {
      id: chapterId,
      title,
      role,
      excluded,
      pinned,
      ftsRecall,
      included,
      chars,
    };
  });

  const snippetNeedle = relevanceText.replace(/\s+/g, ' ').trim().slice(0, 24);
  const memoryBlock =
    trimPlan.omitMemory === true
      ? null
      : buildStructuredMemoryBlock({
          characters,
          relations: characterRelations,
          foreshadowEntries: foreshadowBible,
          timelineEvents,
          chapters,
          currentChapter: current,
          relevanceText,
          maxChars: trimPlan.memoryMaxChars ?? DEFAULT_MEMORY_MAX_CHARS,
        });
  const memoryInjected =
    memoryBlock !== null && !excludedKeys.has('memory') && toText(memoryBlock.content).trim() !== '';
  stats.memory = {
    characterCount: characters.filter((row) => {
      const status = toText(row?.status).trim().toLowerCase();
      return status !== 'archived';
    }).length,
    foreshadowCount: foreshadowBible.length,
    timelineTotal: timelineEvents.length,
    timelineIncluded:
      memoryBlock !== null && typeof memoryBlock.timelineCount === 'number'
        ? memoryBlock.timelineCount
        : 0,
    relationCount: characterRelations.length,
    injected: memoryInjected,
    chars: memoryInjected ? memoryBlock.chars : 0,
  };

  const ftsRecallBuilt = buildFtsRecallBlock(ftsHits, snippetNeedle, limits);
  const rollupMeta = parseRollupMeta(book?.rollupMeta);
  const cachedRollup =
    isRollupCacheFresh(rollupMeta, previousChapter) && typeof book?.rollupSummary === 'string'
      ? book.rollupSummary
      : '';
  const cachedVolumeRollup = pickCachedVolumeRollup(rollupMeta, chapters, current);
  const rollupTexts = buildRollingRollupTexts(chapters, current, {
    bookMaxChars: trimPlan.rollupBookMaxChars ?? ROLLUP_BOOK_MAX_CHARS,
    volumeMaxChars: trimPlan.rollupVolumeMaxChars ?? ROLLUP_VOLUME_MAX_CHARS,
    excludeChapterIds: excludeChapterIds,
  });
  const rollupBlock =
    trimPlan.omitRollup === true
      ? null
      : buildRollupPromptBlock({
          cachedBookRollup: cachedRollup,
          cachedVolumeRollup,
          bookBody: rollupTexts.bookBody,
          volumeBody: rollupTexts.volumeBody,
          volumeLabel: rollupTexts.volumeLabel,
          omitVolumeDerived: cachedVolumeRollup !== '',
        });
  const rollupCacheStatus = evaluateRollupCacheStatus(book, chapters, current);
  stats.rollup = {
    chapterCount: rollupTexts.chapterCount,
    volumeChapterCount: rollupTexts.volumeChapterCount,
    usedCache: cachedRollup !== '',
    usedVolumeCache: cachedVolumeRollup !== '',
    bookCacheStale: rollupCacheStatus.bookCacheStale,
    volumeCacheStale: rollupCacheStatus.volumeCacheStale,
    omitted: trimPlan.omitRollup === true,
    chars: rollupBlock === null ? 0 : rollupBlock.chars,
  };
  stats.ftsRecall = {
    query: ftsQuery === '' ? null : ftsQuery,
    hitCount: ftsHits.length,
    blockLines: ftsRecallBuilt.lines,
    boostedChapterIds: ftsBoostedChapterIds,
    boostedBibleIds: [...ftsBibleHitIds],
  };

  const candidates = [
    trimPlan.omitBook ? null : buildBookBlock(book, limits),
    rollupBlock,
    memoryBlock,
    bibleResult.block,
    previousBlock,
    buildOutlineBlock(outlines, current, limits),
    trimPlan.omitFts ? null : ftsRecallBuilt.block,
    makeBlock('title', '本章标题', current === null ? '（未命名章节）' : chapterLabel(current)),
    makeBlock(
      'existing',
      '衔接正文',
      existingContent.trim() === ''
        ? ''
        : `（本章已有正文的末尾 ${limits.existingTailChars} 字，仅用于保持语气、人物与情节衔接，不要照抄这些句子）\n${takeTail(
            existingContent,
            limits.existingTailChars,
          )}`,
    ),
    toNumber(source.targetWords) === null
      ? null
      : makeBlock('target', '目标字数', `约 ${toNumber(source.targetWords)} 字（中文汉字计）。`),
    { key: 'task', label: '任务', content: taskText(mode), chars: taskText(mode).length },
    instruction === ''
      ? null
      : makeBlock('instruction', '额外要求', clipText(instruction, limits.instructionChars)),
  ];

  const blocks = candidates.filter(
    (block) =>
      block !== null &&
      block !== undefined &&
      toText(block.content).trim() !== '' &&
      !excludedKeys.has(block.key),
  );
  const promptText = blocks.map((block) => block.content).join('\n\n');
  const budgetBase = buildContextBudgetSummary({ blocks, limitChars });
  const totalChars = promptText.length;
  const budget = {
    ...budgetBase,
    totalChars,
    remainingChars: Math.max(0, limitChars - totalChars),
    overLimit: totalChars > limitChars,
    usedPercent:
      limitChars > 0 ? Math.min(100, Math.round((totalChars / limitChars) * 100)) : 0,
    estimatedTokens: estimatePromptTokens(totalChars),
  };
  return { blocks, promptText, totalChars, budget, stats };
}

export function selectChapterContext(input = {}) {
  const source = input !== null && typeof input === 'object' ? input : {};
  const baseLimits = resolveLimits(source.limits);
  let trimPlan = createDefaultContextTrimPlan(baseLimits);
  const trimSteps = [];
  let result = assembleChapterContext(source, trimPlan);

  const pinBibleIds = normalizeIdList(source.pinBibleIds);
  const excludeBibleIds = normalizeIdList(source.excludeBibleIds);
  const excludeBibleSet = new Set(excludeBibleIds);
  const minBibleItems = pinBibleIds.filter((id) => !excludeBibleSet.has(id)).length;

  for (let round = 0; round < MAX_CONTEXT_TRIM_ROUNDS; round += 1) {
    if (result.totalChars <= result.budget.limitChars) break;
    const advanced = advanceContextTrimPlan(trimPlan, {
      minBibleItems: minBibleItems > 0 ? minBibleItems : 1,
      totalChars: result.totalChars,
      limitChars: result.budget.limitChars,
    });
    if (advanced === null) break;
    trimPlan = advanced.plan;
    trimSteps.push(advanced.step);
    result = assembleChapterContext(source, trimPlan);
  }

  const trimmed = trimSteps.length > 0;
  const stillOver = result.totalChars > result.budget.limitChars;
  result.stats.budgetTrim = {
    trimmed,
    steps: trimSteps,
    stepLabels: trimSteps.map((step) => describeContextTrimStep(step)),
    exhausted: stillOver,
  };
  result.budget = {
    ...result.budget,
    trimmed,
    trimSteps,
    trimStepLabels: result.stats.budgetTrim.stepLabels,
    exhausted: stillOver,
  };
  return result;
}
