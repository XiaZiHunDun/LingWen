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

// —————————————— EPUB 卷封面（options.volumeCovers） ——————————————

/** 内联 1x1 红色 PNG（70 字节）作为卷封面 fixture。 */
const COVER_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
const COVER_PNG = Buffer.from(COVER_PNG_BASE64, 'base64');

/** 取单个条目的原始字节（不存在时返回 null）：用于校验图片字节原样进包。 */
function epubEntryBytes(buffer, name) {
  let offset = 0;
  while (offset + 30 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const nameLen = buffer.readUInt16LE(offset + 26);
    const extraLen = buffer.readUInt16LE(offset + 28);
    const entryName = buffer.toString('ascii', offset + 30, offset + 30 + nameLen);
    const start = offset + 30 + nameLen + extraLen;
    const raw = buffer.subarray(start, start + compressedSize);
    if (entryName === name) return method === 8 ? inflateRawSync(raw) : Buffer.from(raw);
    offset = start + compressedSize;
  }
  return null;
}

/**
 * 条目表快照：抹平每次构建都不同的 dcterms:modified 时间戳与随机 book-id UUID，
 * 便于逐条目比对「无封面路径与旧输出一致」。
 */
function epubSnapshot(buffer) {
  return epubEntries(buffer).map((entry) => ({
    name: entry.name,
    data: entry.data
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z/gu, '<TS>')
      .replace(/urn:uuid:[0-9a-f-]+/gu, 'urn:uuid:<UUID>'),
  }));
}

test('epub 卷封面：volumeCovers 把图片写进 OEBPS/images/，对应卷扉页出现 img src', () => {
  const { buffer } = buildBookEpub(
    { book, chapters, volumes },
    {
      volumeCovers: [
        { matchKey: '第一卷 风起', href: 'images/vol-1-cover.png', data: COVER_PNG_BASE64 },
      ],
    },
  );

  // —— 1. zip 里出现 OEBPS/images/ 下的图片条目，且字节与 fixture 逐字节一致 ——
  const names = epubEntries(buffer).map((entry) => entry.name);
  assert.ok(names.includes('OEBPS/images/vol-1-cover.png'), '应产出封面图片条目');
  assert.deepEqual(
    names.filter((name) => name.startsWith('OEBPS/images/')),
    ['OEBPS/images/vol-1-cover.png'],
    '只应有第一卷的一张封面',
  );
  assert.deepEqual(epubEntryBytes(buffer, 'OEBPS/images/vol-1-cover.png'), COVER_PNG);

  // —— 2. volume-1.xhtml：img 插在扉页容器内、<h1> 之前，简介段落不受影响 ——
  const volume1 = epubEntryText(buffer, 'OEBPS/volume-1.xhtml') ?? '';
  assert.ok(
    volume1.includes(
      '<section epub:type="titlepage"><img src="images/vol-1-cover.png" alt="第一卷 风起"/><h1>第一卷 风起</h1>',
    ),
    'img 应在卷扉页容器内且位于 <h1> 之前，alt 取卷标题',
  );
  assert.ok(volume1.includes('<p>风起于青萍之末。</p>'));
  assert.ok(volume1.includes('<p>少年负剑出山。</p>'));

  // —— 3. 无封面的卷二保持旧输出（只有 h1） ——
  assert.equal(
    epubEntryText(buffer, 'OEBPS/volume-2.xhtml')?.includes('<body><h1>第二卷 云涌</h1></body>'),
    true,
  );
  assert.ok(!epubText(buffer).includes('images/vol-2'), '未提供封面的卷不得出现 img');

  // —— 4. manifest 登记图片条目（media-type 按扩展名判定），spine / nav 顺序不变 ——
  const opf = epubEntryText(buffer, 'OEBPS/content.opf') ?? '';
  assert.ok(opf.includes('<item id="cover-1" href="images/vol-1-cover.png" media-type="image/png"/>'));
  assert.deepEqual(spineOrder(opf), [
    'volume-1',
    'chapter-1',
    'chapter-2',
    'volume-2',
    'chapter-3',
  ]);
  assert.deepEqual(navHrefs(epubEntryText(buffer, 'OEBPS/nav.xhtml') ?? ''), [
    'volume-1.xhtml',
    'chapter-1.xhtml',
    'chapter-2.xhtml',
    'volume-2.xhtml',
    'chapter-3.xhtml',
  ]);
});

test('epub 卷封面：支持 Buffer / 裸文件名 href / 原始 match_key，mediaType 显式值优先', () => {
  const { buffer } = buildBookEpub(
    { book, chapters, volumes },
    {
      volumeCovers: [
        // Buffer 数据 + 只给文件名（自动落到 images/ 下）+ 匹配键带首尾空白（volumeMatchKey 口径）
        { matchKey: ' 第一卷 风起 ', href: 'vol1.jpeg', data: COVER_PNG },
        // 原始列名 match_key + `./` 前缀 + 显式 mediaType（覆盖未知扩展名的兜底值）
        {
          match_key: '第二卷 云涌',
          href: './images/deep/vol2.cover',
          data: COVER_PNG_BASE64,
          mediaType: 'image/png',
        },
      ],
    },
  );

  const names = epubEntries(buffer).map((entry) => entry.name);
  assert.deepEqual(
    names.filter((name) => name.startsWith('OEBPS/images/')),
    ['OEBPS/images/vol1.jpeg', 'OEBPS/images/deep/vol2.cover'],
    'href 应归一到 OEBPS/images/ 下',
  );

  const volume1 = epubEntryText(buffer, 'OEBPS/volume-1.xhtml') ?? '';
  assert.ok(volume1.includes('<img src="images/vol1.jpeg" alt="第一卷 风起"/>'));
  // 卷二无简介：body 仍只有 img + h1
  const volume2 = epubEntryText(buffer, 'OEBPS/volume-2.xhtml') ?? '';
  assert.equal(
    volume2.includes('<body><img src="images/deep/vol2.cover" alt="第二卷 云涌"/><h1>第二卷 云涌</h1></body>'),
    true,
  );

  const opf = epubEntryText(buffer, 'OEBPS/content.opf') ?? '';
  assert.ok(opf.includes('<item id="cover-1" href="images/vol1.jpeg" media-type="image/jpeg"/>'));
  assert.ok(
    opf.includes('<item id="cover-2" href="images/deep/vol2.cover" media-type="image/png"/>'),
    '显式 mediaType 应优先于扩展名兜底',
  );
});

test('epub 卷封面：两卷各有封面时按 matchKey 对齐到各自的 volume-N 文档', () => {
  const { buffer } = buildBookEpub(
    { book, chapters, volumes },
    {
      volumeCovers: [
        { matchKey: '第二卷 云涌', href: 'images/vol-2.png', data: COVER_PNG_BASE64 },
        { matchKey: '第一卷 风起', href: 'images/vol-1.png', data: COVER_PNG_BASE64 },
      ],
    },
  );

  const volume1 = epubEntryText(buffer, 'OEBPS/volume-1.xhtml') ?? '';
  const volume2 = epubEntryText(buffer, 'OEBPS/volume-2.xhtml') ?? '';
  assert.ok(volume1.includes('<img src="images/vol-1.png" alt="第一卷 风起"/>'));
  assert.ok(!volume1.includes('images/vol-2.png'), '卷一不得拿到卷二的封面');
  assert.ok(volume2.includes('<img src="images/vol-2.png" alt="第二卷 云涌"/>'));
  assert.ok(!volume2.includes('images/vol-1.png'), '卷二不得拿到卷一的封面');
  // 章节文档不受影响
  for (const chapter of ['OEBPS/chapter-1.xhtml', 'OEBPS/chapter-2.xhtml', 'OEBPS/chapter-3.xhtml']) {
    assert.ok(!(epubEntryText(buffer, chapter) ?? '').includes('<img'), `${chapter} 不应插封面`);
  }
  const opf = epubEntryText(buffer, 'OEBPS/content.opf') ?? '';
  assert.ok(opf.includes('<item id="cover-1" href="images/vol-2.png" media-type="image/png"/>'));
  assert.ok(opf.includes('<item id="cover-2" href="images/vol-1.png" media-type="image/png"/>'));
});

test('epub 卷封面：同 matchKey / 同 href 只保留第一条，不产出重复 zip 条目', () => {
  const { buffer } = buildBookEpub(
    { book, chapters, volumes },
    {
      volumeCovers: [
        { matchKey: '第一卷 风起', href: 'images/dup.png', data: COVER_PNG_BASE64 },
        { matchKey: '第一卷 风起', href: 'images/dup.png', data: COVER_PNG_BASE64 },
        { matchKey: '第一卷 风起', href: 'images/other.png', data: COVER_PNG_BASE64 },
        { matchKey: '第二卷 云涌', href: 'images/dup.png', data: COVER_PNG_BASE64 },
      ],
    },
  );

  const names = epubEntries(buffer).map((entry) => entry.name);
  assert.deepEqual(
    names.filter((name) => name.startsWith('OEBPS/images/')),
    ['OEBPS/images/dup.png'],
    '重复的 matchKey / href 应被剔除（只留第一条）',
  );
  assert.equal(names.filter((name) => name === 'OEBPS/images/dup.png').length, 1);
  assert.equal(
    epubEntryText(buffer, 'OEBPS/volume-2.xhtml')?.includes('<body><h1>第二卷 云涌</h1></body>'),
    true,
    'href 已被卷占用时，另一卷不应抢到同一个图片条目',
  );
  const opf = epubEntryText(buffer, 'OEBPS/content.opf') ?? '';
  assert.ok(!opf.includes('cover-2'), '只应有一个封面条目进 manifest');
});

test('epub 卷封面：不传 / 条目缺数据 / 非法条目 → 行为与现状完全一致且不报错', () => {
  const baseline = epubSnapshot(buildBookEpub({ book, chapters, volumes }).buffer);
  const invalidCases = {
    '未传 volumeCovers': undefined,
    'volumeCovers 为空数组': [],
    'volumeCovers 不是数组': 'images/a.png',
    '条目不是对象': ['images/a.png', null, 7],
    '缺 data 字段': [{ matchKey: '第一卷 风起', href: 'images/a.png' }],
    'data 为空串': [{ matchKey: '第一卷 风起', href: 'images/a.png', data: '   ' }],
    'data 为空 Buffer': [{ matchKey: '第一卷 风起', href: 'images/a.png', data: Buffer.alloc(0) }],
    'data 类型不符': [{ matchKey: '第一卷 风起', href: 'images/a.png', data: 42 }],
    'matchKey 空白': [{ matchKey: '   ', href: 'images/a.png', data: COVER_PNG_BASE64 }],
    'matchKey 缺失': [{ href: 'images/a.png', data: COVER_PNG_BASE64 }],
    'href 空白': [{ matchKey: '第一卷 风起', href: '  ', data: COVER_PNG_BASE64 }],
    'href 含 ..': [{ matchKey: '第一卷 风起', href: '../evil.png', data: COVER_PNG_BASE64 }],
  };

  for (const [name, volumeCovers] of Object.entries(invalidCases)) {
    const options = volumeCovers === undefined ? undefined : { volumeCovers };
    const { buffer } = buildBookEpub({ book, chapters, volumes }, options);
    assert.deepEqual(epubSnapshot(buffer), baseline, `${name}：输出应与基线（无封面）逐条目一致`);
    assert.ok(
      !epubEntries(buffer).some((entry) => entry.name.startsWith('OEBPS/images/')),
      `${name}：不得产出 images/ 条目`,
    );
    assert.ok(!epubText(buffer).includes('<img'), `${name}：不得插 img`);
    assert.ok(!(epubEntryText(buffer, 'OEBPS/content.opf') ?? '').includes('image/'), `${name}：manifest 不得多出图片条目`);
  }
});
