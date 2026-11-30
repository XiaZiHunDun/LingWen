import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildBookExport } from '../src/lib/book-export.js';
import { buildBookDocx } from '../src/lib/book-docx.js';

/** 顺序解析 local file header，返回条目列表（与 book-docx.test.mjs 同一思路）。 */
function readEntries(buffer) {
  const entries = [];
  let offset = 0;
  while (offset + 30 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const size = buffer.readUInt32LE(offset + 18);
    const nameLen = buffer.readUInt16LE(offset + 26);
    const extraLen = buffer.readUInt16LE(offset + 28);
    const name = buffer.toString('ascii', offset + 30, offset + 30 + nameLen);
    const dataStart = offset + 30 + nameLen + extraLen;
    entries.push({ name, data: buffer.subarray(dataStart, dataStart + size) });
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

const sampleBook = { title: '剑与山海', genre: '仙侠', summary: '一个关于剑的故事。' };
const sampleChapters = [
  { seq: 1, title: '出山', content: '少年握剑。\n再走出一步。' },
  { seq: 2, title: '入海', content: '海上有风。' },
];
const sampleOutlines = [
  { seq: 4, title: '入海', summary: '主角\n出海   遇风' },
  { seq: 9, title: '   ', summary: '' },
];
const sampleBible = [
  { category: '人物', title: '李长生', aliases: '["小李子","阿李"]', content: '少年剑客。' },
  { category: '', title: '断剑', aliases: '[]', content: '' },
];

test('附录：md 不传 options 时不含「附录」字样（回归）', () => {
  const { body } = buildBookExport(
    { book: sampleBook, chapters: sampleChapters, outlines: sampleOutlines, bible: sampleBible },
    'md',
  );
  assert.ok(!body.includes('附录'), 'md 默认不应输出附录');
  assert.ok(body.includes('## 第 1 章 出山'));
  assert.ok(/共 2 章，总字数 \d+ 字。$/u.test(body.trimEnd()));
});

test('附录：md 只开大纲时只有大纲附录', () => {
  const { body } = buildBookExport(
    { book: sampleBook, chapters: sampleChapters, outlines: sampleOutlines, bible: sampleBible },
    'md',
    { includeOutline: true },
  );
  assert.ok(body.includes('## 附录：大纲'));
  assert.ok(body.includes('- 第 4 条 入海：主角 出海 遇风'), '摘要换行应被压成空格');
  assert.ok(body.includes('- 第 9 条 未命名'), '标题空白应回落到未命名');
  assert.ok(!body.includes('## 附录：设定集'), '未开设定集附录时不应出现');
});

test('附录：md 全开时分类 / 别名 / 内容格式正确且统计段仍在最后', () => {
  const { body } = buildBookExport(
    { book: sampleBook, chapters: sampleChapters, outlines: sampleOutlines, bible: sampleBible },
    'md',
    { includeOutline: true, includeBible: true },
  );
  assert.ok(body.includes('## 附录：大纲'));
  assert.ok(body.includes('## 附录：设定集'));
  assert.ok(body.includes('- [人物] 李长生（别名：小李子、阿李）：少年剑客。'));
  assert.ok(body.includes('- [未分类] 断剑'), '分类为空用未分类，内容 / 别名空则省略');
  assert.ok(!body.includes('主角\n出海'), '条目里的换行应压成单个空格');
  assert.ok(!body.includes('主角  出海'), '连续空白应压成单个空格');

  const trimmed = body.trimEnd();
  assert.ok(trimmed.endsWith('字。'), '统计段应该是最末尾');
  const lastLine = trimmed.slice(trimmed.lastIndexOf('\n') + 1);
  assert.match(lastLine, /^共 2 章，总字数 \d+ 字。$/u);
  assert.ok(
    trimmed.indexOf('## 附录：设定集') < trimmed.indexOf(lastLine),
    '附录应在统计段之前',
  );
});

test('附录：txt 全部开启时用【】标题且条目无 Markdown 前缀', () => {
  const { body } = buildBookExport(
    { book: sampleBook, chapters: sampleChapters, outlines: sampleOutlines, bible: sampleBible },
    'txt',
    { includeOutline: true, includeBible: true },
  );
  assert.ok(body.includes('【附录：大纲】'));
  assert.ok(body.includes('【附录：设定集】'));
  assert.ok(body.includes('第 4 条 入海：主角 出海 遇风'));
  assert.ok(!body.includes('- 第 4 条'), 'txt 条目不应带 "- " 前缀');
  assert.ok(body.includes('[人物] 李长生（别名：小李子、阿李）：少年剑客。'));
  assert.ok(/共 2 章，总字数 \d+ 字。$/u.test(body.trimEnd()));
});

test('附录：大纲 / 设定集为空时输出占位文案', () => {
  const { body } = buildBookExport({ book: sampleBook, chapters: sampleChapters }, 'md', {
    includeOutline: true,
    includeBible: true,
  });
  assert.ok(body.includes('（暂无大纲）'));
  assert.ok(body.includes('（暂无设定）'));

  const txt = buildBookExport({ book: sampleBook, chapters: sampleChapters }, 'txt', {
    includeOutline: true,
    includeBible: true,
  }).body;
  assert.ok(txt.includes('【附录：大纲】\n\n（暂无大纲）'));
  assert.ok(txt.includes('【附录：设定集】\n\n（暂无设定）'));
});

test('附录：docx 全开时含加粗标题与条目段落', () => {
  const { buffer } = buildBookDocx(
    {
      book: sampleBook,
      chapters: sampleChapters,
      outlines: sampleOutlines,
      bible: sampleBible,
    },
    { includeOutline: true, includeBible: true },
  );
  const xml = documentXml(buffer);

  assert.ok(
    xml.includes('<w:b/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr><w:t xml:space="preserve">附录：大纲</w:t>'),
    '大纲附录标题应为加粗 sz 32',
  );
  assert.ok(
    xml.includes('<w:b/><w:sz w:val="32"/><w:szCs w:val="32"/></w:rPr><w:t xml:space="preserve">附录：设定集</w:t>'),
    '设定集附录标题应为加粗 sz 32',
  );
  assert.ok(xml.includes('第 4 条 入海：主角 出海 遇风'));
  assert.ok(xml.includes('[人物] 李长生（别名：小李子、阿李）：少年剑客。'));

  const tail = xml.slice(xml.lastIndexOf('<w:p>'));
  assert.ok(tail.includes('共 2 章'), '统计段应是最后一段');
});

test('附录：docx 不传 options 时不含附录', () => {
  const { buffer } = buildBookDocx({ book: sampleBook, chapters: sampleChapters });
  const xml = documentXml(buffer);
  assert.ok(!xml.includes('附录：大纲'));
  assert.ok(!xml.includes('附录：设定集'));
  assert.ok(!xml.includes('（暂无大纲）'));
});

test('附录：docx 空列表占位文案', () => {
  const { buffer } = buildBookDocx(
    { book: sampleBook, chapters: sampleChapters },
    { includeOutline: true, includeBible: true },
  );
  const xml = documentXml(buffer);
  assert.ok(xml.includes('（暂无大纲）'));
  assert.ok(xml.includes('（暂无设定）'));
});
