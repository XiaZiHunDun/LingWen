import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crc32 as zlibCrc32 } from 'node:zlib';

import { buildBookDocx, crc32 } from '../src/lib/book-docx.js';

const DOCX_CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const LOCAL_SIG = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const CENTRAL_SIG = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
const EOCD_SIG = Buffer.from([0x50, 0x4b, 0x05, 0x06]);

/**
 * 顺序解析 local file header，返回条目列表。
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

/** 取 word/document.xml 文本。 */
function documentXml(buffer) {
  const entry = readEntries(buffer).find((item) => item.name === 'word/document.xml');
  assert.ok(entry, 'word/document.xml 条目应存在');
  return entry.data.toString('utf8');
}

/** 统计 haystack 中出现 needle 的次数。 */
function countOf(haystack, needle) {
  return haystack.split(needle).length - 1;
}

const sampleBook = { title: '剑与山海', genre: '仙侠', summary: '一个关于剑的故事。' };
const sampleChapters = [
  { seq: 1, title: '出山', content: '少年握剑。\n再走出一步。' },
  { seq: 2, title: '入海', content: '海上有风。' },
];

test('DOCX ZIP 结构：3 个 stored 条目、CRC 一致、EOCD 与 central directory 自洽', () => {
  const { buffer, contentType, filename, chapterCount, wordCount } = buildBookDocx({
    book: sampleBook,
    chapters: sampleChapters,
  });

  assert.equal(contentType, DOCX_CT);
  assert.equal(filename, encodeURIComponent('剑与山海.docx'));
  assert.equal(chapterCount, 2);
  assert.ok(wordCount > 0);
  assert.ok(buffer.subarray(0, 4).equals(LOCAL_SIG), '应以 PK\\x03\\x04 开头');

  const entries = readEntries(buffer);
  assert.deepEqual(
    entries.map((item) => item.name),
    ['[Content_Types].xml', '_rels/.rels', 'word/document.xml'],
  );
  for (const entry of entries) {
    assert.equal(entry.method, 0, `${entry.name} 应为 stored（method=0）`);
    assert.equal(entry.crc, zlibCrc32(entry.data), `${entry.name} 的 CRC32 应与 zlib 一致`);
    assert.equal(entry.crc, crc32(entry.data), `${entry.name} 的 CRC32 应与手写实现一致`);
    assert.equal(entry.size, entry.data.length);
  }

  const centralOffset = buffer.indexOf(CENTRAL_SIG);
  const eocdOffset = buffer.indexOf(EOCD_SIG);
  assert.ok(centralOffset > 0, '应能按签名找到 central directory');
  assert.ok(eocdOffset > centralOffset, 'EOCD 应在 central directory 之后');

  assert.equal(eocdOffset, buffer.length - 22, 'EOCD 应位于文件末尾（无注释）');
  assert.equal(buffer.readUInt32LE(eocdOffset), 0x06054b50);
  assert.equal(buffer.readUInt16LE(eocdOffset + 8), 3, '本磁盘条目数应为 3');
  assert.equal(buffer.readUInt16LE(eocdOffset + 10), 3, '总条目数应为 3');
  assert.equal(buffer.readUInt32LE(eocdOffset + 16), centralOffset, 'central directory 偏移应自洽');
  assert.equal(
    buffer.readUInt32LE(eocdOffset + 12),
    eocdOffset - centralOffset,
    'central directory 大小应自洽',
  );

  // central directory 里也应有 3 个条目，且名字与偏移指向 local header。
  let cursor = centralOffset;
  const centralNames = [];
  for (let i = 0; i < 3; i += 1) {
    assert.equal(buffer.readUInt32LE(cursor), 0x02014b50);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    centralNames.push(buffer.toString('ascii', cursor + 46, cursor + 46 + nameLen));
    const localOffset = buffer.readUInt32LE(cursor + 42);
    assert.equal(buffer.readUInt32LE(localOffset), 0x04034b50, 'central 记录的偏移应指向 local header');
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  assert.deepEqual(centralNames, entries.map((item) => item.name));
  assert.equal(cursor, eocdOffset, 'central 区解析应正好收在 EOCD 前');
});

test('document.xml：书名、章节标题、正文、XML 转义与非法控制字符剔除', () => {
  const { buffer } = buildBookDocx({
    book: sampleBook,
    chapters: [
      { seq: 1, title: '出山', content: '少年握剑。\n再走出一步。含 <b>&" 的尖括号' },
      { seq: 2, title: '入海\u0001清心', content: '海上有风\u0002。' },
    ],
  });
  const xml = documentXml(buffer);

  assert.ok(xml.includes('剑与山海'), '应包含书名');
  assert.ok(xml.includes('类型：仙侠'));
  assert.ok(xml.includes('简介：一个关于剑的故事。'));
  assert.ok(xml.includes('第 1 章 出山'), '应包含章节标题');
  assert.ok(xml.includes('第 2 章 入海清心'), '非法控制字符应被剔除');
  assert.ok(xml.includes('少年握剑。'), '应包含正文');
  assert.ok(xml.includes('海上有风。'), '正文里的控制字符应被剔除');
  assert.ok(xml.includes('&lt;b&gt;&amp;&quot;'), '特殊字符应被 XML 转义');
  assert.ok(!xml.includes('\u0001') && !xml.includes('\u0002'), '不应残留非法控制字符');
  assert.ok(xml.includes('<w:t xml:space="preserve">'));
  assert.ok(xml.includes('<w:sz w:val="44"/>'), '书名应为 sz 44');
  assert.ok(xml.includes('<w:sz w:val="32"/>'), '章节标题应为 sz 32');
  assert.ok(xml.includes('<w:pgSz w:w="11906" w:h="16838"/>'), 'sectPr 应为 A4');
  assert.ok(xml.includes('w:left="1440"'), '页边距应为 1440');
  assert.ok(xml.endsWith('</w:document>'), '应以 </w:document> 结尾');
});

test('正文换行：每行一个段落；空章节仍有标题段与统计段', () => {
  const { buffer, chapterCount, wordCount } = buildBookDocx({
    book: { title: '换行测试' },
    chapters: [{ seq: 3, title: '两行', content: '第一行\n第二行' }],
  });
  const xml = documentXml(buffer);

  // 书名 1 + 章节标题 1 + 两行正文 2 + 统计段 1 = 5 个文本 run
  assert.equal(countOf(xml, '<w:t'), 5);
  assert.ok(xml.includes('<w:t xml:space="preserve">第一行</w:t>'));
  assert.ok(xml.includes('<w:t xml:space="preserve">第二行</w:t>'));
  assert.equal(countOf(xml, '第一行'), 1);
  assert.equal(countOf(xml, '第二行'), 1);
  assert.ok(xml.includes(`共 ${chapterCount} 章，总字数 ${wordCount} 字。`));

  const empty = buildBookDocx({ book: {}, chapters: [{ title: '', content: '' }] });
  const emptyXml = documentXml(empty.buffer);
  assert.ok(emptyXml.includes('第 1 章 未命名'), 'seq 缺失按下标兜底，标题为空用「未命名」');
  assert.ok(emptyXml.includes('共 1 章，总字数 0 字。'));
  assert.ok(emptyXml.includes('<w:p/>'), '空正文应输出空段落');
});

test('空书：仍生成合法 zip，统计段为 0 章 0 字，文件名为「未命名.docx」', () => {
  const { buffer, filename, chapterCount, wordCount, contentType } = buildBookDocx({
    chapters: [],
  });

  assert.equal(chapterCount, 0);
  assert.equal(wordCount, 0);
  assert.equal(contentType, DOCX_CT);
  assert.equal(filename, encodeURIComponent('未命名.docx'));
  assert.ok(buffer.subarray(0, 4).equals(LOCAL_SIG));

  const entries = readEntries(buffer);
  assert.equal(entries.length, 3);
  const xml = documentXml(buffer);
  assert.ok(xml.includes('共 0 章，总字数 0 字。'));
  assert.ok(xml.endsWith('</w:document>'));

  const eocdOffset = buffer.indexOf(EOCD_SIG);
  assert.equal(buffer.readUInt16LE(eocdOffset + 10), 3);
});

test('大正文 5000 字：buffer 大于文本长度且文档未截断', () => {
  const big = '风'.repeat(5000);
  const { buffer, wordCount } = buildBookDocx({
    book: { title: '大正文' },
    chapters: [{ seq: 1, title: '长章', content: big }],
  });

  assert.equal(wordCount, 5000, 'countWords 逐字统计中文');
  assert.ok(buffer.length > big.length, 'stored 未压缩，buffer 应大于正文字节数');
  const xml = documentXml(buffer);
  assert.ok(xml.includes(big), 'document.xml 应包含完整正文');
  assert.equal(countOf(xml, '风'), 5000);
});
