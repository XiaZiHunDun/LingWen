import assert from 'node:assert/strict';
import { test } from 'node:test';

import { inflateRawSync } from 'node:zlib';

import { buildBookEpub } from '../src/lib/book-epub.js';
import { buildVolumeTitlePageHtml, lookupVolumeSummary } from '../src/lib/book-epub-volume.js';

/** 按 local file header 解出 EPUB 各条目内容（method=8 时 raw inflate）。 */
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

/** 取单个条目内容（不存在返回 null）。 */
function entryText(buffer, name) {
  return epubEntries(buffer).find((entry) => entry.name === name)?.data ?? null;
}

test('lookupVolumeSummary：按 match_key / matchKey 命中卷简介', () => {
  const rows = [
    { title: '第一卷 风起', match_key: '第一卷 风起', summary: '风起于青萍之末。' },
    { title: '第二卷 云涌', matchKey: '第二卷 云涌', summary: '云涌于沧海之上。' },
  ];
  assert.equal(lookupVolumeSummary('第一卷 风起', rows), '风起于青萍之末。');
  assert.equal(lookupVolumeSummary('第二卷 云涌', rows), '云涌于沧海之上。');
  // 首尾不可见空白按 volume-match 口径剥离后仍命中
  assert.equal(lookupVolumeSummary('  第一卷 风起 \u3000', rows), '风起于青萍之末。');
  assert.equal(lookupVolumeSummary('\ufeff第一卷 风起', rows), '风起于青萍之末。');
});

test('lookupVolumeSummary：无匹配 / 空简介 / 非法入参一律 null', () => {
  const rows = [
    { match_key: '第一卷 风起', summary: '   \n\t ' },
    { match_key: '第二卷 云涌', summary: null },
    { match_key: '第三卷 惊雷' },
  ];
  assert.equal(lookupVolumeSummary('第一卷 风起', rows), null, 'trim 后为空视为无简介');
  assert.equal(lookupVolumeSummary('第二卷 云涌', rows), null);
  assert.equal(lookupVolumeSummary('第三卷 惊雷', rows), null, 'summary 缺失 → null');
  assert.equal(lookupVolumeSummary('不存在的卷', rows), null);
  assert.equal(lookupVolumeSummary('', rows), null, '无卷永不命中');
  assert.equal(lookupVolumeSummary(null, rows), null);
  assert.equal(lookupVolumeSummary('第一卷 风起', null), null);
  assert.equal(lookupVolumeSummary('第一卷 风起', undefined), null);
  // 中间空白不压缩：两个不同卷不互相命中
  assert.equal(lookupVolumeSummary('第一 卷 风起', rows), null);
  // 行本身非法（null / 非对象）不抛错
  assert.equal(lookupVolumeSummary('第一卷 风起', [null, 42, 'x', rows[0]]), null);
});

test('buildVolumeTitlePageHtml：扉页容器带 epub:type="titlepage"，含 h1', () => {
  const html = buildVolumeTitlePageHtml({ volumeTitle: '第一卷 风起' });
  assert.equal(html, '<section epub:type="titlepage"><h1>第一卷 风起</h1></section>');
});

test('buildVolumeTitlePageHtml：简介按空行分段输出 <p>，可选书名作副标题', () => {
  const html = buildVolumeTitlePageHtml({
    volumeTitle: '第一卷 风起',
    volumeSummary: '风起于青萍之末。\n\n少年负剑出山。\n \n第二章预告',
    bookTitle: '卷测试书',
  });
  assert.equal(
    html,
    '<section epub:type="titlepage"><h1>第一卷 风起</h1><p>卷测试书</p>' +
      '<p>风起于青萍之末。</p><p>少年负剑出山。</p><p>第二章预告</p></section>',
  );
  // CRLF 与行尾空格同样视为空行分段
  const crlf = buildVolumeTitlePageHtml({
    volumeTitle: '卷一',
    volumeSummary: '段一\r\n\r\n段二\r\n  \r\n段三',
  });
  assert.equal(
    crlf,
    '<section epub:type="titlepage"><h1>卷一</h1><p>段一</p><p>段二</p><p>段三</p></section>',
  );
  // 单行内换行不拆段
  const single = buildVolumeTitlePageHtml({ volumeTitle: '卷一', volumeSummary: '段一\n段二' });
  assert.equal(single.includes('<p>段一\n段二</p>'), true, '单换行不拆段');
});

test('buildVolumeTitlePageHtml：简介 / 卷名 / 书名一律 XML 转义', () => {
  const html = buildVolumeTitlePageHtml({
    volumeTitle: '卷一 & <山海>',
    volumeSummary: '少年说："山<高>&水长"。',
    bookTitle: '书<名>',
  });
  assert.ok(html.includes('<h1>卷一 &amp; &lt;山海&gt;</h1>'));
  assert.ok(html.includes('<p>书&lt;名&gt;</p>'));
  assert.ok(html.includes('<p>少年说：&quot;山&lt;高&gt;&amp;水长&quot;。</p>'));
  assert.ok(!html.includes('<山海>'), '不得出现未转义的裸标签');
  assert.ok(!html.includes('"山<高>'), '不得出现未转义的裸引号');
});

test('buildVolumeTitlePageHtml：空入参 / 空白简介 / 空白书名不产生空段落', () => {
  assert.equal(buildVolumeTitlePageHtml(), '<section epub:type="titlepage"><h1></h1></section>');
  assert.equal(
    buildVolumeTitlePageHtml({ volumeTitle: ' 卷一 ', volumeSummary: '  \n\n ', bookTitle: '   ' }),
    '<section epub:type="titlepage"><h1>卷一</h1></section>',
  );
  assert.equal(
    buildVolumeTitlePageHtml({ volumeTitle: '卷一', volumeSummary: null, bookTitle: null }),
    '<section epub:type="titlepage"><h1>卷一</h1></section>',
  );
  assert.equal(
    buildVolumeTitlePageHtml(null),
    '<section epub:type="titlepage"><h1></h1></section>',
  );
});

test('buildBookEpub：volumes 传入时卷扉页走 titlepage，且章节文档不受影响', () => {
  const { buffer } = buildBookEpub({
    book: { title: '卷测试书' },
    chapters: [
      { seq: 1, title: '起点', content: '第一章正文', volume: '第一卷 风起' },
      { seq: 2, title: '云涌', content: '第二章正文', volume: '第二卷 云涌' },
    ],
    volumes: [
      { title: '第一卷 风起', match_key: '第一卷 风起', summary: '简介一 & <标签>' },
      { title: '第二卷 云涌', match_key: '第二卷 云涌', summary: '' },
    ],
  });
  const volume1 = entryText(buffer, 'OEBPS/volume-1.xhtml');
  assert.ok(volume1.includes('<body><section epub:type="titlepage"><h1>第一卷 风起</h1>'));
  assert.ok(volume1.includes('<p>简介一 &amp; &lt;标签&gt;</p>'));
  assert.ok(volume1.includes('</section></body>'));
  // <title> 仍是卷名（未重复转义）
  assert.ok(volume1.includes('<title>第一卷 风起</title>'));

  const volume2 = entryText(buffer, 'OEBPS/volume-2.xhtml');
  assert.ok(volume2.includes('<body><h1>第二卷 云涌</h1></body>'));

  // 章节文档与旧版一致
  const chapter1 = entryText(buffer, 'OEBPS/chapter-1.xhtml');
  assert.ok(chapter1.includes('<h1>第 1 章 起点</h1><p>第一章正文</p>'));
  // spine 顺序不变
  const opf = entryText(buffer, 'OEBPS/content.opf');
  const spineStart = opf.indexOf('<spine>');
  const spineEnd = opf.indexOf('</spine>', spineStart);
  assert.deepEqual(
    [...opf.slice(spineStart, spineEnd).matchAll(/idref="([^"]+)"/gu)].map((m) => m[1]),
    ['volume-1', 'chapter-1', 'volume-2', 'chapter-2'],
  );
});
