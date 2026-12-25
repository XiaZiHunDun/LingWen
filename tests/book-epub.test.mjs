import assert from 'node:assert/strict';
import { test } from 'node:test';

import { inflateRawSync } from 'node:zlib';

import { buildBookEpub } from '../src/lib/book-epub.js';
import { crc32 } from '../src/lib/zip-store.js';

const EPUB_CT = 'application/epub+zip';
const EPUB_CONTENT_TYPE = EPUB_CT;
const LOCAL_SIG = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const EOCD_SIG = Buffer.from([0x50, 0x4b, 0x05, 0x06]);

/**
 * 顺序解析 local file header，返回条目列表（写法同 book-docx.test.mjs）。
 * method=8 的条目按 raw deflate 解压，data 为解压后的内容。
 * @param {Buffer} buffer
 */
function readEntries(buffer) {
  /** @type {{ name: string, method: number, crc: number, size: number, data: Buffer }[]} */
  const entries = [];
  let offset = 0;
  while (offset + 30 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8);
    const crc = buffer.readUInt32LE(offset + 14);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const size = buffer.readUInt32LE(offset + 22);
    const nameLen = buffer.readUInt16LE(offset + 26);
    const extraLen = buffer.readUInt16LE(offset + 28);
    const name = buffer.toString('ascii', offset + 30, offset + 30 + nameLen);
    const dataStart = offset + 30 + nameLen + extraLen;
    const raw = buffer.subarray(dataStart, dataStart + compressedSize);
    let data = raw;
    if (method === 8) data = inflateRawSync(raw);
    else assert.equal(method, 0, `${name} 的 method 只应是 0 或 8`);
    assert.equal(data.length, size, `${name} 的 uncompressed size 应自洽`);
    assert.equal(crc32(data), crc, `${name} 的 CRC32 应与解压内容一致`);
    entries.push({ name, method, crc, compressedSize, size, data });
    offset = dataStart + compressedSize;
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
    assert.equal(entry.size, entry.data.length);
    if (entry.name === 'mimetype') continue;
    assert.equal(entry.method, 8, `${entry.name} 应为 deflate（method=8）`);
    assert.ok(entry.compressedSize <= entry.size, `${entry.name} 压缩后不应变大`);
  }

  const eocdOffset = buffer.indexOf(EOCD_SIG);
  assert.equal(eocdOffset, buffer.length - 22, 'EOCD 应位于文件末尾');
  assert.equal(buffer.readUInt16LE(eocdOffset + 10), entries.length, 'EOCD 条目数应自洽');
  assert.equal(
    buffer.readUInt32LE(eocdOffset + 16) + buffer.readUInt32LE(eocdOffset + 12),
    eocdOffset,
    'central directory 偏移 + 大小应指向 EOCD',
  );
});

test('非 mimetype 条目走 deflate 且确实压缩：长正文书体积小于未压缩体积之和', () => {
  const chapters = Array.from({ length: 20 }, (_, index) => ({
    seq: index + 1,
    title: `第${index + 1}章`,
    content: '少年握剑，再走出一步。'.repeat(40),
  }));
  const { buffer } = buildBookEpub({ book: sampleBook, chapters });
  const entries = readEntries(buffer);

  const others = entries.filter((entry) => entry.name !== 'mimetype');
  assert.ok(others.length > 0);
  others.forEach((entry) => assert.equal(entry.method, 8, `${entry.name} 应为 deflate`));

  const uncompressed = entries.reduce((sum, entry) => sum + entry.size, 0);
  assert.ok(buffer.length < uncompressed, 'deflate 后整包应小于未压缩内容和');

  const chapter1 = entries.find((entry) => entry.name === 'OEBPS/chapter-1.xhtml');
  assert.ok(chapter1, 'chapter-1.xhtml 应存在');
  assert.ok(
    chapter1.data.toString('utf8').includes(`<p>${'少年握剑，再走出一步。'.repeat(40)}</p>`),
    '解压后的正文应完整一致',
  );
  const chapter20 = entries.find((entry) => entry.name === 'OEBPS/chapter-20.xhtml');
  assert.ok(chapter20 && chapter20.data.toString('utf8').includes('第 20 章 第20章'));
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

/** nav 里某个卷父项之后、下一个卷父项之前的片段（用于断言子项归属）。 */
function volumeGroup(nav, href) {
  const start = nav.indexOf(`<li><a href="${href}">`);
  assert.ok(start >= 0, `nav 应含卷父项 ${href}`);
  const rest = nav.slice(start);
  const next = rest.slice(1).search(/<li><a href="volume-\d+\.xhtml">/u);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

test('有卷时 nav 为两级目录：卷父项 + 该卷章节子项，且卷顺序按首现', () => {
  const { buffer } = buildBookEpub({
    book: sampleBook,
    chapters: [
      { seq: 1, title: '甲', content: '一', volume: '卷一' },
      { seq: 2, title: '乙', content: '二', volume: '卷一' },
      { seq: 3, title: '丙', content: '三', volume: '卷二' },
    ],
  });
  const nav = entryText(buffer, 'OEBPS/nav.xhtml');

  // 卷父项后紧跟 <ol>（即两级结构）
  assert.ok(nav.includes('<li><a href="volume-1.xhtml">卷一</a>'), 'nav 应含卷一父项');
  assert.ok(nav.includes('<li><a href="volume-1.xhtml">卷一</a>\n<ol>\n'), '卷一父项后应紧跟 <ol>');
  assert.ok(nav.includes('<li><a href="volume-2.xhtml">卷二</a>\n<ol>\n'), '卷二父项后应紧跟 <ol>');

  // 子项归属
  const group1 = volumeGroup(nav, 'volume-1.xhtml');
  assert.ok(group1.includes('<a href="chapter-1.xhtml">'), '卷一应包含 chapter-1');
  assert.ok(group1.includes('<a href="chapter-2.xhtml">'), '卷一应包含 chapter-2');
  assert.ok(!group1.includes('chapter-3.xhtml'), '卷一不应包含 chapter-3');
  const group2 = volumeGroup(nav, 'volume-2.xhtml');
  assert.ok(group2.includes('<a href="chapter-3.xhtml">'), '卷二应包含 chapter-3');
  assert.ok(!group2.includes('chapter-1.xhtml'), '卷二不应包含 chapter-1');

  // 顶层 <ol> + 每个卷一个 <ol>
  assert.equal(countOf(nav, '<ol>'), 1 + 2, '<ol> 计数应为 1 + 卷数');
  assert.equal(countOf(nav, '</ol>'), 1 + 2);

  // 文档顺序：卷顺序按首现
  assert.deepEqual(
    navLinks(buffer).map((link) => link.href),
    ['volume-1.xhtml', 'chapter-1.xhtml', 'chapter-2.xhtml', 'volume-2.xhtml', 'chapter-3.xhtml'],
  );

  // spine 完全不变：卷文档按首现插入，章节顺序不变
  assert.deepEqual(
    [...spineOf(buffer).matchAll(/<itemref idref="([^"]+)"\/>/gu)].map((m) => m[1]),
    ['volume-1', 'chapter-1', 'chapter-2', 'volume-2', 'chapter-3'],
  );
});

test('无卷时 nav 保持一维平铺（无嵌套 ol）', () => {
  const { buffer } = buildBookEpub({ book: sampleBook, chapters: sampleChapters });
  const nav = entryText(buffer, 'OEBPS/nav.xhtml');

  assert.equal(countOf(nav, '<ol>'), 1, '无卷时只应有一个 <ol>');
  assert.equal(countOf(nav, '</ol>'), 1);
  assert.deepEqual(navLinks(buffer), [
    { href: 'chapter-1.xhtml', label: '第 1 章 出山' },
    { href: 'chapter-2.xhtml', label: '第 2 章 入海' },
  ]);
  assert.ok(!/<li><a [^>]*>[^<]*<\/a>\n<ol>/u.test(nav), '无卷时不应有 <li>...<ol> 嵌套');
  // 与旧版逐字节一致的平铺形态
  assert.ok(
    nav.includes(
      '<ol>\n<li><a href="chapter-1.xhtml">第 1 章 出山</a></li>\n' +
        '<li><a href="chapter-2.xhtml">第 2 章 入海</a></li>\n</ol>\n',
    ),
  );
});

test('未分卷章节平铺在所有卷分组之后，且不造「未分卷」父项', () => {
  const { buffer } = buildBookEpub({
    book: sampleBook,
    chapters: [
      { seq: 1, title: '甲', content: '一' },
      { seq: 2, title: '乙', content: '二', volume: '卷一' },
      { seq: 3, title: '丙', content: '三' },
    ],
  });
  const nav = entryText(buffer, 'OEBPS/nav.xhtml');

  assert.deepEqual(
    navLinks(buffer).map((link) => link.href),
    ['volume-1.xhtml', 'chapter-2.xhtml', 'chapter-1.xhtml', 'chapter-3.xhtml'],
  );
  assert.ok(!nav.includes('未分卷'), '不应造「未分卷」父项');
  // 未分卷章节是顶层平铺的 <li>，不带子 <ol>
  assert.ok(nav.includes('<li><a href="chapter-1.xhtml">第 1 章 甲</a></li>'));
  assert.ok(nav.includes('<li><a href="chapter-3.xhtml">第 3 章 丙</a></li>'));
  assert.equal(countOf(nav, '<ol>'), 1 + 1, '顶层 + 仅卷一一个分组');
  assert.ok(nav.indexOf('chapter-1.xhtml') > nav.indexOf('volume-1.xhtml'), '未分卷章节排在卷分组之后');
});

test('卷名与章节标题在 nav 中做 XML 转义', () => {
  const { buffer } = buildBookEpub({
    book: sampleBook,
    chapters: [{ seq: 1, title: '出<山>&"', content: '正文', volume: '卷一 & <山海>' }],
  });
  const nav = entryText(buffer, 'OEBPS/nav.xhtml');

  assert.ok(nav.includes('>卷一 &amp; &lt;山海&gt;</a>'), '卷名应被 XML 转义');
  assert.ok(nav.includes('第 1 章 出&lt;山&gt;&amp;&quot;'), '章节标题应被 XML 转义');
  assert.ok(!nav.includes('<山海>'), '不应出现未转义的裸 <山海>');
  assert.ok(!nav.includes('卷一 & <山海>'), '不应出现未转义的裸卷名');
});

test('volumes 缺失 / 非数组 / 不匹配时，卷文档保持「仅 <h1>卷名</h1>」', () => {
  const chapters = [
    { seq: 1, title: '甲', content: '一', volume: '卷一' },
    { seq: 2, title: '乙', content: '二', volume: '卷二' },
  ];
  for (const volumes of [undefined, null, 'not-an-array', { title: '卷一', summary: '简介' }, []]) {
    const { buffer } = buildBookEpub({ book: sampleBook, chapters, volumes });
    assert.equal(
      entryText(buffer, 'OEBPS/volume-1.xhtml').includes('<body><h1>卷一</h1></body>'),
      true,
      `volumes=${JSON.stringify(volumes)} 时卷文档应只有 h1`,
    );
    assert.equal(
      entryText(buffer, 'OEBPS/volume-2.xhtml').includes('<body><h1>卷二</h1></body>'),
      true,
    );
  }

  // volumes 里的卷名与章节卷名不匹配（match_key 口径不等）→ 同样不生成扉页
  const { buffer } = buildBookEpub({
    book: sampleBook,
    chapters,
    volumes: [{ title: '卷一 ', match_key: '卷一 别名', summary: '不会命中' }],
  });
  assert.equal(
    entryText(buffer, 'OEBPS/volume-1.xhtml').includes('<body><h1>卷一</h1></body>'),
    true,
  );
  assert.ok(!entryText(buffer, 'OEBPS/volume-1.xhtml').includes('titlepage'));
});
