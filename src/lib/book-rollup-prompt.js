/**
 * 全书滚动摘要 LLM prompt（纯函数）。
 */

import { ROLLUP_BOOK_MAX_CHARS, ROLLUP_VOLUME_MAX_CHARS } from './book-rollup.js';

const PROMPT_SNIPPET_CHARS = 12_000;

function toPositiveInt(value, fallback) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const rounded = Math.floor(value);
  return rounded > 0 ? rounded : fallback;
}

/**
 * @param {{
 *   bookTitle?: unknown,
 *   volumeLabel?: unknown,
 *   lines?: string[],
 *   maxChars?: number,
 * }} [params]
 */
export function buildBookRollupPrompt(params = {}) {
  const volumeLabel =
    typeof params.volumeLabel === 'string' && params.volumeLabel.trim() !== ''
      ? params.volumeLabel.trim()
      : '';
  const defaultMax = volumeLabel === '' ? ROLLUP_BOOK_MAX_CHARS : ROLLUP_VOLUME_MAX_CHARS;
  const maxChars = toPositiveInt(params.maxChars, defaultMax);
  const title = typeof params.bookTitle === 'string' && params.bookTitle.trim() !== ''
    ? params.bookTitle.trim()
    : '（未命名作品）';
  const lines = Array.isArray(params.lines) ? params.lines.filter((line) => typeof line === 'string') : [];
  let excerpt = lines.join('\n');
  if (excerpt.length > PROMPT_SNIPPET_CHARS) {
    excerpt = `${excerpt.slice(0, PROMPT_SNIPPET_CHARS)}\n（章节提要已截断）`;
  }

  const scopeLine =
    volumeLabel === ''
      ? '你是中文长篇小说的剧情编辑，负责把多章提要压缩成一条「全书脉络」摘要。'
      : `你是中文长篇小说的剧情编辑，负责把本卷各章提要压缩成一条「${volumeLabel}」卷脉络摘要。`;
  const askLine =
    volumeLabel === ''
      ? `请压缩为不超过 ${maxChars} 字的一段「全书脉络」，只输出正文。`
      : `请压缩为不超过 ${maxChars} 字的一段「${volumeLabel}」卷脉络，只输出正文。`;

  const system = [
    scopeLine,
    '硬性要求：',
    `1. 只输出一段简体中文，不超过 ${maxChars} 字。`,
    '2. 按时间顺序概括主线与关键转折，点出主要人物关系变化。',
    '3. 不分点、不加标题前缀、不使用 Markdown。',
    '4. 不编造提要中没有的情节。',
  ].join('\n');

  const user = [
    `【书名】${title}`,
    volumeLabel === '' ? null : `【卷名】${volumeLabel}`,
    `【各章提要】\n${excerpt === '' ? '（暂无章节提要）' : excerpt}`,
    askLine,
  ]
    .filter((line) => line !== null)
    .join('\n\n');

  return { system, user, maxChars };
}