/**
 * 整本书 Markdown 包（多文件结构 + 可选 ZIP 打包）的纯函数实现。
 *
 * - 无数据库 / 文件系统依赖，便于单测直接引入；
 * - 多文件结构：`README.md`（书目信息 + 章节索引 + 可选附录链接）、
 *   每章一个独立 `.md`（正文直接复用 buildChapterExport(chapter, 'md').body，
 *   因此与单章导出逐字节同口径：`# 标题`、`> 卷：卷名`、CRLF 归一为 LF、单个换行结尾）；
 * - 按卷分目录：有卷的章节连续成组时放进 `volumes/<卷序>/<全局章序>.md`，
 *   未分卷章节放进 `chapters/<全局章序>.md`（路径一律 ASCII，兼容 zip-store 的 ASCII 条目名）；
 * - 可选附录（outline / bible）与整书 md 同口径：条目文本复用 outlineEntryLines / bibleEntryLines，
 *   输出为独立的 `appendix-outline.md` / `appendix-bible.md`（`## 附录：大纲` + `- 条目`），
 *   README 的「附录」小节给出链接；未勾选时不生成附录文件；
 * - ZIP 打包复用仓库已有 src/lib/zip-store.js 的 buildZip（无第三方依赖）。
 */

import { countWords } from './wordcount.js';
import { buildZip } from './zip-store.js';
import { buildChapterExport } from './chapter-export.js';
import { escapeMarkdownBody, outlineEntryLines, bibleEntryLines } from './book-export.js';

/** ZIP 包的 MIME type。 */
export const BUNDLE_CONTENT_TYPE = 'application/zip';

/** 包内索引文件名。 */
export const BUNDLE_README = 'README.md';

/** 未分卷章节的目录名。 */
export const BUNDLE_CHAPTER_DIR = 'chapters';

/** 有卷章节的目录名（子目录为卷序）。 */
export const BUNDLE_VOLUME_DIR = 'volumes';

/** 大纲附录文件名。 */
export const BUNDLE_OUTLINE_FILE = 'appendix-outline.md';

/** 设定集附录文件名。 */
export const BUNDLE_BIBLE_FILE = 'appendix-bible.md';

/** 文件名非法字符：路径分隔符、Windows 保留字符、控制字符与空白，连续命中合并为一个 '-'。 */
const ILLEGAL_FILENAME_RE = /[\u0000-\u001f\u007f\\/:*?"<>|\s]+/gu;

/** 文件名首尾的 '-' 与 '.' 一律去掉。 */
const EDGE_DOTS_DASHES_RE = /^[-.]+|[-.]+$/gu;

/** 文本字段：非字符串按空串处理。 */
function text(value) {
  return typeof value === 'string' ? value : '';
}

/** 标题字段：空白时给出兜底文案。 */
function titleOr(value, fallback) {
  const raw = text(value).trim();
  return raw === '' ? fallback : raw;
}

/** 行内文本：换行与连续空白压成单个空格。 */
function inlineText(value) {
  return text(value).replace(/\s+/gu, ' ').trim();
}

/** 章节序号：优先取 seq，非法时按下标 + 1 兜底（与 book-export 同口径）。 */
function chapterSeq(value, index) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return index + 1;
}

/** 左补零到固定位数（超出位数不截断）。 */
function pad(value, width) {
  return String(value).padStart(width, '0');
}

/** 下载文件名主干：剔除路径分隔符等非法字符，空标题兜底 `book`。 */
function bundleFilenameBase(book) {
  const source = book !== null && typeof book === 'object' ? book : {};
  const cleaned = text(source.title)
    .replace(ILLEGAL_FILENAME_RE, '-')
    .replace(EDGE_DOTS_DASHES_RE, '');
  return cleaned === '' ? 'book' : cleaned;
}

/** 纯 ASCII 兜底文件名（正文非 ASCII 换 '-'，清空时主干退回 `book`），用于 filename="..."。 */
function asciiBundleFilename(base) {
  const ascii = base
    .replace(/[^0-9A-Za-z._-]+/gu, '-')
    .replace(/-+/gu, '-')
    .replace(EDGE_DOTS_DASHES_RE, '');
  return `${ascii === '' ? 'book' : ascii}-md.zip`;
}

/**
 * 附录文件内容：标题 + 空行 + 一行一条（`- ` 前缀，与整书 md 附录块同口径）。
 * @param {string} heading
 * @param {string[]} lines
 * @returns {string}
 */
function appendixFileContent(heading, lines) {
  return [heading, '', ...lines.map((line) => `- ${line}`)].join('\n').trimEnd() + '\n';
}

/**
 * 生成整本书 Markdown 包的多文件列表。
 *
 * @param {{ book?: unknown, chapters?: unknown, outlines?: unknown, bible?: unknown }} input
 * @param {{ includeOutline?: boolean, includeBible?: boolean }} [options]
 * @returns {{ files: { name: string, content: string }[], chapterCount: number, wordCount: number }}
 */
export function buildBookMdBundle(input, options) {
  const payload = input !== null && typeof input === 'object' ? input : {};
  const source =
    payload.book !== null && typeof payload.book === 'object' ? payload.book : {};
  const list = Array.isArray(payload.chapters) ? payload.chapters : [];
  const settings = options !== null && typeof options === 'object' ? options : {};
  const includeOutline = settings.includeOutline === true;
  const includeBible = settings.includeBible === true;
  const title = titleOr(source.title, '未命名');

  /** @type {{ name: string, content: string }[]} */
  const chapterFiles = [];
  /** @type {{ volume: string, label: string, name: string }[]} */
  const chapterMetas = [];
  let wordCount = 0;
  let volumeRuns = 0;
  let previousVolume = '';

  list.forEach((chapter, index) => {
    const row = chapter !== null && typeof chapter === 'object' ? chapter : {};
    wordCount += countWords(row.content);
    const volume = inlineText(row.volume);
    // 与整书 md / EPUB 同口径：卷变化（有卷且与上一章不同）时开启新的一组卷目录。
    if (volume !== '' && volume !== previousVolume) volumeRuns += 1;
    previousVolume = volume;
    const ordinal = pad(index + 1, 3);
    const name =
      volume === ''
        ? `${BUNDLE_CHAPTER_DIR}/${ordinal}.md`
        : `${BUNDLE_VOLUME_DIR}/${pad(volumeRuns, 2)}/${ordinal}.md`;
    chapterFiles.push({ name, content: buildChapterExport(row, 'md').body });
    chapterMetas.push({
      volume,
      label: `第 ${chapterSeq(row.seq, index)} 章 ${titleOr(row.title, '未命名')}`,
      name,
    });
  });

  // —— README.md：书目头（与整书 md 同口径）+ 统计 + 章节索引 + 附录链接 ——
  const header = [`# ${title}`];
  const genre = text(source.genre).trim();
  const summary = text(source.summary).trim();
  if (genre !== '') header.push(`> 类型：${genre}`);
  if (summary !== '') header.push(`> 简介：${summary}`);

  const stats = `共 ${list.length} 章，总字数 ${wordCount} 字。`;
  const toc = ['## 目录', ''];
  if (chapterMetas.length === 0) {
    toc.push('（暂无章节）');
  } else {
    let tocVolume = '';
    let started = false;
    for (const meta of chapterMetas) {
      if (meta.volume !== '' && meta.volume !== tocVolume) {
        if (started) toc.push('');
        toc.push(`### ${escapeMarkdownBody(meta.volume)}`, '');
      }
      tocVolume = meta.volume;
      started = true;
      toc.push(`- [${meta.label}](${meta.name})`);
    }
  }

  /** @type {{ name: string, content: string }[]} */
  const appendixFiles = [];
  /** @type {string[]} */
  const appendixLinks = [];
  if (includeOutline) {
    appendixFiles.push({
      name: BUNDLE_OUTLINE_FILE,
      content: appendixFileContent('## 附录：大纲', outlineEntryLines(payload.outlines)),
    });
    appendixLinks.push(`- [附录：大纲](${BUNDLE_OUTLINE_FILE})`);
  }
  if (includeBible) {
    appendixFiles.push({
      name: BUNDLE_BIBLE_FILE,
      content: appendixFileContent('## 附录：设定集', bibleEntryLines(payload.bible)),
    });
    appendixLinks.push(`- [附录：设定集](${BUNDLE_BIBLE_FILE})`);
  }

  /** @type {string[]} */
  const readmeBlocks = [header.join('\n'), stats, toc.join('\n')];
  if (appendixLinks.length > 0) {
    readmeBlocks.push(['## 附录', '', ...appendixLinks].join('\n'));
  }
  const readme = `${readmeBlocks.join('\n\n').trimEnd()}\n`;

  return {
    files: [{ name: BUNDLE_README, content: readme }, ...chapterFiles, ...appendixFiles],
    chapterCount: list.length,
    wordCount,
  };
}

/**
 * 生成整本书 Markdown 包的 ZIP 字节（复用 zip-store.buildZip）。
 *
 * @param {{ book?: unknown, chapters?: unknown, outlines?: unknown, bible?: unknown }} input
 * @param {{ includeOutline?: boolean, includeBible?: boolean }} [options]
 * @returns {{ buffer: Buffer, contentType: string, filename: string, asciiFilename: string,
 *   fileCount: number, chapterCount: number, wordCount: number }}
 */
export function buildBookMdBundleZip(input, options) {
  const payload = input !== null && typeof input === 'object' ? input : {};
  const source =
    payload.book !== null && typeof payload.book === 'object' ? payload.book : {};
  const bundle = buildBookMdBundle(payload, options);
  const base = bundleFilenameBase(source);
  const buffer = buildZip(
    bundle.files.map((file) => ({ name: file.name, data: file.content })),
  );
  return {
    buffer,
    contentType: BUNDLE_CONTENT_TYPE,
    filename: encodeURIComponent(`${base}-md.zip`),
    asciiFilename: asciiBundleFilename(base),
    fileCount: bundle.files.length,
    chapterCount: bundle.chapterCount,
    wordCount: bundle.wordCount,
  };
}
