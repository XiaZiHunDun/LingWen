import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

/**
 * GET /api/chapters/[id]/revisions/[revisionId]/export 路由验收（子进程里直接调用路由函数）：
 * 成功 200（text/markdown; charset=utf-8，响应体为快照 content）；
 * 章节 / 版本不存在或版本不属于该章节 → 404；章节 id 非法 → 400。
 */
test('GET /api/chapters/[id]/revisions/[revisionId]/export：200 / 400 / 404', () => {
  const script = fileURLToPath(
    new URL('./support/chapter-revision-export-api-check.mjs', import.meta.url),
  );
  const output = execFileSync(
    process.execPath,
    ['--experimental-strip-types', '--no-warnings', script],
    { encoding: 'utf8' },
  );
  const result = JSON.parse(output.trim().split('\n').at(-1) ?? '{}');

  // 成功导出
  assert.equal(result.ok.status, 200);
  assert.equal(result.ok.contentType, 'text/markdown; charset=utf-8');
  assert.equal(result.ok.raw, '# 快照正文\n\n第一段。');
  assert.match(String(result.ok.disposition), /^attachment; filename\*=UTF-8''/);
  const encodedName = String(result.ok.disposition).split("UTF-8''")[1] ?? '';
  const filename = decodeURIComponent(encodedName);
  assert.match(filename, /^第一章-启程-.*\.md$/);

  // 404：章节 / 版本不存在 / 版本属于别的章节
  assert.equal(result.chapterNotFound.status, 404);
  assert.equal(typeof result.chapterNotFound.error, 'string');
  assert.equal(result.revisionNotFound.status, 404);
  assert.equal(typeof result.revisionNotFound.error, 'string');
  assert.equal(result.wrongChapter.status, 404);
  assert.equal(typeof result.wrongChapter.error, 'string');

  // 400：章节 id 非法
  assert.equal(result.badId.status, 400);
  assert.equal(typeof result.badId.error, 'string');
});

/**
 * 页面验收：版本预览区提供「导出该版本」按钮，且点击后以 .md 文件下载预览内容。
 */
test('章节页：版本预览区包含「导出该版本」按钮并触发 .md 下载', () => {
  const pageSource = readFileSync(
    new URL('../src/app/books/[id]/page.tsx', import.meta.url),
    'utf8',
  );
  assert.match(pageSource, /导出该版本/);
  assert.match(pageSource, /handleExportRevision/);
  assert.match(pageSource, /link\.download = filename/);
  assert.match(pageSource, /\.md`/);
});
