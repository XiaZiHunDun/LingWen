/**
 * 单章导出的纯函数实现。
 *
 * 语义与整书导出（src/lib/book-export.js）保持同一风格与 format 口径：
 * format 只接受 'txt'，其它值（含 undefined / null / 大小写不符）一律按 'md' 处理。
 * 卷名规范化沿用 volume-match.js 的 toVolumeValue（只剥首尾不可见空白，空 = 无卷）。
 * 本文件不依赖数据库、不产生副作用，便于单元测试直接引入。
 */

import { toVolumeValue } from './volume-match.js';

/** 支持的导出格式。 */
export const CHAPTER_EXPORT_FORMATS = ['md', 'txt'];

/** 章节标题为空时，Markdown 标题行的兜底文案。 */
const FALLBACK_TITLE = '未命名';

/** 章节标题为空（或清洗后为空）时的兜底文件名主干。 */
export const CHAPTER_FILENAME_FALLBACK = '未命名章节';

/** 文件名非法字符：路径分隔符、Windows 保留字符、控制字符与空白，连续命中合并为一个 '-'。 */
const ILLEGAL_FILENAME_RE = /[\u0000-\u001f\u007f\\/:*?"<>|\s]+/gu;

/** 文件名首尾的 '-' 与 '.'（隐藏文件 / 相对路径语义）一律去掉。 */
const EDGE_DOTS_DASHES_RE = /^[-.]+|[-.]+$/gu;

/**
 * 文本字段：非字符串按空串处理。
 * @param {unknown} value
 * @returns {string}
 */
function text(value) {
  return typeof value === 'string' ? value : '';
}

/**
 * 标题字段：空串（或全空白）时给出兜底文案。
 * @param {unknown} value
 * @param {string} fallback
 * @returns {string}
 */
function titleOr(value, fallback) {
  const raw = text(value).trim();
  return raw === '' ? fallback : raw;
}

/**
 * 规范化 format：只认 'txt'，其余一律 'md'（与整书导出同口径）。
 * @param {unknown} format
 * @returns {'md' | 'txt'}
 */
function normalizeFormat(format) {
  return format === 'txt' ? 'txt' : 'md';
}

/**
 * 文件名主干清洗：剔除路径分隔符与其它文件名非法字符（统一换成 '-'），
 * 去掉首尾的 '-' / '.'；标题为空（或清洗后为空）时兜底「未命名章节」。
 *
 * @param {unknown} value 章节标题
 * @returns {string} 可安全拼进下载文件名的片段（未做 URI 编码）
 */
export function chapterFilenamePart(value) {
  const cleaned = text(value)
    .replace(ILLEGAL_FILENAME_RE, '-')
    .replace(EDGE_DOTS_DASHES_RE, '');
  return cleaned === '' ? CHAPTER_FILENAME_FALLBACK : cleaned;
}

/**
 * 安全下载文件名：`<章节标题>.<扩展名>`（形如 `风起.md`，未做 URI 编码）。
 * @param {unknown} chapter 章节记录（只用 title 字段）
 * @param {unknown} [format] 'md' 或 'txt'，其它值按 'md' 处理
 * @returns {string} 例如 `风起.md` / `第一章-启程.md` / `未命名章节.md`
 */
export function chapterExportFilename(chapter, format) {
  const source = chapter !== null && typeof chapter === 'object' ? chapter : {};
  return `${chapterFilenamePart(source.title)}.${normalizeFormat(format)}`;
}

/**
 * ASCII 兜底文件名：把主干里的非 ASCII 字符换成 '-'（连续合并为单个 '-'、去掉首尾 '-' / '.'），
 * 主干被清空时退回 `chapter`，扩展名不变。用于 Content-Disposition 的 filename="..."。
 * @param {string} filename 已经过 chapterFilenamePart 清洗的文件名
 * @returns {string} 纯 ASCII 文件名，例如 `chapter.md`
 */
function asciiFilename(filename) {
  const dot = filename.lastIndexOf('.');
  const base = dot === -1 ? filename : filename.slice(0, dot);
  const ext = dot === -1 ? '' : filename.slice(dot);
  const ascii = base
    .replace(/[^0-9A-Za-z._-]+/gu, '-')
    .replace(/-+/gu, '-')
    .replace(EDGE_DOTS_DASHES_RE, '');
  return `${ascii === '' ? 'chapter' : ascii}${ext}`;
}

/**
 * 生成单章导出内容。
 *
 * - md：首行 `# 标题`；有卷名时下一块为 `> 卷：卷名`；再空一行接正文；
 *   contentType 为 text/markdown; charset=utf-8
 * - txt：首行 `标题`；有卷名时下一块为 `卷：卷名`；再空一行接正文；
 *   contentType 为 text/plain; charset=utf-8
 * - 卷名缺失 / 非字符串 / 纯空白时不输出卷信息行
 * - 正文为空 / 缺失（或纯空白）时只输出标题（与卷信息）行，不报错
 * - filename 经过 encodeURIComponent，可直接放进 Content-Disposition 的 filename*=UTF-8''；
 *   asciiFilename 为纯 ASCII 兜底，放进同一响应头的 filename="..."
 *
 * @param {unknown} chapter 章节记录（使用 title / volume / content 三个字段）
 * @param {unknown} [format] 'md' 或 'txt'，其它值按 'md' 处理
 * @returns {{ body: string, contentType: string, filename: string, asciiFilename: string }}
 */
export function buildChapterExport(chapter, format) {
  const source = chapter !== null && typeof chapter === 'object' ? chapter : {};
  const normalizedFormat = normalizeFormat(format);
  const isMd = normalizedFormat === 'md';
  const title = titleOr(source.title, FALLBACK_TITLE);
  // 卷名走 volume-match 同口径规范化；'' 表示未分卷（缺失 / 非字符串 / 纯空白）。
  const volume = toVolumeValue(source.volume) ?? '';
  const content = text(source.content).replace(/\r\n?/gu, '\n');

  /** @type {string[]} */
  const lines = [isMd ? `# ${title}` : title];
  if (volume !== '') {
    lines.push('', isMd ? `> 卷：${volume}` : `卷：${volume}`);
  }
  if (content.trim() !== '') {
    // 标题（与卷信息）块之后空一行再接正文。
    lines.push('', content);
  }

  const filename = chapterExportFilename(source, normalizedFormat);

  return {
    body: lines.join('\n').trimEnd() + '\n',
    contentType: isMd ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8',
    filename: encodeURIComponent(filename),
    asciiFilename: asciiFilename(filename),
  };
}
