import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { test } from 'node:test';

/** 极简 ZIP 解析：按 central directory 取条目名与解压后的文本。 */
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

  // —— 5. 目录 / 阅读顺序不受扉页影响，简介不进 nav ——
  const opf = entries.get('OEBPS/content.opf') ?? '';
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
});
