import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { test } from 'node:test';

/** 从 Content-Disposition 里解出 `filename*=UTF-8''<encoded>` 的原始文件名。 */
function rfc5987Filename(disposition) {
  const encoded = String(disposition).split("UTF-8''")[1] ?? '';
  return decodeURIComponent(encoded);
}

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

/** 取路由返回的 ZIP 条目（成功响应在 support 脚本里以 base64 传出）。 */
function zipEntries(response) {
  assert.equal(response.status, 200);
  return readZip(Buffer.from(response.base64, 'base64'));
}

/**
 * GET /api/books/[id]/export/bundle 路由验收（子进程里直接调用路由函数）：
 * 200 ZIP 响应头（Content-Type / Content-Disposition 双文件名）与包内结构、
 * 空书、含卷章节、include=outline,bible 附录、非法 format 回落 zip、400 / 404。
 */
test('GET /api/books/[id]/export/bundle：200 ZIP 结构 / 附录 / 空书 / 400 / 404', () => {
  const script = fileURLToPath(
    new URL('./support/book-md-bundle-api-check.mjs', import.meta.url),
  );
  const output = execFileSync(
    process.execPath,
    ['--experimental-strip-types', '--no-warnings', script],
    { encoding: 'utf8' },
  );
  const result = JSON.parse(output.trim().split('\n').at(-1) ?? '{}');

  // —— 成功导出（format=zip）：响应头 ——
  const ok = result.ok;
  assert.equal(ok.status, 200);
  assert.equal(ok.contentType, 'application/zip');
  const disposition = String(ok.disposition);
  assert.match(disposition, /^attachment; /);
  assert.match(disposition, /filename="[\x20-\x7e]+"/, '应带纯 ASCII 兜底 filename');
  assert.match(disposition, /filename\*=UTF-8''/, '应带 RFC 5987 的 filename*');
  assert.equal(rfc5987Filename(disposition), '三卷书-md.zip');
  assert.match(disposition, /filename="book-md\.zip"/);

  // —— 包内结构：README + 按卷分目录的每章 .md，未勾选附录时无附录文件 ——
  const entries = zipEntries(ok);
  assert.deepEqual([...entries.keys()], [
    'README.md',
    'volumes/01/001.md',
    'volumes/01/002.md',
    'chapters/003.md',
  ]);
  assert.ok(entries.get('README.md').startsWith('# 三卷书\n'));
  assert.ok(entries.get('README.md').includes('- [第 1 章 起点](volumes/01/001.md)'));
  assert.ok(entries.get('README.md').includes('- [第 3 章 插曲](chapters/003.md)'));
  assert.ok(!entries.get('README.md').includes('附录'));
  assert.equal(
    entries.get('volumes/01/001.md'),
    '# 起点\n\n> 卷：第一卷 风起\n\n第一段。\n第二段。\n',
  );
  assert.equal(entries.get('chapters/003.md'), '# 插曲\n\n无卷正文。\n');

  // —— include=outline,bible：与整书导出一致，附带两篇附录文件与 README 链接 ——
  const withAppendix = zipEntries(result.withAppendix);
  assert.deepEqual([...withAppendix.keys()], [
    'README.md',
    'volumes/01/001.md',
    'volumes/01/002.md',
    'chapters/003.md',
    'appendix-outline.md',
    'appendix-bible.md',
  ]);
  assert.ok(withAppendix.get('README.md').includes('- [附录：大纲](appendix-outline.md)'));
  assert.ok(withAppendix.get('README.md').includes('- [附录：设定集](appendix-bible.md)'));
  assert.equal(
    withAppendix.get('appendix-outline.md'),
    '## 附录：大纲\n\n- 第 1 条 起承转合：开局\n',
  );
  assert.equal(
    withAppendix.get('appendix-bible.md'),
    '## 附录：设定集\n\n- [人物] 张三：主角\n',
  );

  // —— include 只写一个 / 未知值：只生成对应附录 ——
  const outlineOnly = zipEntries(result.outlineOnly);
  assert.deepEqual([...outlineOnly.keys()].slice(-1), ['appendix-outline.md']);
  assert.ok(!outlineOnly.has('appendix-bible.md'));

  // —— 空书：只有 README，仍带统计与占位 ——
  const empty = zipEntries(result.empty);
  assert.deepEqual([...empty.keys()], ['README.md']);
  assert.ok(empty.get('README.md').startsWith('# 空书\n'));
  assert.ok(empty.get('README.md').includes('共 0 章，总字数 0 字。'));
  assert.ok(empty.get('README.md').includes('（暂无章节）'));

  // —— 非法 / 缺省 format：一律回落 zip，内容一致 ——
  for (const fallback of [result.noFormat, result.badFormat]) {
    assert.equal(fallback.status, 200);
    assert.equal(fallback.contentType, 'application/zip');
    assert.deepEqual([...zipEntries(fallback).keys()], [...entries.keys()]);
  }

  // —— 400：书籍 id 非法（JSON 错误体、无 Content-Disposition） ——
  assert.equal(result.badId.status, 400);
  assert.ok(result.badId.contentType.includes('application/json'));
  assert.equal(typeof result.badId.error, 'string');
  assert.equal(result.badId.disposition, '');

  // —— 404：书籍不存在 ——
  assert.equal(result.notFound.status, 404);
  assert.ok(result.notFound.contentType.includes('application/json'));
  assert.equal(typeof result.notFound.error, 'string');
  assert.equal(result.notFound.disposition, '');
});

/** 页面验收：工作台导出区提供「导出 MD 包（ZIP）」按钮，并遵循附录勾选状态。 */
test('工作台：导出区包含「导出 MD 包（ZIP）」按钮并带上 include 参数', () => {
  const pageSource = readFileSync(
    new URL('../src/app/books/[id]/page.tsx', import.meta.url),
    'utf8',
  );
  assert.match(pageSource, /导出 MD 包（ZIP）/);
  assert.match(
    pageSource,
    /href=\{`\/api\/books\/\$\{bookId\}\/export\/bundle\?format=zip\$\{exportAppendixQuery\}`\}/,
  );
});
