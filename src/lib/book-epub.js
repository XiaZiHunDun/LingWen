/**
 * 整本书导出 EPUB（.epub，EPUB 3）的纯函数实现（无数据库 / 文件系统依赖）。
 *
 * 环境里没有 jszip / epub-gen 等依赖，这里用 lib 内的 ZIP 写入能力
 * （src/lib/zip-store.js）手写「最小合法 EPUB」（mimetype 为 stored，其余条目 deflate）：
 * - `mimetype` 必须是第一个条目，内容严格为 `application/epub+zip`（无换行、无 BOM）；
 * - 容器 `META-INF/container.xml` 指向 `OEBPS/content.opf`；
 * - 正文 / 附录 / 目录全部为 XHTML5 文档，文本一律走 book-docx.js 的
 *   escapeXmlText（剔除非法控制字符 + XML 转义）口径。
 *
 * 口径与 book-export.js 保持一致：字数用 wordcount.countWords 逐章累加，
 * 章节 seq 非法时按下标 + 1 兜底，标题为空用「未命名」，
 * 附录条目文本直接复用 outlineEntryLines / bibleEntryLines（TXT 口径，无 `- ` 前缀）。
 *
 * 卷（volume）：先构造按阅读顺序排列的 docs 列表（卷文档 + 章节文档），
 * 再由它派生 manifest / spine / nav，避免编号与顺序错位。
 * 卷文档 id 依次 volume-1、volume-2…（内容为 `<h1>卷名</h1>`；若入参带 `volumes`
 * 且对应卷有非空 summary，则用 book-epub-volume.js 的 buildVolumeTitlePageHtml
 * 输出带 `epub:type="titlepage"` 的扉页——无 volumes / 无 summary 时输出与旧版逐字节一致）；
 * 章节 id 始终是 chapter-N（N = 章节下标 + 1，与有无卷无关）。
 * 全书无卷时输出与旧版完全一致。
 * nav（nav.xhtml）有卷时为两级嵌套目录（卷父项 + 该卷章节子项），
 * 未分卷章节平铺在所有卷分组之后；无卷时仍是一维平铺、与旧版逐字节一致。
 */

import { randomUUID } from 'node:crypto';

import { countWords } from './wordcount.js';
import { escapeXmlText } from './book-docx.js';
import { buildZip } from './zip-store.js';
import { outlineEntryLines, bibleEntryLines } from './book-export.js';
import { lookupVolumeSummary, buildVolumeTitlePageHtml } from './book-epub-volume.js';
import { volumeMatchKey } from './volume-match.js';
import { coverMediaTypeFromPath, enrichVolumeTitlePageHtml } from './book-epub-cover.js';

/** EPUB 规定的 mimetype 内容与 MIME type。 */
export const EPUB_CONTENT_TYPE = 'application/epub+zip';

/** 包内路径前缀。 */
const OEBPS = 'OEBPS';

/** 卷封面图片在包内的固定目录（相对 OEBPS）。 */
const IMAGE_DIR = 'images';

/** 最小样式表。 */
const STYLE_CSS =
  'body { line-height: 1.6; margin: 0 1em; }\n' +
  'p { text-indent: 2em; margin: 0.4em 0; }\n' +
  'h1 { text-align: center; font-size: 1.4em; margin: 1em 0; }\n';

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
 * 卷名归一：非字符串按空串；换行与连续空白压成单个空格；空串表示无卷。
 * @param {unknown} value
 * @returns {string}
 */
function volumeOf(value) {
  return text(value).replace(/\s+/gu, ' ').trim();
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
 * 卷封面图片字节：Buffer 原样、base64 字符串解码；空 / 其它类型 / 空内容 → null（= 无数据，跳过该卷封面）。
 * @param {unknown} value
 * @returns {Buffer | null}
 */
function imageBytes(value) {
  if (Buffer.isBuffer(value)) return value.length > 0 ? value : null;
  const base64 = text(value).trim();
  if (base64 === '') return null;
  const buffer = Buffer.from(base64, 'base64');
  return buffer.length > 0 ? buffer : null;
}

/**
 * 卷封面在包内的 href 归一：反斜杠归成 `/`、去掉 `./` 与开头的 `/`，
 * 统一落在 `images/` 下（未以 `images/` 开头时自动补前缀）；
 * 空串 / 含 `..`（防目录穿越）→ null（= 该条目非法，跳过）。
 * @param {unknown} value
 * @returns {string | null}
 */
function coverHref(value) {
  const raw = text(value)
    .trim()
    .replace(/\\/gu, '/')
    .replace(/^(?:\.\/)+/u, '')
    .replace(/^\/+/u, '');
  if (raw.trim() === '' || raw.includes('..')) return null;
  return raw.startsWith(`${IMAGE_DIR}/`) ? raw : `${IMAGE_DIR}/${raw}`;
}

/**
 * 归一 `options.volumeCovers` 入参：只保留「卷匹配键非空 + 图片数据可用 + href 合法」的条目。
 *
 * 每个条目：`{ matchKey, href, data(base64 或 Buffer), mediaType? }`；
 * - `matchKey` 走 volumeMatchKey 口径（与卷实体 `matchKey` / `match_key` 同源），空键跳过；
 * - `data` 为空 / 缺失 / 类型不符 → 跳过（不产出 images 条目，也不插 `<img>`）；
 * - `href` 归一后落在 `images/` 下（见 coverHref）；
 * - 同 `matchKey`（一个卷只能有一张封面）与同 `href`（不能重复写 zip 条目）都只保留第一条；
 * - `mediaType` 缺省时按扩展名走 coverMediaTypeFromPath。
 *
 * 任何非法条目都只是被跳过，本函数不抛错。
 *
 * @param {unknown} raw
 * @returns {{ matchKey: string, href: string, name: string, mediaType: string, data: Buffer }[]}
 */
function normalizeVolumeCovers(raw) {
  const list = Array.isArray(raw) ? raw : [];
  /** @type {{ matchKey: string, href: string, name: string, mediaType: string, data: Buffer }[]} */
  const covers = [];
  const seenKeys = new Set();
  const seenHrefs = new Set();
  for (const item of list) {
    if (item === null || typeof item !== 'object') continue;
    const row = /** @type {Record<string, unknown>} */ (item);
    const rawKey = row.matchKey !== undefined && row.matchKey !== null ? row.matchKey : row.match_key;
    const matchKey = volumeMatchKey(rawKey);
    if (matchKey === '' || seenKeys.has(matchKey)) continue;
    const data = imageBytes(row.data);
    if (data === null) continue;
    const href = coverHref(row.href);
    if (href === null || seenHrefs.has(href)) continue;
    seenKeys.add(matchKey);
    seenHrefs.add(href);
    const declared = text(row.mediaType).trim();
    covers.push({
      matchKey,
      href,
      name: `${OEBPS}/${href}`,
      mediaType: declared === '' ? coverMediaTypeFromPath(href) : declared,
      data,
    });
  }
  return covers;
}

/**
 * 当前时间（UTC，秒级，形如 2024-05-06T07:08:09Z），用于 dcterms:modified。
 * @returns {string}
 */
function modifiedTimestamp() {
  return new Date().toISOString().replace(/\.\d+Z$/u, 'Z');
}

/**
 * 正文段落：按 \n 拆行，一行一个 <p>；空行输出 `<p></p>`。
 * @param {unknown} content
 * @returns {string[]}
 */
function contentParagraphs(content) {
  const lines = text(content).replace(/\r\n/gu, '\n').split('\n');
  return lines.map((line) => `<p>${escapeXmlText(line)}</p>`);
}

/**
 * 一个附录 XHTML 文档：`<h1>附录：xx</h1>` + 一行一个 `<p>`。
 * @param {string} heading 附录标题（如「附录：大纲」）
 * @param {string[]} lines 条目文本行
 * @returns {string}
 */
function appendixHtml(heading, lines) {
  const paragraphs = lines.map((line) => `<p>${escapeXmlText(line)}</p>`);
  return xhtmlDocument(heading, `<h1>${escapeXmlText(heading)}</h1>${paragraphs.join('')}`);
}

/**
 * 包一层 XHTML5 文档骨架。
 * @param {string} documentTitle <title> 文本（内部会转义）
 * @param {string} body 已拼好的 body 内部 HTML
 * @param {string} [head] 额外的 head 内容
 * @returns {string}
 */
function xhtmlDocument(documentTitle, body, head = '') {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE html>\n' +
    '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"' +
    ' xml:lang="zh-CN" lang="zh-CN">\n' +
    `<head><meta charset="utf-8"/><title>${escapeXmlText(documentTitle)}</title>${head}</head>\n` +
    `<body>${body}</body>\n` +
    '</html>\n'
  );
}

/**
 * 生成整本书的 .epub（纯内存，不读写数据库 / 文件系统）。
 *
 * @param {{ book?: unknown, chapters?: unknown, outlines?: unknown, bible?: unknown,
 *   volumes?: unknown }} [input]
 *   `volumes`：可选的 volumes 实体行数组（含 `title` 与 `matchKey` / `match_key`、`summary`），
 *   仅用于给卷扉页取卷简介；缺失或无 summary 时卷文档只输出 `<h1>卷名</h1>`。
 * @param {{ includeOutline?: boolean, includeBible?: boolean,
 *   volumeCovers?: unknown }} [options]
 *   仅在显式传 true 时输出对应附录（口径与 book-export.js 一致，默认不输出）；
 *   `volumeCovers`：可选的卷封面数组，条目形如
 *   `{ matchKey, href, data(base64 或 Buffer), mediaType? }`——图片写入包内 `OEBPS/images/…`，
 *   并按 volumeMatchKey(matchKey) 对齐对应卷文档，在其卷扉页插入封面 `<img>`。
 *   缺省 / 条目缺数据时行为与不传完全一致（不报错、不产出 images/ 条目）。
 * @returns {{ buffer: Buffer, filename: string, contentType: string,
 *   chapterCount: number, wordCount: number }}
 */
export function buildBookEpub({ book, chapters, outlines, bible, volumes } = {}, options = {}) {
  const source = book !== null && typeof book === 'object' ? book : {};
  const list = Array.isArray(chapters) ? chapters : [];
  /** volumes 实体行：只用于按卷名查 summary，缺省 / 非法按空数组处理。 */
  const volumeRows = Array.isArray(volumes) ? volumes : [];
  const settings = options !== null && typeof options === 'object' ? options : {};
  const includeOutline = settings.includeOutline === true;
  const includeBible = settings.includeBible === true;
  /** 卷封面：归一后只含有效条目；无封面时为空数组（此时不产出任何额外条目）。 */
  const volumeCovers = normalizeVolumeCovers(settings.volumeCovers);
  /** 卷匹配键 → 封面（同键多条时取第一条）。 */
  const coverByMatchKey = new Map();
  for (const cover of volumeCovers) {
    if (!coverByMatchKey.has(cover.matchKey)) coverByMatchKey.set(cover.matchKey, cover);
  }
  const title = titleOr(source.title, '未命名');
  // 作者 / 简介：书籍信息里有就用真实值（换行与连续空白压成单空格）；
  // 缺失 / 空白时作者回落到原有默认文案 LingWen，简介整行省略。
  const author = text(source.author).replace(/\s+/gu, ' ').trim() || 'LingWen';
  const description = text(source.summary ?? source.description).replace(/\s+/gu, ' ').trim();

  // 章节归一化：seq 非法按下标 + 1，标题空用「未命名」，字数逐章累加。
  let wordCount = 0;
  const items = list.map((chapter, index) => {
    const row = chapter !== null && typeof chapter === 'object' ? chapter : {};
    wordCount += countWords(row.content);
    return {
      id: `chapter-${index + 1}`,
      seq: chapterSeq(row.seq, index),
      heading: `第 ${chapterSeq(row.seq, index)} 章 ${titleOr(row.title, '未命名')}`,
      content: row.content,
      volume: volumeOf(row.volume),
      // 原始卷名留给 volumes 实体匹配（match_key 只剥首尾空白，不压缩中间空白）。
      volumeRaw: text(row.volume),
    };
  });

  /** @type {{ name: string, data: string, stored?: boolean }[]} */
  const entries = [];

  // 1. mimetype 必须第一个，内容严格无换行，且必须不压缩（stored / method=0）。
  entries.push({ name: 'mimetype', data: EPUB_CONTENT_TYPE, stored: true });

  // 2. 容器。
  entries.push({
    name: 'META-INF/container.xml',
    data:
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">\n' +
      '<rootfiles><rootfile full-path="OEBPS/content.opf"' +
      ' media-type="application/oebps-package+xml"/></rootfiles>\n' +
      '</container>\n',
  });

  /**
   * 按阅读顺序排列的文档列表：卷文档（卷变化时插入）+ 章节文档。
   * manifest / spine / nav 全部由它派生，保证编号与顺序一致。
   * @type {Array<{ id: string, href: string, label: string, kind: 'volume' | 'chapter',
   *   heading?: string, content?: unknown, summary?: string | null, matchKey?: string }>}
   */
  const docs = [];
  let previousVolume = '';
  let volumeCount = 0;
  for (const item of items) {
    if (item.volume !== '' && item.volume !== previousVolume) {
      volumeCount += 1;
      docs.push({
        id: `volume-${volumeCount}`,
        href: `volume-${volumeCount}.xhtml`,
        label: item.volume,
        kind: 'volume',
        // 卷匹配键（volume-match 口径）：卷扉页取 summary 与卷封面都按它对齐。
        matchKey: volumeMatchKey(item.volumeRaw),
        summary: lookupVolumeSummary(item.volumeRaw, volumeRows),
      });
    }
    previousVolume = item.volume;
    docs.push({
      id: item.id,
      href: `${item.id}.xhtml`,
      label: item.heading,
      kind: 'chapter',
      heading: item.heading,
      content: item.content,
    });
  }

  /** @type {{ id: string, href: string, label: string, mediaType?: string }[]} */
  const manifestItems = [
    { id: 'nav', href: 'nav.xhtml', label: '目录' },
    { id: 'style', href: 'style.css', label: 'style.css' },
    ...docs.map((doc) => ({ id: doc.id, href: doc.href, label: doc.label })),
  ];
  /** @type {{ id: string, href: string, label: string }[]} */
  const spineItems = docs.map((doc) => ({ id: doc.id, href: doc.href, label: doc.label }));

  // 附录条目文本先算好（勾选时才进 manifest / spine / nav）。
  const outlineLines = includeOutline ? outlineEntryLines(outlines) : [];
  const bibleLines = includeBible ? bibleEntryLines(bible) : [];

  if (includeOutline) {
    manifestItems.push({ id: 'appendix-outline', href: 'appendix-outline.xhtml', label: '附录：大纲' });
    spineItems.push({ id: 'appendix-outline', href: 'appendix-outline.xhtml', label: '附录：大纲' });
  }
  if (includeBible) {
    manifestItems.push({ id: 'appendix-bible', href: 'appendix-bible.xhtml', label: '附录：设定集' });
    spineItems.push({ id: 'appendix-bible', href: 'appendix-bible.xhtml', label: '附录：设定集' });
  }

  // 卷封面图片进 manifest（id cover-N，media-type 取自条目）；无封面时不产生任何条目。
  volumeCovers.forEach((cover, index) => {
    manifestItems.push({
      id: `cover-${index + 1}`,
      href: cover.href,
      label: cover.href,
      mediaType: cover.mediaType,
    });
  });

  const manifestXml = manifestItems
    .map((item) => {
      if (item.id === 'nav') {
        return `<item id="nav" href="${item.href}" media-type="application/xhtml+xml" properties="nav"/>`;
      }
      if (item.id === 'style') {
        return `<item id="style" href="${item.href}" media-type="text/css"/>`;
      }
      if (item.mediaType !== undefined) {
        return `<item id="${escapeXmlText(item.id)}" href="${escapeXmlText(item.href)}" media-type="${escapeXmlText(item.mediaType)}"/>`;
      }
      return `<item id="${item.id}" href="${item.href}" media-type="application/xhtml+xml"/>`;
    })
    .join('\n');

  const spineXml = spineItems.map((item) => `<itemref idref="${item.id}"/>`).join('\n');

  // 3. content.opf（EPUB 3 package）。
  entries.push({
    name: `${OEBPS}/content.opf`,
    data:
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id">\n' +
      '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">\n' +
      `<dc:identifier id="book-id">urn:uuid:${randomUUID()}</dc:identifier>\n` +
      `<dc:title>${escapeXmlText(title)}</dc:title>\n` +
      '<dc:language>zh-CN</dc:language>\n' +
      `<dc:creator>${escapeXmlText(author)}</dc:creator>\n` +
      (description === '' ? '' : `<dc:description>${escapeXmlText(description)}</dc:description>\n`) +
      `<meta property="dcterms:modified">${modifiedTimestamp()}</meta>\n` +
      '</metadata>\n' +
      `<manifest>\n${manifestXml}\n</manifest>\n` +
      `<spine>\n${spineXml}\n</spine>\n` +
      '</package>\n',
  });

  // 4. nav.xhtml（epub:type="toc"），nav 不进 spine。
  // 目录结构：有卷时两级（卷父项 + 该卷章节子项），未分卷章节平铺在所有卷分组之后；
  // 无卷时与旧版完全一致（spine 镜像的一维平铺）。
  /** 卷名 → 分组，Map 保证顺序 = 章节中首次出现顺序。 */
  const volumeGroups = new Map();
  for (const item of items) {
    if (item.volume === '') continue;
    let group = volumeGroups.get(item.volume);
    if (group === undefined) {
      group = { label: item.volume, href: '', children: [] };
      volumeGroups.set(item.volume, group);
    }
    group.children.push({ href: `${item.id}.xhtml`, label: item.heading });
  }
  // 卷父项 href 指向该卷的第一个卷文档（docs 里已按首现插入）。
  for (const doc of docs) {
    if (doc.kind !== 'volume') continue;
    const group = volumeGroups.get(doc.label);
    if (group !== undefined && group.href === '') group.href = doc.href;
  }
  const volumeList = [...volumeGroups.values()];
  for (const group of volumeList) {
    if (group.href === '' && group.children.length > 0) group.href = group.children[0].href;
  }
  const looseNav = items
    .filter((item) => item.volume === '')
    .map((item) => ({ href: `${item.id}.xhtml`, label: item.heading, children: [] }));
  const appendixNav = spineItems
    .filter((item) => item.id.startsWith('appendix-'))
    .map((item) => ({ href: item.href, label: item.label, children: [] }));
  const navItems =
    volumeList.length === 0
      ? spineItems.map((item) => ({ href: item.href, label: item.label, children: [] }))
      : [
          ...volumeList.map((group) => ({
            href: group.href,
            label: group.label,
            children: group.children,
          })),
          ...looseNav,
          ...appendixNav,
        ];
  const renderNavItem = (entry) => {
    const link = `<a href="${entry.href}">${escapeXmlText(entry.label)}</a>`;
    if (entry.children.length === 0) return `<li>${link}</li>`;
    const children = entry.children
      .map((child) => `<li><a href="${child.href}">${escapeXmlText(child.label)}</a></li>`)
      .join('\n');
    return `<li>${link}\n<ol>\n${children}\n</ol>\n</li>`;
  };
  const navListXml =
    navItems.length === 0 ? '' : `<ol>\n${navItems.map(renderNavItem).join('\n')}\n</ol>\n`;
  entries.push({
    name: `${OEBPS}/nav.xhtml`,
    data: xhtmlDocument(
      '目录',
      `<nav epub:type="toc" id="toc">\n<h1>目录</h1>\n${navListXml}</nav>`,
    ),
  });

  // 5. style.css。
  entries.push({ name: `${OEBPS}/style.css`, data: STYLE_CSS });

  // 6. 卷文档（volume-N.xhtml）+ 章节文档（chapter-N.xhtml），顺序与 docs 一致。
  for (const doc of docs) {
    if (doc.kind === 'volume') {
      // 有卷简介时输出扉页（epub:type="titlepage" + 简介段落）；
      // 无 volumes / 该卷无 summary 时保持旧版：body 里只有 <h1>卷名</h1>。
      const volumeSummary = typeof doc.summary === 'string' ? doc.summary : '';
      const volumeBody =
        volumeSummary.trim() === ''
          ? `<h1>${escapeXmlText(doc.label)}</h1>`
          : buildVolumeTitlePageHtml({ volumeTitle: doc.label, volumeSummary });
      // 该卷有封面时在扉页 <h1> 之前插 <img>；无封面（href = ''）时 enrich 原样返回，
      // 输出与不传 volumeCovers 时逐字节一致。
      const volumeCover = coverByMatchKey.get(doc.matchKey ?? '');
      const volumeBodyWithCover = enrichVolumeTitlePageHtml(
        volumeBody,
        volumeCover === undefined ? '' : volumeCover.href,
        doc.label,
      );
      entries.push({
        name: `${OEBPS}/${doc.id}.xhtml`,
        data: xhtmlDocument(
          doc.label,
          volumeBodyWithCover,
          '<link rel="stylesheet" type="text/css" href="style.css"/>',
        ),
      });
      continue;
    }
    entries.push({
      name: `${OEBPS}/${doc.id}.xhtml`,
      data: xhtmlDocument(
        doc.heading,
        `<h1>${escapeXmlText(doc.heading)}</h1>${contentParagraphs(doc.content).join('')}`,
        '<link rel="stylesheet" type="text/css" href="style.css"/>',
      ),
    });
  }

  // 7. 附录（勾选时总是输出，空数据由 outlineEntryLines / bibleEntryLines 兜底文案）。
  if (includeOutline) {
    entries.push({
      name: `${OEBPS}/appendix-outline.xhtml`,
      data: appendixHtml('附录：大纲', outlineLines),
    });
  }
  if (includeBible) {
    entries.push({
      name: `${OEBPS}/appendix-bible.xhtml`,
      data: appendixHtml('附录：设定集', bibleLines),
    });
  }

  // 8. 卷封面图片（路径固定 OEBPS/images/…，与卷扉页 <img> 的 href 一致）。
  for (const cover of volumeCovers) {
    entries.push({ name: cover.name, data: cover.data });
  }

  const buffer = buildZip(entries);

  return {
    buffer,
    filename: encodeURIComponent(`${title}.epub`),
    contentType: EPUB_CONTENT_TYPE,
    chapterCount: items.length,
    wordCount,
  };
}
