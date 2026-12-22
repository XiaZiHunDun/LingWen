import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

/**
 * PATCH /api/chapters/[id] 乐观锁 API 验收：
 * 带正确 version → 200 且 version +1；带过期 version → 409 + conflict 标记 + 当前行，
 * 并且不覆盖已被其他页面写入的新正文。
 */
test('PATCH /api/chapters/[id]：正确 version 保存成功，过期 version 返回 409 且不覆盖', () => {
  const script = fileURLToPath(new URL('./support/chapter-api-check.mjs', import.meta.url));
  const output = execFileSync(
    process.execPath,
    ['--experimental-strip-types', '--no-warnings', script],
    { encoding: 'utf8' },
  );
  const result = JSON.parse(output.trim().split('\n').at(-1) ?? '{}');

  assert.equal(result.saved.status, 200);
  assert.equal(result.saved.version, 2);
  assert.equal(result.saved.content, '第一次保存');

  assert.equal(result.conflict.status, 409);
  assert.equal(result.conflict.flag, true);
  assert.equal(result.conflict.version, 2);
  assert.equal(result.conflict.content, '第一次保存');
  assert.match(String(result.conflict.error), /章节已被其他页面更新/);

  assert.equal(result.latest.version, 2);
  assert.equal(result.latest.content, '第一次保存');
});
