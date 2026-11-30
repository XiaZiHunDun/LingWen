/**
 * 整本书导出的纯函数实现（无数据库依赖、无副作用）。
 *
 * 与单章导出（src/lib/chapter-export.js）保持同一风格与 format 口径：
 * format 只接受 'md' / 'txt'，其它值（含 undefined / null / 大小写不符）一律按 'md' 处理。
 * 章节顺序由调用方（repo.getBookExport 的 listChapters）保证为 seq ASC, id ASC。
 *
 * 可选附录（大纲 / 设定集）由 options.includeOutline / options.includeBible 控制，
 * 默认都不输出——不传 options 时的输出与引入附录之前逐字节一致。
 */

import { countWords } from './wordcount.js';
import { parseAliases } from './bible-aliases.js';

/** 支持的导出格式。 */
export const BOOK_EXPORT_FORMATS = ['md', 'txt'];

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
 * 行内文本：非字符串按空串；换行与连续空白压成单个空格，保证「一行一条」。
 * @param {unknown} value
 * @returns {string}
 */
function inlineText(value) {
  return text(value).replace(/\s+/gu, ' ').trim();
}

/**
 * 行内标题：压空白后为空时给出兜底文案。
 * @param {unknown} value
 * @param {string} fallback
 * @returns {string}
 */
function inlineOr(value, fallback) {
  const raw = inlineText(value);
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
 * 规范化 format：只认 'txt'，其余一律 'md'。
 * @param {unknown} format
 * @returns {'md' | 'txt'}
 */
function normalizeFormat(format) {
  return format === 'txt' ? 'txt' : 'md';
}

/**
 * 大纲附录的条目行（不带列表前缀，md / txt / docx 共用同一文本口径）：
 * `第 N 条 标题：摘要`（摘要为空则省略「：摘要」，符号 `：` 后的内容）。
 * 摘要里的换行 / 连续空白压成单个空格；条目按入参顺序；
 * 空列表返回单行「（暂无大纲）」。
 *
 * @param {unknown} outlines 大纲条目数组
 * @returns {string[]} 条目文本行
 */
export function outlineEntryLines(outlines) {
  const list = Array.isArray(outlines) ? outlines : [];
  if (list.length === 0) return ['（暂无大纲）'];
  return list.map((entry, index) => {
    const row = entry !== null && typeof entry === 'object' ? entry : {};
    const seq = chapterSeq(row.seq, index);
    const heading = inlineOr(row.title, '未命名');
    const summary = inlineText(row.summary);
    return `第 ${seq} 条 ${heading}` + (summary === '' ? '' : `：${summary}`);
  });
}

/**
 * 设定集附录的条目行（不带列表前缀，口径同 {@link outlineEntryLines}）：
 * `[分类] 标题（别名：甲、乙）：内容`。
 * 分类为空用「未分类」；别名走 parseAliases，空则不写括号；
 * 内容为空省略「：内容」；空列表返回单行「（暂无设定）」。
 *
 * @param {unknown} bible 设定集条目数组
 * @returns {string[]} 条目文本行
 */
export function bibleEntryLines(bible) {
  const list = Array.isArray(bible) ? bible : [];
  if (list.length === 0) return ['（暂无设定）'];
  return list.map((entry) => {
    const row = entry !== null && typeof entry === 'object' ? entry : {};
    const category = inlineOr(row.category, '未分类');
    const heading = inlineOr(row.title, '未命名');
    const aliases = parseAliases(row.aliases);
    const aliasPart = aliases.length === 0 ? '' : `（别名：${aliases.join('、')}）`;
    const content = inlineText(row.content);
    return `[${category}] ${heading}${aliasPart}` + (content === '' ? '' : `：${content}`);
  });
}

/**
 * 转义单行的「行首」Markdown 活性字符：标题（#）、引用（>）、列表（- + *）、
 * 有序列表（1.）、表格（|）。行首允许前置空白。
 * @param {string} line
 * @returns {string}
 */
function escapeLineStart(line) {
  return line
    .replace(/^(\s*)(#{1,6}|>|\|)/u, '$1\\$2')
    .replace(/^(\s*)([-+*])(\s)/u, '$1\\$2$3')
    .replace(/^(\s*)(\d+)(\.)(\s)/u, '$1$2\\$3$4');
}

/**
 * 判断是否为「围栏代码块」行：去掉前导空白后以 3 个及以上反引号或 3 个及以上 ~ 开头。
 * 例如 ```、```js、~~~、````。
 * @param {string} rest 已去掉行首缩进的剩余内容
 * @returns {boolean}
 */
function isFenceLine(rest) {
  return /^(?:`{3,}|~{3,})/u.test(rest);
}

/**
 * 判断是否为「分割线 / setext 下划线」行：整行去掉空白后，只由 -、=、*、_ 组成，
 * 且满足 Markdown 的结构条件（- 与 = 1 个及以上，* 与 _ 3 个及以上）。
 * 例如 ---、===、***、___、- - -、= = =。
 * @param {string} rest 已去掉行首缩进的剩余内容
 * @returns {boolean}
 */
function isRuleLine(rest) {
  const compact = rest.replace(/\s/gu, '');
  return /^(?:-+|={1,}|\*{3,}|_{3,})$/u.test(compact);
}

/**
 * 把「结构性整行」字面化：围栏代码块、分割线 / setext 下划线。
 *
 * 这些行不是靠行首单个字符生效的（`---`、`===`，```），只在行首加一个反斜杠
 * 并不能完全挡住结构，所以对结构性字符逐个加反斜杠（``` → \`\`\`，
 * `---` → \-\-\-，`- - -` → \- \- \-），渲染结果仍是原文。
 * 行首原有缩进原样保留。
 *
 * @param {string} line 单行（不含换行符）
 * @returns {string}
 */
function escapeStructuralLine(line) {
  const matched = /^(\s*)([\s\S]*)$/u.exec(line);
  if (matched === null) return line;
  const [, indent, rest] = matched;
  if (rest === '') return line;

  if (isFenceLine(rest)) {
    return indent + rest.replace(/[`~]/gu, '\\$&');
  }
  if (isRuleLine(rest)) {
    return indent + rest.replace(/[-=*_]/gu, '\\$&');
  }
  return line;
}

/**
 * 把正文字面化，保证渲染后仍是原文而不是 Markdown 结构。
 *
 * 顺序很重要：先转义反斜杠（\ → \\），再逐行处理结构性整行与行首活性字符，
 * 否则新加出来的反斜杠会被二次转义。
 * 结构性整行必须在行首转义之前判定（否则 `- - -` 会先被行首规则改写成 `\- - -`）。
 *
 * @param {unknown} content 章节正文
 * @returns {string} 转义后的正文（txt 格式不使用本函数）
 */
export function escapeMarkdownBody(content) {
  const source = text(content).replace(/\r\n/gu, '\n');
  if (source === '') return '';
  const escaped = source.split('\\').join('\\\\');
  return escaped
    .split('\n')
    .map((line) => escapeLineStart(escapeStructuralLine(line)))
    .join('\n');
}

/**
 * 生成整书导出内容。
 *
 * - md：首行 `# 书名`（可选 `> 类型：` / `> 简介：` 两行元信息），每章
 *   `## 第 N 章 标题` + 空行 + 转义后的正文；末尾 `---` 分隔的统计段。
 * - txt：纯文本、**不**转义，末尾同样附带统计段。
 * - 空正文只输出标题行。
 * - 可选附录：正文各章之后、统计段之前，依次输出「附录：大纲」「附录：设定集」。
 * - filename 经过 encodeURIComponent，可直接放进 Content-Disposition 的 filename*=UTF-8''
 *
 * @param {{ book?: unknown, chapters?: unknown, outlines?: unknown, bible?: unknown }} input
 *   书籍与章节（章节顺序即输出顺序）、可选的大纲与设定集条目
 * @param {unknown} [format] 'md' 或 'txt'，其它值按 'md' 处理
 * @param {{ includeOutline?: boolean, includeBible?: boolean }} [options]
 *   仅在显式传 true 时输出对应附录（默认 false，输出与旧版逐字节一致）
 * @returns {{ body: string, contentType: string, filename: string,
 *   chapterCount: number, wordCount: number }}
 */
export function buildBookExport({ book, chapters, outlines, bible } = {}, format, options = {}) {
  const source = book !== null && typeof book === 'object' ? book : {};
  const list = Array.isArray(chapters) ? chapters : [];
  const normalizedFormat = normalizeFormat(format);
  const title = titleOr(source.title, '未命名');
  const settings = options !== null && typeof options === 'object' ? options : {};
  const includeOutline = settings.includeOutline === true;
  const includeBible = settings.includeBible === true;

  let wordCount = 0;
  for (const chapter of list) {
    const row = chapter !== null && typeof chapter === 'object' ? chapter : {};
    wordCount += countWords(row.content);
  }

  const stats = `共 ${list.length} 章，总字数 ${wordCount} 字。`;
  /** @type {string[]} */
  const blocks = [];
  const isMd = normalizedFormat === 'md';
  const entryPrefix = isMd ? '- ' : '';

  /**
   * 附录块：标题 + 空行 + 一行一条（md 带 `- ` 前缀，txt 不带）。
   * @param {string} heading
   * @param {string[]} lines
   * @returns {string}
   */
  const appendixBlock = (heading, lines) => [heading, '', ...lines].join('\n');

  if (isMd) {
    const header = [`# ${title}`];
    const genre = text(source.genre).trim();
    const summary = text(source.summary).trim();
    if (genre !== '') header.push(`> 类型：${genre}`);
    if (summary !== '') header.push(`> 简介：${summary}`);
    blocks.push(header.join('\n'));

    // 全书是否任一章有卷：有卷时章节标题由 `##` 降为 `###`，无卷时保持原样（逐字节兼容）。
    const hasAnyVolume = list.some((chapter) => {
      const row = chapter !== null && typeof chapter === 'object' ? chapter : {};
      return inlineText(row.volume) !== '';
    });
    // 上一章归一后的卷名（'' 表示无卷）；卷变化时在章块之前插入卷标题块。
    let previousVolume = '';
    list.forEach((chapter, index) => {
      const row = chapter !== null && typeof chapter === 'object' ? chapter : {};
      const volume = inlineText(row.volume);
      if (volume !== '' && volume !== previousVolume) {
        // 卷名走 escapeMarkdownBody，防止行首 # / - / > 等结构注入。
        blocks.push(`## ${escapeMarkdownBody(volume)}`);
      }
      previousVolume = volume;
      const marker = hasAnyVolume ? '###' : '##';
      const heading = `${marker} 第 ${chapterSeq(row.seq, index)} 章 ${titleOr(row.title, '未命名')}`;
      const content = text(row.content);
      // 正文必须转义，避免正文里的 `# 开头` 被渲染成标题。
      blocks.push(content === '' ? heading : `${heading}\n\n${escapeMarkdownBody(content)}`);
    });

    // 附录在正文各章之后、统计段之前。
    if (includeOutline) {
      blocks.push(
        appendixBlock(
          '## 附录：大纲',
          outlineEntryLines(outlines).map((line) => `${entryPrefix}${line}`),
        ),
      );
    }
    if (includeBible) {
      blocks.push(
        appendixBlock(
          '## 附录：设定集',
          bibleEntryLines(bible).map((line) => `${entryPrefix}${line}`),
        ),
      );
    }

    blocks.push(`---\n\n${stats}`);
  } else {
    blocks.push(title);

    // 卷变化（有卷且与上一章归一后的卷名不同）时，在章块之前插入单独一行卷名。
    let previousVolume = '';
    list.forEach((chapter, index) => {
      const row = chapter !== null && typeof chapter === 'object' ? chapter : {};
      const volume = inlineText(row.volume);
      if (volume !== '' && volume !== previousVolume) {
        blocks.push(volume);
      }
      previousVolume = volume;
      const heading = `第 ${chapterSeq(row.seq, index)} 章 ${titleOr(row.title, '未命名')}`;
      const content = text(row.content);
      // txt 保持原文，不做任何转义。
      blocks.push(content === '' ? heading : `${heading}\n${content}`);
    });

    if (includeOutline) {
      blocks.push(appendixBlock('【附录：大纲】', outlineEntryLines(outlines)));
    }
    if (includeBible) {
      blocks.push(appendixBlock('【附录：设定集】', bibleEntryLines(bible)));
    }

    blocks.push(stats);
  }

  return {
    body: blocks.join('\n\n').trimEnd() + '\n',
    contentType: isMd ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8',
    filename: encodeURIComponent(`${title}.${normalizedFormat}`),
    chapterCount: list.length,
    wordCount,
  };
}
