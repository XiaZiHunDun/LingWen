import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';

import { buildBookExport } from '../src/lib/book-export.js';
import { buildBookDocx } from '../src/lib/book-docx.js';
import { buildBookEpub } from '../src/lib/book-epub.js';

const book = { title: '卷测试书' };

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
 * 按 local file header 解出各条目内容（method=8 时 raw inflate），拼成「名 + 内容」的文本便于断言。
 */
function epubText(buffer) {
  const parts = [];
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
    parts.push(name, data.toString('utf8'));
    offset = start + compressedSize;
  }
  return parts.join('\n');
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
