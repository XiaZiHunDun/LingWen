import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { test } from 'node:test';

/** 极简 ZIP 解析：按 central directory 取条目名与解压后的原始字节。 */
function readZipRaw(buffer) {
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
    entries.set(name, Buffer.from(data));
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** 文本视图：条目名 → 解压后的 utf8 文本。 */
function readZip(buffer) {
  const entries = new Map();
  for (const [name, data] of readZipRaw(buffer)) entries.set(name, data.toString('utf8'));
  return entries;
}

/** 内联 1x1 红色 PNG（70 字节）：与 support 脚本里写盘的那张逐字节一致。 */
const COVER_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
  'base64',
);

/** 取 EPUB 响应（base64）解出的 ZIP 条目表。 */
function epubEntries(response) {
  assert.equal(response.status, 200);
  return readZip(Buffer.from(response.base64, 'base64'));
}

/**
 * 生产导出链路验收：repo.getBookExport 聚合卷实体 → GET /api/books/[id]/export?format=epub
 * 把 aggregate.volumes 传给 buildBookEpub，EPUB 的 volume-N.xhtml 卷扉页带上卷实体简介段落。
 */
test('导出 EPUB 注入卷实体简介：volume-1.xhtml 含卷扉页简介，volume-2.xhtml 仍只有 h1', () => {
  const script = fileURLToPath(
    new URL('./support/book-export-epub-volume-check.mjs', import.meta.url),
  );
  const output = execFileSync(
    process.execPath,
    ['--experimental-strip-types', '--no-warnings', script],
    { encoding: 'utf8' },
  );
  const result = JSON.parse(output.trim().split('\n').at(-1) ?? '{}');

  // —— 1. repo.getBookExport 聚合出卷实体（含 summary），与 GET /api/books/[id]/volumes 同源 ——
  assert.deepEqual(result.volumeTitles, ['第一卷 风起', '第二卷 云涌']);
  assert.equal(result.volumesSummary[0], '风起于青萍之末。\n\n少年负剑出山。');
  assert.equal(result.volumesSummary[1], null);
  // 卷实体 coverPath 也随 aggregate.volumes 一起聚合（第一卷有图，第二卷指向不存在的文件）
  assert.equal(result.volumesCoverPath[0], result.coverPath);
  assert.equal(result.volumesCoverPath[1]?.endsWith('not-exists.png'), true);

  // —— 2. 路由响应头：EPUB 二进制 ——
  const epub = result.epub;
  assert.equal(epub.status, 200);
  assert.equal(epub.contentType, 'application/epub+zip');
  assert.match(String(epub.disposition), /^attachment; /);

  // —— 3. volume-1.xhtml：扉页容器 + 卷名 + 两段简介 ——
  const entries = epubEntries(epub);
  const volume1 = entries.get('OEBPS/volume-1.xhtml');
  assert.ok(volume1 !== undefined, '应有 OEBPS/volume-1.xhtml');
  assert.ok(volume1.includes('epub:type="titlepage"'), '卷扉页容器应带 epub:type="titlepage"');
  assert.ok(volume1.includes('<h1>第一卷 风起</h1>'));
  assert.ok(volume1.includes('<p>风起于青萍之末。</p>'), '第一段简介（来自 volumes.summary）应输出为 <p>');
  assert.ok(volume1.includes('<p>少年负剑出山。</p>'), '第二段简介应输出为 <p>');

  // —— 4. volume-2.xhtml：无 summary（NULL）→ 退化为旧版仅 <h1> ——
  const volume2 = entries.get('OEBPS/volume-2.xhtml');
  assert.ok(volume2 !== undefined, '应有 OEBPS/volume-2.xhtml');
  assert.equal(volume2.includes('<body><h1>第二卷 云涌</h1></body>'), true);
  assert.ok(!volume2.includes('titlepage'), '无简介的卷不应输出扉页容器');
  assert.ok(!volume2.includes('<p>'), '无简介的卷不应输出段落');

  const opf = entries.get('OEBPS/content.opf') ?? '';

  // —— 4b. 卷封面：第一卷 coverPath 指向真实 PNG → 图片进 OEBPS/images/，扉页插 img ——
  assert.ok(volume1.includes('<img src="images/volume-cover-1.png" alt="第一卷 风起"/>'), '卷扉页应插封面 img');
  assert.ok(
    volume1.indexOf('<img ') < volume1.indexOf('<h1>第一卷 风起</h1>'),
    '封面 img 应位于 <h1> 之前',
  );
  assert.ok(volume1.includes('epub:type="titlepage"'), '插 img 不得破坏扉页容器');
  const rawEntries = readZipRaw(Buffer.from(epub.base64, 'base64'));
  assert.deepEqual(
    rawEntries.get('OEBPS/images/volume-cover-1.png'),
    COVER_PNG,
    '包内图片字节应与 coverPath 指向的文件逐字节一致',
  );
  assert.deepEqual(
    [...rawEntries.keys()].filter((name) => name.startsWith('OEBPS/images/')),
    ['OEBPS/images/volume-cover-1.png'],
    '只有存在的封面进包',
  );
  assert.ok(
    opf.includes('<item id="cover-1" href="images/volume-cover-1.png" media-type="image/png"/>'),
    'manifest 应登记封面图片条目',
  );

  // —— 4c. 第二卷 coverPath 文件缺失 → 跳过该卷封面，导出依然成功（status 200） ——
  assert.ok(!volume2.includes('<img'), '缺文件的卷二不得插 img（也不得报错）');
  assert.ok(!opf.includes('volume-cover-2'), '缺文件的卷二不得进 manifest');

  // —— 5. 目录 / 阅读顺序不受扉页影响，简介不进 nav ——
  const spineStart = opf.indexOf('<spine>');
  const spine = opf.slice(spineStart, opf.indexOf('</spine>', spineStart));
  assert.deepEqual(
    [...spine.matchAll(/idref="([^"]+)"/gu)].map((m) => m[1]),
    ['volume-1', 'chapter-1', 'chapter-2', 'volume-2', 'chapter-3'],
  );
  const nav = entries.get('OEBPS/nav.xhtml') ?? '';
  assert.ok(nav.includes('第一卷 风起'));
  assert.ok(nav.includes('第二卷 云涌'));
  assert.ok(!nav.includes('风起于青萍之末'), '卷简介不应出现在 nav 目录中');

  // —— 6. 回归：全书无卷时仍是旧版平铺，不含卷文档与扉页 ——
  const plain = epubEntries(result.plainEpub);
  assert.deepEqual(
    [...plain.keys()].filter((name) => name.includes('volume-')),
    [],
    '无卷书不应产出卷文档',
  );
  assert.ok(plain.get('OEBPS/chapter-1.xhtml')?.includes('第 1 章 独章'));
  assert.ok(![...plain.values()].some((xml) => xml.includes('titlepage')));
  assert.deepEqual(
    [...plain.keys()].filter((name) => name.startsWith('OEBPS/images/')),
    [],
    '无卷书不应产出 images/ 条目',
  );

  // —— 7. 验收写盘的临时封面文件已清理（不在仓库里留验证产物） ——
  assert.equal(existsSync(result.coverPath), false, '临时封面文件应已清理');
});
