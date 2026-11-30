import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildBookEpub } from '../src/lib/book-epub.js';

const EPUB_CT = 'application/epub+zip';
const EPUB_CONTENT_TYPE = EPUB_CT;
const LOCAL_SIG = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const EOCD_SIG = Buffer.from([0x50, 0x4b, 0x05, 0x06]);

/**
 * 顺序解析 local file header，返回条目列表（写法同 book-docx.test.mjs）。
 * @param {Buffer} buffer
 */
function readEntries(buffer) {
  /** @type {{ name: string, method: number, crc: number, size: number, data: Buffer }[]} */
  const entries = [];
  let offset = 0;
  while (offset + 30 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8);
    const crc = buffer.readUInt32LE(offset + 14);
    const size = buffer.readUInt32LE(offset + 18);
    const nameLen = buffer.readUInt16LE(offset + 26);
    const extraLen = buffer.readUInt16LE(offset + 28);
    const name = buffer.toString('ascii', offset + 30, offset + 30 + nameLen);
    const dataStart = offset + 30 + nameLen + extraLen;
    entries.push({ name, method, crc, size, data: buffer.subarray(dataStart, dataStart + size) });
    offset = dataStart + size;
  }
  return entries;
}

/** 取指定条目的文本内容。 */
function entryText(buffer, name) {
  const entry = readEntries(buffer).find((item) => item.name === name);
  assert.ok(entry, `${name} 条目应存在`);
  return entry.data.toString('utf8');
}

/** 取 content.opf 的 spine 内容。 */
function spineOf(buffer) {
  const opf = entryText(buffer, 'OEBPS/content.opf');
  const matched = /<spine>([\s\S]*)<\/spine>/u.exec(opf);
  assert.ok(matched, 'content.opf 应含 <spine>');
  return matched[1];
}

/** nav.xhtml 里的 (href, 文本) 列表。 */
function navLinks(buffer) {
  const nav = entryText(buffer, 'OEBPS/nav.xhtml');
  return [...nav.matchAll(/<a href="([^"]+)">([^<]+)<\/a>/gu)].map((m) => ({
    href: m[1],
    label: m[2],
  }));
}

/** 统计 haystack 中出现 needle 的次数。 */
function countOf(haystack, needle) {
  return haystack.split(needle).length - 1;
}

const sampleBook = { title: '剑与山海' };
const sampleChapters = [
  { seq: 1, title: '出山', content: '少年握剑。\n再走出一步。' },
  { seq: 2, title: '入海', content: '海上有风。' },
];

test('mimetype 是第一个条目、stored（method=0）、内容精确为 application/epub+zip', () => {
  const { buffer, contentType, filename, chapterCount, wordCount } = buildBookEpub({
    book: sampleBook,
    chapters: sampleChapters,
  });

  assert.equal(contentType, EPUB_CT);
  assert.equal(filename, encodeURIComponent('剑与山海.epub'));
  assert.equal(chapterCount, 2);
  assert.ok(wordCount > 0);
  assert.ok(buffer.subarray(0, 4).equals(LOCAL_SIG), '应以 PK\\x03\\x04 开头');

  const entries = readEntries(buffer);
  assert.equal(entries[0].name, 'mimetype', 'mimetype 必须是第一个条目');
  assert.equal(entries[0].method, 0);
  assert.equal(entries[0].data.toString('utf8'), EPUB_CONTENT_TYPE);
  assert.equal(entries[0].data.toString('utf8'), 'application/epub+zip');
  assert.equal(entries[0].size, 20, 'mimetype 内容长度应为 20 字节（无换行 / BOM）');

  for (const entry of entries) {
    assert.equal(entry.method, 0, `${entry.name} 应为 stored（method=0）`);
    assert.equal(entry.size, entry.data.length);
  }

  const eocdOffset = buffer.indexOf(EOCD_SIG);
  assert.equal(eocdOffset, buffer.length - 22, 'EOCD 应位于文件末尾');
  assert.equal(buffer.readUInt16LE(eocdOffset + 10), entries.length, 'EOCD 条目数应自洽');
});

test('container.xml 指向 OEBPS/content.opf；content.opf 为 EPUB 3 package 且章节项数一致', () => {
  const { buffer, chapterCount } = buildBookEpub({ book: sampleBook, chapters: sampleChapters });

  const container = entryText(buffer, 'META-INF/container.xml');
  assert.ok(container.includes('full-path="OEBPS/content.opf"'));
  assert.ok(container.includes('media-type="application/oebps-package+xml"'));

  const opf = entryText(buffer, 'OEBPS/content.opf');
  assert.ok(opf.includes('version="3.0"'));
  assert.ok(opf.includes('unique-identifier="book-id"'));
  assert.match(opf, /<dc:identifier id="book-id">urn:uuid:[0-9a-f-]{36}<\/dc:identifier>/u);
  assert.ok(opf.includes('<dc:title>剑与山海</dc:title>'));
  assert.ok(opf.includes('<dc:language>zh-CN</dc:language>'));
  assert.ok(opf.includes('property="dcterms:modified"'));
  assert.match(opf, /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z/u);

  // manifest：nav（properties="nav"）+ style.css + chapter-1..N
  assert.ok(opf.includes('properties="nav"'));
  assert.ok(opf.includes('href="nav.xhtml"'));
  assert.ok(opf.includes('href="style.css"'));
  assert.equal(countOf(opf, 'href="chapter-'), chapterCount, 'manifest 章节项数应等于章节数');

  // spine：nav 不进 spine，正文按顺序
  const spine = spineOf(buffer);
  assert.equal(countOf(spine, '<itemref'), chapterCount, 'spine 章节项数应等于章节数');
  assert.ok(!spine.includes('nav'), 'nav 不应进 spine');
  assert.deepEqual(
    [...spine.matchAll(/<itemref idref="([^"]+)"\/>/gu)].map((m) => m[1]),
    ['chapter-1', 'chapter-2'],
  );
});

test('nav.xhtml：toc 链接数 = 章节数，且都指向存在的 chapter-*.xhtml', () => {
  const { buffer, chapterCount } = buildBookEpub({ book: sampleBook, chapters: sampleChapters });
  const nav = entryText(buffer, 'OEBPS/nav.xhtml');

  assert.ok(nav.includes('epub:type="toc"'));
  const links = navLinks(buffer);
  assert.equal(links.length, chapterCount);

  const names = readEntries(buffer).map((item) => item.name);
  links.forEach((link, index) => {
    assert.equal(link.href, `chapter-${index + 1}.xhtml`);
    assert.ok(names.includes(`OEBPS/${link.href}`), `${link.href} 应真实存在`);
    assert.match(link.label, new RegExp(`^第 ${index + 1} 章 `, 'u'));
  });
  assert.equal(links[0].label, '第 1 章 出山');
  assert.equal(links[1].label, '第 2 章 入海');
});

test('章节 XHTML：标题转义、正文特殊字符转义、两行两个 <p>、控制字符剔除', () => {
  const { buffer } = buildBookEpub({
    book: { title: '转义<测试&"' },
    chapters: [
      { seq: 1, title: '出<山>&"', content: '少年握剑。\n被<b>&"的尖括号\u0001' },
      { seq: 2, title: '入海\u0002', content: '' },
    ],
  });

  const chapter1 = entryText(buffer, 'OEBPS/chapter-1.xhtml');
  assert.ok(chapter1.includes('xml:lang="zh-CN"'));
  assert.ok(chapter1.includes('<h1>第 1 章 出&lt;山&gt;&amp;&quot;</h1>'), '标题应被 XML 转义');
  assert.ok(chapter1.includes('&lt;b&gt;&amp;&quot;'), '正文特殊字符应被 XML 转义');
  assert.ok(chapter1.includes('<p>少年握剑。</p>'));
  assert.ok(chapter1.includes('<p>被&lt;b&gt;&amp;&quot;的尖括号</p>'));
  assert.equal(countOf(chapter1, '<p>'), 2, '两行正文应为两个 <p>');
  assert.ok(!chapter1.includes('\u0001'), '不应残留非法控制字符');
  assert.ok(chapter1.includes('href="style.css"'));

  const chapter2 = entryText(buffer, 'OEBPS/chapter-2.xhtml');
  assert.ok(chapter2.includes('第 2 章 入海'), '标题里的控制字符应被剔除');
  assert.ok(!chapter2.includes('\u0002'));
  assert.ok(chapter2.includes('<p></p>'), '空正文应输出空段落');

  // seq 非法按下标 + 1；标题为空用「未命名」
  const fallback = buildBookEpub({ chapters: [{ seq: 'x', title: '', content: '只有正文' }] });
  const fallbackHtml = entryText(fallback.buffer, 'OEBPS/chapter-1.xhtml');
  assert.ok(fallbackHtml.includes('<h1>第 1 章 未命名</h1>'));
  assert.equal(fallback.chapterCount, 1);
});

test('空书：仍有基础条目、nav 无章节链接、spine 为空或仅附录', () => {
  const { buffer, filename, chapterCount, wordCount, contentType } = buildBookEpub({});

  assert.equal(chapterCount, 0);
  assert.equal(wordCount, 0);
  assert.equal(contentType, EPUB_CT);
  assert.equal(filename, encodeURIComponent('未命名.epub'));

  const names = readEntries(buffer).map((item) => item.name);
  assert.ok(names.length >= 3, '空书也应至少有 3 个基础条目');
  assert.deepEqual(names, [
    'mimetype',
    'META-INF/container.xml',
    'OEBPS/content.opf',
    'OEBPS/nav.xhtml',
    'OEBPS/style.css',
  ]);

  assert.equal(navLinks(buffer).length, 0, 'nav 不应有章节链接');
  const spine = spineOf(buffer);
  assert.ok(spine.trim() === '' || !spine.includes('chapter-'), 'spine 应为空或仅附录');
  assert.equal(countOf(entryText(buffer, 'OEBPS/content.opf'), 'href="chapter-'), 0);
});

test('勾选 includeOutline/includeBible：manifest/spine/nav 都含两个附录且条目文本正确', () => {
  const input = {
    book: sampleBook,
    chapters: sampleChapters,
    outlines: [{ seq: 1, title: '开篇', summary: '少年出山' }],
    bible: [{ category: '人物', title: '李逍遥', aliases: '', content: '主角' }],
  };

  // 不勾选：完全没有 appendix-* 条目
  const without = buildBookEpub(input);
  const namesWithout = readEntries(without.buffer).map((item) => item.name);
  assert.ok(!namesWithout.some((name) => name.includes('appendix-')), '不该有附录条目');
  assert.ok(!entryText(without.buffer, 'OEBPS/content.opf').includes('appendix'));
  assert.ok(!entryText(without.buffer, 'OEBPS/nav.xhtml').includes('附录'));

  // 勾选：manifest / spine / nav 都含两个附录
  const result = buildBookEpub(input, { includeOutline: true, includeBible: true });
  const names = readEntries(result.buffer).map((item) => item.name);
  assert.ok(names.includes('OEBPS/appendix-outline.xhtml'));
  assert.ok(names.includes('OEBPS/appendix-bible.xhtml'));

  const opf = entryText(result.buffer, 'OEBPS/content.opf');
  assert.ok(opf.includes('href="appendix-outline.xhtml"'));
  assert.ok(opf.includes('href="appendix-bible.xhtml"'));

  const spine = spineOf(result.buffer);
  assert.equal(countOf(spine, '<itemref'), 4, '2 章 + 2 附录');
  assert.ok(spine.trimEnd().endsWith('<itemref idref="appendix-bible"/>'), '附录应在末尾');

  assert.deepEqual(
    navLinks(result.buffer).map((link) => link.href),
    ['chapter-1.xhtml', 'chapter-2.xhtml', 'appendix-outline.xhtml', 'appendix-bible.xhtml'],
  );

  const outlineHtml = entryText(result.buffer, 'OEBPS/appendix-outline.xhtml');
  assert.ok(outlineHtml.includes('<h1>附录：大纲</h1>'));
  assert.ok(outlineHtml.includes('<p>第 1 条 开篇：少年出山</p>'), '附录条目用 TXT 口径，无 "- " 前缀');
  assert.ok(!outlineHtml.includes('- '));

  const bibleHtml = entryText(result.buffer, 'OEBPS/appendix-bible.xhtml');
  assert.ok(bibleHtml.includes('<h1>附录：设定集</h1>'));
  assert.ok(bibleHtml.includes('<p>[人物] 李逍遥：主角</p>'));

  // 空数据兜底
  const empty = buildBookEpub({ chapters: [] }, { includeOutline: true, includeBible: true });
  assert.ok(entryText(empty.buffer, 'OEBPS/appendix-outline.xhtml').includes('（暂无大纲）'));
  assert.ok(entryText(empty.buffer, 'OEBPS/appendix-bible.xhtml').includes('（暂无设定）'));
  assert.equal(countOf(spineOf(empty.buffer), '<itemref'), 2, '空书勾选附录：spine 仅两个附录');
});
