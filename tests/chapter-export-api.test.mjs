import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

/** 从 Content-Disposition 里解出 `filename*=UTF-8''<encoded>` 的原始文件名。 */
function rfc5987Filename(disposition) {
  const encoded = String(disposition).split("UTF-8''")[1] ?? '';
  return decodeURIComponent(encoded);
}

/**
 * GET /api/chapters/[id]/export 路由验收（子进程里直接调用路由函数）：
 * 200 导出 Markdown 正文与响应头（Content-Type / Content-Disposition 的 filename 与 filename*）；
 * 非法 id → 400；章节不存在 → 404。
 */
test('GET /api/chapters/[id]/export：200 导出正文与响应头 / 400 / 404', () => {
  const script = fileURLToPath(new URL('./support/chapter-export-api-check.mjs', import.meta.url));
  const output = execFileSync(
    process.execPath,
    ['--experimental-strip-types', '--no-warnings', script],
    { encoding: 'utf8' },
  );
  const result = JSON.parse(output.trim().split('\n').at(-1) ?? '{}');

  // —— 成功导出（缺省 format = md）：正文 ——
  const ok = result.ok;
  assert.equal(ok.status, 200);
  assert.equal(ok.contentType, 'text/markdown; charset=utf-8');
  assert.equal(ok.raw, '# 风起\n\n> 卷：第一卷\n\n正文第一段。\n正文第二段。\n');
  assert.ok(ok.raw.startsWith('# 风起'), '首行应为 `# <章节标题>`');
  assert.ok(ok.raw.includes('> 卷：第一卷'), '有卷名时应标注卷信息');

  // —— 响应头：attachment + ASCII filename + RFC 5987 filename* ——
  const disposition = String(ok.disposition);
  assert.match(disposition, /^attachment; /);
  assert.match(disposition, /filename="[\x20-\x7e]+"/, '应带纯 ASCII 兜底 filename');
  assert.match(disposition, /filename\*=UTF-8''/, '应带 RFC 5987 的 filename*');
  assert.equal(rfc5987Filename(disposition), '风起.md');
  assert.match(disposition, /filename="chapter\.md"/, '纯中文标题的 ASCII 兜底名为 chapter.md');

  // —— 无卷章节：不输出卷信息行 ——
  assert.equal(result.noVolume.status, 200);
  assert.equal(result.noVolume.raw, '# 第二夜\n\n无卷正文。\n');
  assert.equal(rfc5987Filename(result.noVolume.disposition), '第二夜.md');

  // —— 显式 txt：text/plain + .txt 文件名 ——
  assert.equal(result.okTxt.status, 200);
  assert.equal(result.okTxt.contentType, 'text/plain; charset=utf-8');
  assert.equal(result.okTxt.raw, '风起\n\n卷：第一卷\n\n正文第一段。\n正文第二段。\n');
  assert.equal(rfc5987Filename(result.okTxt.disposition), '风起.txt');

  // —— 非法 format 回落 md（与缺省一致） ——
  assert.equal(result.badFormat.status, 200);
  assert.equal(result.badFormat.contentType, 'text/markdown; charset=utf-8');
  assert.equal(result.badFormat.raw, ok.raw);

  // —— 400：章节 id 非法 ——
  assert.equal(result.badId.status, 400);
  assert.equal(typeof result.badId.error, 'string');
  assert.ok(result.badId.contentType.includes('application/json'));
  assert.ok(result.badId.disposition === '');

  // —— 404：章节不存在 ——
  assert.equal(result.notFound.status, 404);
  assert.equal(typeof result.notFound.error, 'string');
  assert.ok(result.notFound.contentType.includes('application/json'));
});

/** 页面验收：编辑器操作栏提供「导出本章」按钮，点击触发单章导出下载。 */
test('章节页：编辑器操作栏包含「导出本章」按钮并触发单章导出下载', () => {
  const pageSource = readFileSync(
    new URL('../src/app/books/[id]/page.tsx', import.meta.url),
    'utf8',
  );
  assert.match(pageSource, /导出本章/);
  // 仅选中章节时渲染：按钮位于 selectedChapter !== null 分支内，并拼出导出路由地址。
  assert.match(pageSource, /\/api\/chapters\/\$\{selectedChapter\.id\}\/export\?format=md/);
  // 不再保留旧的多余后缀文案，避免同一功能出现两个名字。
  assert.doesNotMatch(pageSource, /导出本章 MD/);
});
