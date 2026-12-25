/**
 * EPUB 卷扉页（`epub:type="titlepage"`）纯函数：卷简介查找 + 扉页 XHTML 片段拼装。
 *
 * 与 book-epub.js 的分工：本模块只产出「body 内部 HTML 片段」，
 * 外层 XHTML 骨架仍由 book-epub.js 的 xhtmlDocument 拼装（与章节 / 附录文档同一口径）。
 *
 * 卷名匹配口径与批量设卷 / 整卷改名 / 合并卷一致：走 volume-match.js 的 volumeMatchKey
 * （只剥首尾不可见空白，不压缩中间空白、不改大小写），因此 volumes 实体行里
 * `matchKey`（repo 行映射后的 camelCase）与 `match_key`（原始列名）都能命中。
 * 简介 trim 后为空视为「无简介」→ null，卷扉页退化为只输出 `<h1>卷名</h1>`。
 */

import { escapeXmlText } from './book-docx.js';
import { volumeMatchKey } from './volume-match.js';

/**
 * 文本字段：非字符串按空串处理。
 * @param {unknown} value
 * @returns {string}
 */
function text(value) {
  return typeof value === 'string' ? value : '';
}

/**
 * 取 volumes 实体行的匹配键：兼容 `matchKey`（camelCase，volume-entity.js 行映射后）
 * 与 `match_key`（原始列名）；非对象行 / 非字符串键 → ''（= 无卷，不参与匹配）。
 * @param {unknown} row
 * @returns {string}
 */
function rowMatchKey(row) {
  if (row === null || typeof row !== 'object') return '';
  const source = /** @type {Record<string, unknown>} */ (row);
  const raw = source.matchKey !== undefined && source.matchKey !== null
    ? source.matchKey
    : source.match_key;
  return volumeMatchKey(raw);
}

/**
 * 按卷名在 volumes 实体行里找卷简介。
 *
 * 匹配：`volumeMatchKey(volumeName)` 与行上的 match_key（或 matchKey）严格相等；
 * 卷名为空（无卷 / 非字符串）时直接返回 null，永不命中。
 * 简介：命中行的 `summary` 为字符串且 trim 后非空时返回该文本（原样返回，不做改写）；
 * 否则视为无简介，返回 null（继续扫描后续重复行，正常情况下每卷只有一行）。
 *
 * @param {unknown} volumeName 卷名（章节的 volume / 卷文档标题）
 * @param {unknown} volumesRows volumes 实体行数组（`[{ title, matchKey, summary }]`）
 * @returns {string | null} 简介文本；无简介 → null
 */
export function lookupVolumeSummary(volumeName, volumesRows) {
  const key = volumeMatchKey(volumeName);
  if (key === '') return null;
  const rows = Array.isArray(volumesRows) ? volumesRows : [];
  for (const row of rows) {
    if (rowMatchKey(row) !== key) continue;
    const source = /** @type {Record<string, unknown>} */ (row);
    const summary = text(source.summary);
    if (summary.trim() === '') continue;
    return summary;
  }
  return null;
}

/**
 * 卷扉页简介段落：先按 XML 文本口径转义（剔除非法控制字符 + 转义 & < > " '），
 * 再按空行（一个及以上只含空白的行）切块，每块 trim 后为空则丢弃，输出 `<p>…</p>`。
 *
 * @param {unknown} volumeSummary 简介文本
 * @returns {string[]} 形如 `<p>…</p>` 的片段数组（无内容时为空数组）
 */
function summaryParagraphs(volumeSummary) {
  const escaped = escapeXmlText(text(volumeSummary).replace(/\r\n?/gu, '\n'));
  return escaped
    .split(/\n(?:[^\S\n]*\n)+/u)
    .map((block) => block.trim())
    .filter((block) => block !== '')
    .map((block) => `<p>${block}</p>`);
}

/**
 * 卷扉页的 XHTML 片段（直接作为 xhtmlDocument 的 body 传入）。
 *
 * 结构：`<section epub:type="titlepage">` + `<h1>卷名</h1>`
 * +（可选）书名副标题 `<p>书名</p>` +（可选）简介段落（空行分段，每段一个 `<p>`）。
 * 卷名 / 书名 / 简介一律先转义；简介按空行分段（单行内换行保持在同一个 `<p>` 内）。
 *
 * @param {{ volumeTitle?: unknown, volumeSummary?: unknown, bookTitle?: unknown } | null} [input]
 * @returns {string} XHTML 片段（含 titlepage 容器）
 */
export function buildVolumeTitlePageHtml(input = {}) {
  const source = input !== null && typeof input === 'object' ? input : {};
  const volumeTitle = text(source.volumeTitle).trim();
  const bookTitle = text(source.bookTitle).trim();
  const paragraphs = summaryParagraphs(source.volumeSummary);

  /** @type {string[]} */
  const parts = [`<h1>${escapeXmlText(volumeTitle)}</h1>`];
  if (bookTitle !== '') parts.push(`<p>${escapeXmlText(bookTitle)}</p>`);
  parts.push(...paragraphs);

  return `<section epub:type="titlepage">${parts.join('')}</section>`;
}
