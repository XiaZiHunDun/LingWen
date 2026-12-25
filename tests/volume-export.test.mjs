import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';

import { buildBookExport } from '../src/lib/book-export.js';
import { buildBookDocx } from '../src/lib/book-docx.js';
import { buildBookEpub } from '../src/lib/book-epub.js';

const book = { title: '卷测试书' };

/** 卷实体行（match_key 口径）：卷一的简介有两段（空行分隔），卷二的简介是纯空白（= 无简介）。 */
const volumes = [
  { id: 1, seq: 1, title: '第一卷 风起', match_key: '第一卷 风起', summary: '风起于青萍之末。\n\n少年负剑出山。' },
  { id: 2, seq: 2, title: '第二卷 云涌', matchKey: '第二卷 云涌', summary: '  \n  ' },
];

/** 两章同卷「第一卷 风起」，第三章换到「第二卷 云涌」。 */
const chapters = [
  { seq: 1, title: '起点', content: '第一章正文', volume: '第一卷 风起' },
  { seq: 2, title: '风来', content: '第二章正文', volume: '第一卷 风起' },
  { seq: 3, title: '云涌', content: '第三章正文', volume: '第二卷 云涌' },
];

/** 无卷（volume 缺失 / null / 空白）的回归输入。 */
const plainChapters = [
  { seq: 1, title: '起点', content: '第一章正文' },
  { seq: 2, title: '风来', content: '第二章正文', volume: null },
  { seq: 3, title: '云涌', content: '第三章正文', volume: '   ' },
];

/** docx 的 zip 是 stored（未压缩），直接按 utf8 读整包即可看到各条目内容。 */
function asText(buffer) {
  return buffer.toString('utf8');
}

/**
 * EPUB 的 zip：mimetype 为 stored，其余条目为 deflate。
 * 按 local file header 解出各条目内容（method=8 时 raw inflate）。
 * @returns {{ name: string, data: string }[]}
 */
function epubEntries(buffer) {
  /** @type {{ name: string, data: string }[]} */
  const entries = [];
  let offset = 0;
  while (offset + 30 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const nameLen = buffer.readUInt16LE(offset + 26);
    const extraLen = buffer.readUInt16LE(offset + 28);
    const name = buffer.toString('ascii', offset + 30, offset + 30 + nameLen);
    const start = offset + 30 + nameLen + extraLen;
    const raw = buffer.subarray(start, start + compressedSize);
    const data = method === 8 ? inflateRawSync(raw) : raw;
    entries.push({ name, data: data.toString('utf8') });
    offset = start + compressedSize;
  }
  return entries;
}

/** 各条目内容拼成「名 + 内容」的文本，便于整体断言。 */
function epubText(buffer) {
  return epubEntries(buffer)
    .flatMap((entry) => [entry.name, entry.data])
    .join('\n');
}

/** 取单个条目的文本内容（不存在时返回 null）。 */
function epubEntryText(buffer, name) {
  return epubEntries(buffer).find((entry) => entry.name === name)?.data ?? null;
}

/** 从 content.opf 里取 spine 的文档顺序。 */
function spineOrder(opf) {
  const start = opf.indexOf('<spine>');
  const end = opf.indexOf('</spine>', start);
  return [...opf.slice(start, end).matchAll(/idref="([^"]+)"/gu)].map((m) => m[1]);
}

/** 从 nav.xhtml 里取所有链接 href（文档顺序）。 */
function navHrefs(nav) {
  return [...nav.matchAll(/<a href="([^"]+)"/gu)].map((m) => m[1]);
}

test('md：卷标题出现两次，章节标题降为 ###', () => {
  const { body } = buildBookExport({ book, chapters }, 'md');
  const volumeLines = body.split('\n').filter((line) => line === '## 第一卷 风起' || line === '## 第二卷 云涌');
  assert.equal(volumeLines.length, 2);
  assert.ok(body.includes('### 第 1 章 起点'));
  assert.ok(body.includes('### 第 3 章 云涌'));
  assert.ok(body.includes('## 第一卷 风起'));
  assert.ok(body.includes('## 第二卷 云涌'));
  // 卷标题在对应章块之前
  assert.ok(body.indexOf('## 第一卷 风起') < body.indexOf('### 第 1 章 起点'));
  assert.ok(body.indexOf('## 第二卷 云涌') < body.indexOf('### 第 3 章 云涌'));
});

test('txt：卷名单行出现，章节标题不变', () => {
  const { body } = buildBookExport({ book, chapters }, 'txt');
  const lines = body.split('\n');
  assert.ok(lines.includes('第一卷 风起'));
  assert.ok(lines.includes('第二卷 云涌'));
  assert.equal(lines.filter((line) => line === '第一卷 风起').length, 1);
  assert.ok(body.includes('第 1 章 起点'));
  assert.ok(!body.includes('### 第 1 章'));
});

test('docx：document.xml 含卷名文本，且在章标题之前', () => {
  const { buffer } = buildBookDocx({ book, chapters });
  const xml = asText(buffer);
  assert.ok(xml.includes('第一卷 风起'));
  assert.ok(xml.includes('第二卷 云涌'));
  assert.ok(xml.indexOf('第一卷 风起') < xml.indexOf('第 1 章 起点'));
  assert.ok(xml.includes('第 3 章 云涌'));
});

test('epub：volume-1.xhtml 存在，nav 有卷条目，spine 顺序为卷 → 章', () => {
  const { buffer } = buildBookEpub({ book, chapters });
  const text = epubText(buffer);
  assert.ok(text.includes('OEBPS/volume-1.xhtml'));
  assert.ok(text.includes('OEBPS/volume-2.xhtml'));
  assert.ok(text.includes('<h1>第一卷 风起</h1>'));

  // nav 中含卷名条目
  const navStart = text.indexOf('<nav epub:type="toc"');
  const navEnd = text.indexOf('</nav>', navStart);
  const nav = text.slice(navStart, navEnd);
  assert.ok(nav.includes('第一卷 风起'));
  assert.ok(nav.includes('第二卷 云涌'));

  // spine 顺序：volume-1 → chapter-1 → chapter-2 → volume-2 → chapter-3
  const spineStart = text.indexOf('<spine>');
  const spineEnd = text.indexOf('</spine>', spineStart);
  const spine = text.slice(spineStart, spineEnd);
  const order = [...spine.matchAll(/idref="([^"]+)"/gu)].map((m) => m[1]);
  assert.deepEqual(order, ['volume-1', 'chapter-1', 'chapter-2', 'volume-2', 'chapter-3']);
});

test('回归：无卷时 md 仍是 ## 章节标题、不含卷标题', () => {
  const { body } = buildBookExport({ book, chapters: plainChapters }, 'md');
  assert.ok(body.includes('## 第 1 章 起点'));
  assert.ok(!body.includes('### 第 1 章'));
  assert.ok(!body.includes('## 第 3 章 云涌  \n'));
});

test('epub：有 summary 的卷扉页输出简介段落，nav / spine 顺序不变', () => {
  const { buffer } = buildBookEpub({ book, chapters, volumes });
  const volume1 = epubEntryText(buffer, 'OEBPS/volume-1.xhtml');
  assert.ok(volume1 !== null, '应有 volume-1.xhtml');
  // 扉页容器 + 卷名 + 两段简介（空行分段，各一个 <p>）
  assert.ok(volume1.includes('epub:type="titlepage"'), '扉页容器应带 epub:type="titlepage"');
  assert.ok(volume1.includes('<h1>第一卷 风起</h1>'));
  assert.ok(volume1.includes('<p>风起于青萍之末。</p>'), '第一段简介应输出为 <p>');
  assert.ok(volume1.includes('<p>少年负剑出山。</p>'), '第二段简介应输出为 <p>');
  assert.ok(
    volume1.indexOf('<p>风起于青萍之末。</p>') < volume1.indexOf('<p>少年负剑出山。</p>'),
    '简介段落应保持原顺序',
  );
  // 仍复用 xhtmlDocument 骨架
  assert.ok(volume1.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(volume1.includes('<link rel="stylesheet" type="text/css" href="style.css"/>'));

  // 卷二 summary 为纯空白 → 视为无简介，仍是旧版「仅 h1」
  const volume2 = epubEntryText(buffer, 'OEBPS/volume-2.xhtml');
  assert.equal(volume2?.includes('<body><h1>第二卷 云涌</h1></body>'), true);
  assert.ok(!volume2.includes('titlepage'), '无简介的卷不应输出扉页容器');
  assert.ok(!volume2.includes('<p>'), '无简介的卷不应输出段落');

  // nav / spine 顺序不受扉页影响
  const opf = epubEntryText(buffer, 'OEBPS/content.opf');
  assert.deepEqual(spineOrder(opf), [
    'volume-1',
    'chapter-1',
    'chapter-2',
    'volume-2',
    'chapter-3',
  ]);
  const nav = epubEntryText(buffer, 'OEBPS/nav.xhtml');
  assert.deepEqual(navHrefs(nav), [
    'volume-1.xhtml',
    'chapter-1.xhtml',
    'chapter-2.xhtml',
    'volume-2.xhtml',
    'chapter-3.xhtml',
  ]);
  // nav 卷父项仍指向卷文档，且不得把简介塞进目录
  assert.ok(!nav.includes('风起于青萍之末'), '简介不应出现在 nav 中');
});

test('回归：无 volumes 时卷文档只有 <h1>卷名</h1>', () => {
  const { buffer } = buildBookEpub({ book, chapters });
  const volume1 = epubEntryText(buffer, 'OEBPS/volume-1.xhtml');
  assert.equal(volume1?.includes('<body><h1>第一卷 风起</h1></body>'), true, 'body 里应只有 <h1>');
  assert.ok(!volume1.includes('titlepage'), '无 volumes 时不得输出扉页容器');
  assert.ok(!volume1.includes('<p>'), '无 volumes 时不得输出段落');
  const volume2 = epubEntryText(buffer, 'OEBPS/volume-2.xhtml');
  assert.equal(volume2?.includes('<body><h1>第二卷 云涌</h1></body>'), true);
});

test('回归：有 volumes 但卷没有 summary 字段时，卷文档仍是仅 <h1>', () => {
  const { buffer } = buildBookEpub({
    book,
    chapters,
    volumes: [
      { title: '第一卷 风起', match_key: '第一卷 风起' },
      { title: '第二卷 云涌', match_key: '第二卷 云涌', summary: null },
    ],
  });
  const volume1 = epubEntryText(buffer, 'OEBPS/volume-1.xhtml');
  assert.equal(volume1?.includes('<body><h1>第一卷 风起</h1></body>'), true);
  assert.ok(!volume1.includes('titlepage'));
  const volume2 = epubEntryText(buffer, 'OEBPS/volume-2.xhtml');
  assert.equal(volume2?.includes('<body><h1>第二卷 云涌</h1></body>'), true);
  assert.ok(!volume2.includes('titlepage'));
});

test('回归：无卷时 epub 只有 chapter-N，无 volume 条目', () => {
  const { buffer } = buildBookEpub({ book, chapters: plainChapters });
  const text = epubText(buffer);
  assert.ok(text.includes('OEBPS/chapter-1.xhtml'));
  assert.ok(text.includes('OEBPS/chapter-3.xhtml'));
  assert.ok(!text.includes('volume-'));
});

test('回归：无卷时 docx 不含卷标题段落', () => {
  const { buffer } = buildBookDocx({ book, chapters: plainChapters });
  const xml = asText(buffer);
  assert.ok(xml.includes('第 1 章 起点'));
  assert.ok(!xml.includes('第一卷'));
  // 空白卷名不得产生空段落以外的额外内容
  assert.ok(!xml.includes('<w:b/><w:sz w:val="36"/>'));
});
