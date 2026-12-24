import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CHAPTER_EXPORT_FORMATS,
  CHAPTER_FILENAME_FALLBACK,
  buildChapterExport,
  chapterExportFilename,
  chapterFilenamePart,
} from '../src/lib/chapter-export.js';

/** 典型章节：title / volume / content 齐全。 */
const chapter = {
  seq: 3,
  title: '风起',
  volume: '第一卷',
  content: '正文第一段。\n正文第二段。',
};

test('md 带卷名：`# 标题` → 空行 → `> 卷：卷名` → 空行 → 正文', () => {
  const out = buildChapterExport(chapter, 'md');

  assert.equal(out.contentType, 'text/markdown; charset=utf-8');
  const lines = out.body.split('\n');
  assert.equal(lines[0], '# 风起', 'md 首行应为 `# <章节标题>`');
  assert.equal(lines[1], '', '标题行后应有一个空行');
  assert.equal(lines[2], '> 卷：第一卷', '有卷名时应标注卷信息');
  assert.equal(lines[3], '');
  assert.equal(lines[4], '正文第一段。', '卷信息后空一行再接正文');
  assert.ok(out.body.includes('正文第二段。'));
  assert.ok(out.body.endsWith('\n'), '正文以单个换行结尾');
});

test('md 无卷名：不输出卷信息行，标题后直接空行接正文', () => {
  const out = buildChapterExport({ title: '风起', content: '正文' }, 'md');

  assert.equal(out.body, '# 风起\n\n正文\n');
  assert.ok(!out.body.includes('卷：'), '无卷名时不应出现卷信息');
});

test('卷名缺失 / null / 纯空白 / 非字符串都按无卷处理；首尾空白被剥', () => {
  for (const bad of [undefined, null, '', '   ', '\t\n', 1, {}, []]) {
    const out = buildChapterExport({ title: '风起', volume: bad, content: '正文' }, 'md');
    assert.equal(out.body, '# 风起\n\n正文\n', `volume=${JSON.stringify(bad)} 应按无卷处理`);
  }

  // 与 volume-match 同口径：只剥首尾不可见空白，中间内容原样保留。
  assert.equal(
    buildChapterExport({ title: '风起', volume: '  第一卷  ', content: '正文' }, 'md').body,
    '# 风起\n\n> 卷：第一卷\n\n正文\n',
  );
});

test('txt：首行纯标题（不带 #），有卷名时输出 `卷：卷名`，contentType 为 text/plain', () => {
  const out = buildChapterExport(chapter, 'txt');

  assert.equal(out.contentType, 'text/plain; charset=utf-8');
  assert.equal(out.body, '风起\n\n卷：第一卷\n\n正文第一段。\n正文第二段。\n');
  assert.ok(!out.body.startsWith('# '), 'txt 首行不应带 Markdown 标题标记');
});

test('format 非法（含 undefined / null / 大写 / 未知值）一律按 md 处理', () => {
  const expected = buildChapterExport(chapter, 'md');

  for (const bad of [undefined, null, '', 'MD', 'TXT', 'html', 'markdown', 1, true]) {
    const out = buildChapterExport(chapter, bad);
    assert.deepEqual(out, expected, `${JSON.stringify(bad)} 应按 md 处理，与整书导出同口径`);
  }
  assert.deepEqual(CHAPTER_EXPORT_FORMATS, ['md', 'txt']);
});

test('标题为空用「未命名」兜底；正文缺失 / 空串 / 纯空白时只输出标题（与卷信息）', () => {
  assert.equal(buildChapterExport({ title: '   ', content: '' }, 'md').body, '# 未命名\n');
  assert.equal(buildChapterExport({ content: '' }, 'md').body, '# 未命名\n');
  assert.equal(buildChapterExport({ content: '' }, 'txt').body, '未命名\n');

  // 有标题 + 卷名但正文为空：只留标题与卷信息，不产生多余空行。
  assert.equal(
    buildChapterExport({ title: '风起', volume: '第一卷', content: '' }, 'md').body,
    '# 风起\n\n> 卷：第一卷\n',
  );

  // 正文纯空白等同于空正文。
  for (const blank of ['', '   ', '\n\n', ' \t \n']) {
    assert.equal(
      buildChapterExport({ title: '风起', content: blank }, 'md').body,
      '# 风起\n',
      `content=${JSON.stringify(blank)} 应按空正文处理`,
    );
  }
});

test('非法入参（undefined / null / 非对象）不抛错，按空章节兜底', () => {
  for (const bad of [undefined, null, 'x', 123, [], true]) {
    const out = buildChapterExport(bad, 'md');
    assert.equal(out.body, '# 未命名\n', `chapter=${JSON.stringify(bad)} 应安全兜底`);
    assert.equal(out.contentType, 'text/markdown; charset=utf-8');
    assert.equal(decodeURIComponent(out.filename), '未命名章节.md');
  }
});

test('正文 CRLF 归一为 LF，正文内容原样保留（不做 Markdown 转义）', () => {
  const out = buildChapterExport({ title: '风起', content: '# 注释\n第一行\r\n第二行' }, 'md');

  assert.equal(out.body, '# 风起\n\n# 注释\n第一行\n第二行\n');
  assert.ok(!out.body.includes('\r'), '不应残留 CR');
});

test('文件名清洗：剔除路径分隔符与其他非法字符，空白换成 -', () => {
  assert.equal(chapterFilenamePart('风起'), '风起');
  assert.equal(chapterFilenamePart('  风起  '), '风起');
  assert.equal(chapterFilenamePart('第一章 启程'), '第一章-启程');
  assert.equal(chapterFilenamePart('第一章/启程: 开始?'), '第一章-启程-开始');
  assert.equal(chapterFilenamePart('a<b>c:d"e|f*g?h'), 'a-b-c-d-e-f-g-h');

  // 路径穿越被拆掉：不再含路径分隔符，也没有首尾的点 / 横线。
  for (const evil of ['../../etc/passwd', '..\\..\\windows\\system32', '/绝对/路径', 'a/../b']) {
    const part = chapterFilenamePart(evil);
    assert.ok(!part.includes('/') && !part.includes('\\'), `${evil} → ${part} 不应含路径分隔符`);
    assert.ok(!part.startsWith('.') && !part.startsWith('-'), `${evil} → ${part} 不应以 . / - 开头`);
    assert.ok(!part.endsWith('.') && !part.endsWith('-'), `${evil} → ${part} 不应以 . / - 结尾`);
  }
  assert.equal(chapterFilenamePart('../../etc/passwd'), 'etc-passwd');
});

test('文件名兜底：标题为空 / 纯空白 / 仅非法字符 / 缺失时用「未命名章节」', () => {
  assert.equal(CHAPTER_FILENAME_FALLBACK, '未命名章节');
  for (const empty of ['', '   ', null, undefined, 123, {}, '...', '///', ' - . - ']) {
    assert.equal(
      chapterFilenamePart(empty),
      '未命名章节',
      `title=${JSON.stringify(empty)} 应兜底为未命名章节`,
    );
  }
  assert.equal(chapterExportFilename({ title: '' }, 'md'), '未命名章节.md');
  assert.equal(chapterExportFilename({ title: '' }, 'txt'), '未命名章节.txt');
  assert.equal(chapterExportFilename(undefined), '未命名章节.md');
  assert.equal(chapterExportFilename(null, 'txt'), '未命名章节.txt');
});

test('chapterExportFilename：`<章节标题>.<ext>`，未做 URI 编码；format 非法按 md', () => {
  assert.equal(chapterExportFilename({ title: '风起' }, 'md'), '风起.md');
  assert.equal(chapterExportFilename({ title: '风起' }, 'txt'), '风起.txt');
  assert.equal(chapterExportFilename({ title: '风起' }), '风起.md');
  assert.equal(chapterExportFilename({ title: '风起' }, 'HTML'), '风起.md');
  assert.equal(chapterExportFilename({ title: '第一章 启程' }, 'md'), '第一章-启程.md');
});

test('buildChapterExport 的 filename 已 encodeURIComponent，asciiFilename 为纯 ASCII 兜底', () => {
  const out = buildChapterExport(chapter, 'md');

  assert.equal(decodeURIComponent(out.filename), '风起.md');
  assert.equal(out.filename, encodeURIComponent('风起.md'));
  assert.ok(!/\s/.test(out.filename), 'filename 中不应出现未编码的空格');

  // 纯中文标题：ASCII 兜底退回 chapter。<ext>。
  assert.match(out.asciiFilename, /^[\x20-\x7e]+$/u);
  assert.equal(out.asciiFilename, 'chapter.md');

  // 含 ASCII 的标题保留 ASCII 部分。
  assert.equal(buildChapterExport({ title: 'Chapter 1' }, 'md').asciiFilename, 'Chapter-1.md');
  assert.equal(buildChapterExport({ title: '第1章 Act' }, 'md').asciiFilename, '1-Act.md');
  assert.equal(buildChapterExport({ title: '风起' }, 'txt').asciiFilename, 'chapter.txt');

  // txt 扩展名同步。
  assert.equal(decodeURIComponent(buildChapterExport(chapter, 'txt').filename), '风起.txt');
});
