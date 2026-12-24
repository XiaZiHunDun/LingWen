import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';
import {
  BUNDLE_BIBLE_FILE,
  BUNDLE_CONTENT_TYPE,
  BUNDLE_OUTLINE_FILE,
  BUNDLE_README,
  buildBookMdBundle,
  buildBookMdBundleZip,
} from '../src/lib/book-md-bundle.js';
import { buildChapterExport } from '../src/lib/chapter-export.js';

/** 极简 ZIP 解析：按 central directory 取各条目名与解压后的文本。 */
function readZip(buffer) {
  const entries = new Map();
  let eocd = -1;
  for (let i = buffer.length - 22; i >= 0; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  assert.ok(eocd >= 0, '应能定位 EOCD');
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i += 1) {
    assert.equal(buffer.readUInt32LE(offset), 0x02014b50, 'central directory 签名');
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLen).toString('ascii');
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const payload = buffer.subarray(dataStart, dataStart + compressedSize);
    const data = method === 0 ? payload : inflateRawSync(payload);
    entries.set(name, data.toString('utf8'));
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

const book = { title: '三卷书', genre: '玄幻', summary: '一个测试故事。' };
const chapters = [
  { seq: 1, title: '起点', volume: '第一卷 风起', content: '第一段。\r\n第二段。' },
  { seq: 2, title: '风来', volume: '第一卷 风起', content: '第二章正文。' },
  { seq: 3, title: '插曲', volume: '', content: '无卷正文。' },
  { seq: 4, title: '云涌', volume: '第二卷 云涌', content: '第四章正文。' },
];

test('buildBookMdBundle：多文件结构 / 按卷分目录 / 每章与单章导出一致', () => {
  const bundle = buildBookMdBundle({ book, chapters });
  const names = bundle.files.map((file) => file.name);

  assert.deepEqual(names, [
    BUNDLE_README,
    'volumes/01/001.md',
    'volumes/01/002.md',
    'chapters/003.md',
    'volumes/02/004.md',
  ]);
  assert.equal(bundle.chapterCount, 4);
  assert.ok(bundle.wordCount > 0);

  const readme = bundle.files[0].content;
  assert.ok(readme.startsWith('# 三卷书\n> 类型：玄幻\n> 简介：一个测试故事。\n\n'));
  assert.ok(readme.includes('共 4 章，总字数 '));
  assert.ok(readme.includes('## 目录'));
  assert.ok(readme.includes('### 第一卷 风起'));
  assert.ok(readme.includes('- [第 1 章 起点](volumes/01/001.md)'));
  assert.ok(readme.includes('- [第 2 章 风来](volumes/01/002.md)'));
  assert.ok(readme.includes('- [第 3 章 插曲](chapters/003.md)'));
  assert.ok(readme.includes('### 第二卷 云涌'));
  assert.ok(readme.includes('- [第 4 章 云涌](volumes/02/004.md)'));
  assert.ok(readme.endsWith('\n'));
  // 未勾选附录时没有附录链接与附录文件。
  assert.ok(!readme.includes('附录'));
  assert.ok(!names.includes(BUNDLE_OUTLINE_FILE));
  assert.ok(!names.includes(BUNDLE_BIBLE_FILE));

  // 每章文件内容与单章导出 md 正文逐字节一致（含 `# 标题`、`> 卷：`、CRLF 归一 LF）。
  const fileMap = new Map(bundle.files.map((file) => [file.name, file.content]));
  assert.equal(fileMap.get('volumes/01/001.md'), buildChapterExport(chapters[0], 'md').body);
  assert.equal(
    fileMap.get('volumes/01/001.md'),
    '# 起点\n\n> 卷：第一卷 风起\n\n第一段。\n第二段。\n',
  );
  assert.equal(fileMap.get('chapters/003.md'), '# 插曲\n\n无卷正文。\n');
  assert.equal(fileMap.get('volumes/02/004.md'), '# 云涌\n\n> 卷：第二卷 云涌\n\n第四章正文。\n');
});

test('buildBookMdBundle：空书只输出 README（含占位与统计）', () => {
  const bundle = buildBookMdBundle({ book: { title: '空书' }, chapters: [] });
  assert.equal(bundle.files.length, 1);
  assert.equal(bundle.files[0].name, BUNDLE_README);
  assert.equal(bundle.chapterCount, 0);
  assert.equal(bundle.wordCount, 0);
  const readme = bundle.files[0].content;
  assert.ok(readme.startsWith('# 空书\n'));
  assert.ok(readme.includes('共 0 章，总字数 0 字。'));
  assert.ok(readme.includes('## 目录'));
  assert.ok(readme.includes('（暂无章节）'));
  assert.ok(!readme.includes('附录'));
});

test('buildBookMdBundle：非法入参安全兜底（不抛错）', () => {
  const bundle = buildBookMdBundle();
  assert.equal(bundle.files.length, 1);
  assert.ok(bundle.files[0].content.startsWith('# 未命名\n'));
  assert.ok(bundle.files[0].content.includes('共 0 章，总字数 0 字。'));

  const dirty = buildBookMdBundle({ book: null, chapters: [null, 42] });
  assert.equal(dirty.chapterCount, 2);
  assert.ok(dirty.files.some((file) => file.name === 'chapters/001.md'));
  assert.ok(dirty.files.some((file) => file.name === 'chapters/002.md'));
});

test('buildBookMdBundle：include=outline,bible 附录文件与链接与整书 md 同口径', () => {
  const input = {
    book,
    chapters,
    outlines: [{ seq: 1, title: '起承转合', summary: '开局' }],
    bible: [{ category: '人物', title: '张三', aliases: ['三哥'], content: '主角' }],
  };

  const outlineOnly = buildBookMdBundle(input, { includeOutline: true });
  const outlineNames = outlineOnly.files.map((file) => file.name);
  assert.ok(outlineNames.includes(BUNDLE_OUTLINE_FILE));
  assert.ok(!outlineNames.includes(BUNDLE_BIBLE_FILE));
  const outlineFile = outlineOnly.files.find((file) => file.name === BUNDLE_OUTLINE_FILE);
  assert.equal(outlineFile.content, '## 附录：大纲\n\n- 第 1 条 起承转合：开局\n');
  const outlineReadme = outlineOnly.files[0].content;
  assert.ok(outlineReadme.includes('## 附录'));
  assert.ok(outlineReadme.includes('- [附录：大纲](appendix-outline.md)'));
  assert.ok(!outlineReadme.includes('附录：设定集'));

  const both = buildBookMdBundle(input, { includeOutline: true, includeBible: true });
  const bothNames = both.files.map((file) => file.name);
  // 附录始终排在章节文件之后。
  assert.equal(bothNames.at(-2), BUNDLE_OUTLINE_FILE);
  assert.equal(bothNames.at(-1), BUNDLE_BIBLE_FILE);
  const bibleFile = both.files.find((file) => file.name === BUNDLE_BIBLE_FILE);
  assert.equal(bibleFile.content, '## 附录：设定集\n\n- [人物] 张三（别名：三哥）：主角\n');
  const bothReadme = both.files[0].content;
  assert.ok(bothReadme.includes('- [附录：大纲](appendix-outline.md)'));
  assert.ok(bothReadme.includes('- [附录：设定集](appendix-bible.md)'));

  // 空数据占位文案与整书 md 一致。
  const emptyAppendix = buildBookMdBundle(
    { book: { title: '空附录' }, chapters: [], outlines: [], bible: [] },
    { includeOutline: true, includeBible: true },
  );
  assert.equal(
    emptyAppendix.files.find((file) => file.name === BUNDLE_OUTLINE_FILE).content,
    '## 附录：大纲\n\n- （暂无大纲）\n',
  );
  assert.equal(
    emptyAppendix.files.find((file) => file.name === BUNDLE_BIBLE_FILE).content,
    '## 附录：设定集\n\n- （暂无设定）\n',
  );
});

test('buildBookMdBundleZip：ZIP 条目与多文件结构一致 + 文件名编码 / ASCII 兜底', () => {
  const result = buildBookMdBundleZip(
    {
      book,
      chapters,
      outlines: [{ seq: 1, title: '起承转合', summary: '' }],
      bible: [],
    },
    { includeOutline: true },
  );

  assert.equal(result.contentType, BUNDLE_CONTENT_TYPE);
  assert.equal(result.contentType, 'application/zip');
  assert.equal(result.filename, encodeURIComponent('三卷书-md.zip'));
  assert.equal(result.asciiFilename, 'book-md.zip');
  assert.equal(result.chapterCount, 4);
  assert.equal(result.fileCount, 6);

  const entries = readZip(result.buffer);
  assert.deepEqual([...entries.keys()], [
    BUNDLE_README,
    'volumes/01/001.md',
    'volumes/01/002.md',
    'chapters/003.md',
    'volumes/02/004.md',
    BUNDLE_OUTLINE_FILE,
  ]);
  assert.equal(
    entries.get('volumes/01/001.md'),
    '# 起点\n\n> 卷：第一卷 风起\n\n第一段。\n第二段。\n',
  );
  assert.equal(entries.get(BUNDLE_OUTLINE_FILE), '## 附录：大纲\n\n- 第 1 条 起承转合\n');

  // 纯 ASCII 书名：asciiFilename 保留书名主干；空书名兜底 book。
  const asciiBook = buildBookMdBundleZip({ book: { title: 'My Book' }, chapters: [] });
  assert.equal(asciiBook.asciiFilename, 'My-Book-md.zip');
  const noTitle = buildBookMdBundleZip({ book: { title: '  ' }, chapters: [] });
  assert.equal(noTitle.filename, encodeURIComponent('book-md.zip'));
  assert.equal(noTitle.asciiFilename, 'book-md.zip');
});
