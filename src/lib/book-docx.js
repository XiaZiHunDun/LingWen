/**
 * 整本书导出 Word（.docx）的纯函数实现（无数据库依赖、无文件系统依赖）。
 *
 * 环境里没有 jszip / docx 等依赖，这里用 Node 内置能力手写「最小合法 OOXML」：
 * - ZIP 采用 stored（method=0，不压缩）写法：local file header + central directory + EOCD，
 *   时间/日期固定为 0（DOS 时间不可用时的确定性写法），文件名保持 ASCII，多字节整数一律小端。
 * - 三个条目顺序固定：`[Content_Types].xml`、`_rels/.rels`、`word/document.xml`。
 *
 * 口径与 book-export.js 保持一致：字数用 wordcount.countWords 逐章累加，
 * 章节 seq 非法时按下标 + 1 兜底，标题为空用「未命名」。
 */

import { countWords } from './wordcount.js';

/** docx 的 MIME type。 */
export const DOCX_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** XML 命名空间：WordprocessingML。 */
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** 非法 XML 字符：\u0000-\u0008、\u000B、\u000C、\u000E-\u001F（保留 \t \n \r 之外全删）。 */
const ILLEGAL_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/gu;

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
 * 章节序号：优先取 seq，非法（缺失 / 非数字 / NaN / Infinity）时按数组下标 + 1 兜底。
 * @param {unknown} value
 * @param {number} index 章节在数组中的下标
 * @returns {number}
 */
function chapterSeq(value, index) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return index + 1;
}

/**
 * XML 转义：先剔除非法控制字符，再转义 & < > " '（& 必须最先转义）。
 * @param {unknown} value
 * @returns {string}
 */
export function escapeXmlText(value) {
  return text(value)
    .replace(ILLEGAL_XML_CHARS, '')
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&apos;');
}

// ZIP（stored 写入 + CRC32）抽到 src/lib/zip-store.js，docx / epub 共用同一实现；
// crc32 仍从本模块对外导出（既有单测的导入路径不变）。
import { buildStoredZip } from './zip-store.js';

export { crc32 } from './zip-store.js';

/**
 * 一个文本 run。sz 单位为半磅（44 → 22 磅）。
 * @param {string} value 已转义或未转义的纯文本
 * @param {{ bold?: boolean, size?: number }} [options]
 * @returns {string}
 */
function run(value, options = {}) {
  /** @type {string[]} */
  const props = [];
  if (options.bold === true) props.push('<w:b/>');
  if (typeof options.size === 'number' && options.size > 0) {
    props.push(`<w:sz w:val="${options.size}"/><w:szCs w:val="${options.size}"/>`);
  }
  const rPr = props.length > 0 ? `<w:rPr>${props.join('')}</w:rPr>` : '';
  return `<w:r>${rPr}<w:t xml:space="preserve">${escapeXmlText(value)}</w:t></w:r>`;
}

/**
 * 一个段落。
 * @param {string} value 纯文本（内部会转义）
 * @param {{ bold?: boolean, size?: number }} [options]
 * @returns {string}
 */
function paragraph(value, options = {}) {
  if (value === '') return '<w:p/>';
  return `<w:p>${run(value, options)}</w:p>`;
}

/** A4 纸张（11906 × 16838 twips）+ 四边 1440 twips 页边距。 */
const SECT_PR =
  '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>' +
  '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"' +
  ' w:header="851" w:footer="992" w:gutter="0"/></w:sectPr>';

// 附录条目文本与 book-export（MD / TXT）共用同一口径，避免三种格式各写一份。
import { outlineEntryLines, bibleEntryLines } from './book-export.js';

/**
 * 生成 word/document.xml。
 * @param {{ book?: unknown, chapters?: unknown, outlines?: unknown, bible?: unknown }} input
 * @param {{ includeOutline?: boolean, includeBible?: boolean }} [options]
 * @returns {{ xml: string, chapterCount: number, wordCount: number }}
 */
function buildDocumentXml({ book, chapters, outlines, bible } = {}, options = {}) {
  const source = book !== null && typeof book === 'object' ? book : {};
  const list = Array.isArray(chapters) ? chapters : [];
  const settings = options !== null && typeof options === 'object' ? options : {};
  /** @type {string[]} */
  const body = [];

  body.push(paragraph(titleOr(source.title, '未命名'), { bold: true, size: 44 }));

  const genre = text(source.genre).trim();
  if (genre !== '') body.push(paragraph(`类型：${genre}`));
  const summary = text(source.summary).trim();
  if (summary !== '') body.push(paragraph(`简介：${summary}`));

  let wordCount = 0;
  // 上一章归一后的卷名（换行 / 连续空白压成单个空格；空串表示无卷）。
  let previousVolume = '';
  list.forEach((chapter, index) => {
    const row = chapter !== null && typeof chapter === 'object' ? chapter : {};
    wordCount += countWords(row.content);
    const seq = chapterSeq(row.seq, index);
    const volume = typeof row.volume === 'string' ? row.volume.replace(/\s+/gu, ' ').trim() : '';
    // 有卷且与上一章不同 → 在章标题前插入卷标题段落（无卷时 document.xml 与旧版逐字节一致）。
    if (volume !== '' && volume !== previousVolume) {
      body.push(paragraph(volume, { bold: true, size: 36 }));
    }
    previousVolume = volume;
    body.push(paragraph(`第 ${seq} 章 ${titleOr(row.title, '未命名')}`, { bold: true, size: 32 }));

    // 正文按 \n 拆行，一行一段；空行也输出空段落。
    const lines = text(row.content).replace(/\r\n/gu, '\n').split('\n');
    for (const line of lines) body.push(paragraph(line));
  });

  // 可选附录：正文各章之后、统计段之前（标题加粗 sz 32，条目为普通段落）。
  if (settings.includeOutline === true) {
    body.push(paragraph('附录：大纲', { bold: true, size: 32 }));
    for (const line of outlineEntryLines(outlines)) body.push(paragraph(line));
  }
  if (settings.includeBible === true) {
    body.push(paragraph('附录：设定集', { bold: true, size: 32 }));
    for (const line of bibleEntryLines(bible)) body.push(paragraph(line));
  }

  body.push(paragraph(`共 ${list.length} 章，总字数 ${wordCount} 字。`));

  const xml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    `<w:document xmlns:w="${W_NS}"><w:body>${body.join('')}${SECT_PR}</w:body></w:document>`;

  return { xml, chapterCount: list.length, wordCount };
}

/** `[Content_Types].xml`：Default rels + xml，Override 指向 document.xml。 */
const CONTENT_TYPES_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Override PartName="/word/document.xml" ContentType="' +
  DOCX_CONTENT_TYPE +
  '.main+xml"/></Types>';

/** `_rels/.rels`：唯一关系 rId1 → word/document.xml。 */
const ROOT_RELS_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" ' +
  'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" ' +
  'Target="word/document.xml"/></Relationships>';

/**
 * 生成整本书的 .docx（纯内存，不读写数据库 / 文件系统）。
 *
 * @param {{ book?: unknown, chapters?: unknown, outlines?: unknown, bible?: unknown }} [input]
 * @param {{ includeOutline?: boolean, includeBible?: boolean }} [options]
 *   仅在显式传 true 时输出对应附录（默认 false，输出与旧版完全一致）
 * @returns {{ buffer: Buffer, filename: string, contentType: string,
 *   chapterCount: number, wordCount: number }}
 */
export function buildBookDocx({ book, chapters, outlines, bible } = {}, options = {}) {
  const source = book !== null && typeof book === 'object' ? book : {};
  const { xml, chapterCount, wordCount } = buildDocumentXml(
    { book: source, chapters, outlines, bible },
    options,
  );
  const title = titleOr(source.title, '未命名');

  const buffer = buildStoredZip([
    { name: '[Content_Types].xml', data: CONTENT_TYPES_XML },
    { name: '_rels/.rels', data: ROOT_RELS_XML },
    { name: 'word/document.xml', data: xml },
  ]);

  return {
    buffer,
    filename: encodeURIComponent(`${title}.docx`),
    contentType: DOCX_CONTENT_TYPE,
    chapterCount,
    wordCount,
  };
}
