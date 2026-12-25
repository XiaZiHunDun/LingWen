/**
 * EPUB 卷封面纯函数：封面 media type 判定、卷扉页封面 `<img>` 标签、扉页 HTML 注入。
 *
 * 与 book-epub.js 的分工：本模块只产出「纯字符串」，不读文件系统、不碰数据库、
 * 不改动 zip 条目表；外层 EPUB 骨架（manifest / spine / 图片条目）仍由 book-epub.js 负责。
 * 因此这里的三个函数都是可独立单测的纯函数。
 *
 * 标签口径与 book-epub.js 的 xhtmlDocument 一致：XHTML 自闭合写法（`<img .../>`），
 * 所有插入到属性里的文本都先走 book-docx.js 的 escapeXmlText（剔除非法 XML 控制字符，
 * 再转义 `& < > " '`），因此 `"` `&` `<` 等字符不会破坏属性边界。
 */

import { escapeXmlText } from './book-docx.js';

/**
 * 扩展名 → media type 映射表（键为小写扩展名，含点）。
 *
 * 只收录 EPUB 3 core media types 里的四种位图格式；未收录的扩展名（含 `.svg` / `.bmp` /
 * `.tiff` / 无扩展名等）一律落到 UNKNOWN_MEDIA_TYPE（application/octet-stream），
 * 由调用方决定是否继续打包——本模块不做格式嗅探，也不抛错。
 */
const MEDIA_TYPES = new Map([
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
]);

/** 未知 / 缺失扩展名的兜底 media type（明确的「非图片」声明，便于调用方过滤）。 */
const UNKNOWN_MEDIA_TYPE = 'application/octet-stream';

/**
 * 文本字段：非字符串按空串处理。
 * @param {unknown} value
 * @returns {string}
 */
function text(value) {
  return typeof value === 'string' ? value : '';
}

/**
 * 取相对路径的扩展名（含点，小写）：先剥掉 query / hash，再只看最后一个路径段的最后一个点。
 * 无扩展名（或点在路径开头，如 `.gitignore`）→ ''。
 * @param {unknown} relativePath
 * @returns {string}
 */
function extensionOf(relativePath) {
  const cleaned = text(relativePath).replace(/[?#][\s\S]*$/u, '');
  const base = cleaned.slice(cleaned.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return base.slice(dot).toLowerCase();
}

/**
 * 按扩展名判定图片 media type。
 *
 * 大小写不敏感（`.JPG` / `.PNG` 同样命中）；路径里的目录名含点不影响判定
 * （只看最后一段的文件名）；带 query / hash 的路径先剥掉再判定。
 * 未知扩展名 / 无扩展名 / 非字符串 → 'application/octet-stream'（见 MEDIA_TYPES 注释）。
 *
 * @param {unknown} relativePath 相对路径（如 `volumes/vol-1/cover.png`）
 * @returns {string} media type
 */
export function coverMediaTypeFromPath(relativePath) {
  return MEDIA_TYPES.get(extensionOf(relativePath)) ?? UNKNOWN_MEDIA_TYPE;
}

/**
 * 卷扉页封面 `<img>` 标签（XHTML 自闭合，直接插入 body 片段）。
 *
 * `src` 用传入的 href 原样（仅转义）；`alt` 用卷标题（转义后可能为空串）。
 * 两者都先剔除非法 XML 控制字符再转义 `& < > " '`。
 *
 * @param {unknown} href 封面图片相对 href（如 `volumes/vol-1/cover.jpg`）
 * @param {unknown} volumeTitle 卷标题（作为 alt 文本）
 * @returns {string} 形如 `<img src="…" alt="…"/>`
 */
export function buildVolumeCoverImgTag(href, volumeTitle) {
  const src = escapeXmlText(text(href));
  const alt = escapeXmlText(text(volumeTitle));
  return `<img src="${src}" alt="${alt}"/>`;
}

/**
 * 用「已转义的 alt / src」直接拼 `<img>`（供 enrichVolumeTitlePageHtml 复用，
 * 避免把已转义的 `<h1>` 内文再转义一次）。
 * @param {string} escapedSrc
 * @param {string} escapedAlt
 * @returns {string}
 */
function imgTagFromEscaped(escapedSrc, escapedAlt) {
  return `<img src="${escapedSrc}" alt="${escapedAlt}"/>`;
}

/**
 * 把封面 `<img>` 注入卷扉页 HTML 片段（在 `<h1>` 之前）。
 *
 * - `coverHref` 非字符串 / 空串 / 只含空白 / null / undefined → **原样返回** `titlePageHtml`
 *   （不新增任何空白、不改动原字符串，保证「无封面」路径与旧输出逐字节一致）。
 * - 否则插入封面标签：锚点为第一个 `<h1 …>` 的开始位置；alt 文本按以下优先级取：
 *   1. 传入的 `volumeTitle`（非空白字符串）→ 正常转义；
 *   2. 否则取第一个 `<h1>` 的内文原样（该内文已由 buildVolumeTitlePageHtml 转义过，
 *      这里不再二次转义）；
 *   3. 都没有 → 空 alt。
 * - 片段里没有 `<h1>` 时退化为插在第一个 `<section …>` 开标签之后；连 `<section>` 也没有则前置。
 *
 * @param {unknown} titlePageHtml 卷扉页 XHTML 片段（buildVolumeTitlePageHtml 的输出）
 * @param {unknown} coverHref 封面图片相对 href；空值表示「本卷无封面」
 * @param {unknown} [volumeTitle] 可选卷标题（用于 alt；缺省从 `<h1>` 内文取）
 * @returns {string} 注入封面后的片段；`coverHref` 为空时原样返回
 */
export function enrichVolumeTitlePageHtml(titlePageHtml, coverHref, volumeTitle) {
  const html = text(titlePageHtml);
  const href = typeof coverHref === 'string' ? coverHref.trim() : '';
  if (href === '') return html;

  const escapedSrc = escapeXmlText(href);
  const heading = /<h1(?:\s[^>]*)?>([\s\S]*?)<\/h1>/u.exec(html);
  const explicitAlt = text(volumeTitle).trim();
  const escapedAlt = explicitAlt !== ''
    ? escapeXmlText(explicitAlt)
    : (heading !== null ? heading[1] : '');
  const tag = imgTagFromEscaped(escapedSrc, escapedAlt);

  if (heading !== null) {
    return `${html.slice(0, heading.index)}${tag}${html.slice(heading.index)}`;
  }
  const sectionOpen = /<section(?:\s[^>]*)?>/u.exec(html);
  if (sectionOpen !== null) {
    const at = sectionOpen.index + sectionOpen[0].length;
    return `${html.slice(0, at)}${tag}${html.slice(at)}`;
  }
  return `${tag}${html}`;
}
