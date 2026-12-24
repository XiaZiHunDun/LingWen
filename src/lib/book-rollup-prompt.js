/**
 * 全书滚动摘要 LLM prompt（纯函数）。
 */

import { ROLLUP_BOOK_MAX_CHARS } from './book-rollup.js';

const PROMPT_SNIPPET_CHARS = 12_000;

function toPositiveInt(value, fallback) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const rounded = Math.floor(value);
  return rounded > 0 ? rounded : fallback;
}

/**
 * @param {{
 *   bookTitle?: unknown,
 *   lines?: string[],
 *   maxChars?: number,
 * }} [params]
 */
export function buildBookRollupPrompt(params = {}) {
  const maxChars = toPositiveInt(params.maxChars, ROLLUP_BOOK_MAX_CHARS);
  const title = typeof params.bookTitle === 'string' && params.bookTitle.trim() !== ''
    ? params.bookTitle.trim()
    : '（未命名作品）';
  const lines = Array.isArray(params.lines) ? params.lines.filter((line) => typeof line === 'string') : [];
  let excerpt = lines.join('\n');
  if (excerpt.length > PROMPT_SNIPPET_CHARS) {
    excerpt = `${excerpt.slice(0, PROMPT_SNIPPET_CHARS)}\n（章节提要已截断）`;
  }

  const system = [
    '你是中文长篇小说的剧情编辑，负责把多章提要压缩成一条「全书脉络」摘要。',
    '硬性要求：',
    `1. 只输出一段简体中文，不超过 ${maxChars} 字。`,
    '2. 按时间顺序概括主线与关键转折，点出主要人物关系变化。',
    '3. 不分点、不加标题前缀、不使用 Markdown。',
    '4. 不编造提要中没有的情节。',
  ].join('\n');

  const user = [
    `【书名】${title}`,
    `【各章提要】\n${excerpt === '' ? '（暂无章节提要）' : excerpt}`,
    `请压缩为不超过 ${maxChars} 字的一段「全书脉络」，只输出正文。`,
  ].join('\n\n');

  return { system, user, maxChars };
}