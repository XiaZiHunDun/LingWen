import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

/**
 * 卷目标字数 API 验收（真实调用路由处理函数，见 support/volume-target-api-check.mjs）：
 *   - GET /api/books/[id]/volumes 返回的卷实体带 target_word_count（未设置为 null）；
 *   - PATCH /api/volumes/[id] 可写 targetWordCount（正整数 / 整数字符串 / 0 / null 清空）；
 *   - 只改 summary 时不丢已设的目标字数；
 *   - 负数 / 小数 / 非数字字符串 / 空串 / 布尔 / 对象 / 数组一律 400 且不落库，
 *     同一请求里的其它字段也不落库。
 */
const script = fileURLToPath(new URL('./support/volume-target-api-check.mjs', import.meta.url));
const output = execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', script], {
  encoding: 'utf8',
});
const result = JSON.parse(output.trim().split('\n').at(-1) ?? '{}');

const ERROR_TEXT = 'targetWordCount 必须是非负整数或 null';

test('GET /api/books/[id]/volumes 返回 target_word_count，未设置时为 null', () => {
  assert.equal(result.initialTargets.first, null);
  assert.equal(result.initialTargets.second, null);
});

test('PATCH /api/volumes/[id]：合法 targetWordCount 落库并可读回', () => {
  // 正整数
  assert.equal(result.setNumber.status, 200);
  assert.equal(result.setNumber.body.volume.target_word_count, 150000);
  assert.equal(result.afterNumber, 150000);

  // 整数字符串（与项目其它数值字段口径一致）
  assert.equal(result.setString.status, 200);
  assert.equal(result.setString.body.volume.target_word_count, 90000);
  assert.equal(result.afterString, 90000);

  // 0 是合法值（>= 0），不当作清空
  assert.equal(result.setZero.status, 200);
  assert.equal(result.setZero.body.volume.target_word_count, 0);
  assert.equal(result.afterZero, 0);

  // null 清空目标
  assert.equal(result.clearNull.status, 200);
  assert.equal(result.clearNull.body.volume.target_word_count, null);
  assert.equal(result.afterClear, null);
});

test('PATCH /api/volumes/[id]：只改 summary 时不丢已设的 target_word_count', () => {
  assert.equal(result.summaryOnly.status, 200);
  assert.equal(result.summaryOnly.body.volume.summary, '第一卷简介');
  assert.equal(result.summaryOnly.body.volume.target_word_count, 60000);
  assert.equal(result.afterSummaryOnly, 60000);
});

test('PATCH /api/volumes/[id]：非法 targetWordCount 一律 400 且不落库', () => {
  for (const [name, res] of Object.entries(result.invalid)) {
    assert.equal(res.status, 400, `${name} 应返回 400`);
    assert.equal(res.body.error, ERROR_TEXT, `${name} 的错误文案应统一`);
  }
  // 一串非法请求之后，先前设的 30000 原样保留，其它卷也不受影响
  assert.equal(result.afterInvalid, 30000);
  assert.equal(result.secondTarget, null);
});

test('PATCH /api/volumes/[id]：校验失败时同一请求里的其它字段也不落库', () => {
  assert.equal(result.mixedInvalid.status, 400);
  assert.equal(result.mixedInvalid.body.error, ERROR_TEXT);
  // 先前写入的 summary 保持为『第一卷简介』，非法请求里的『不应该写入』没落库
  assert.equal(result.mixedSummary, '第一卷简介');
});
