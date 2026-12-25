import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

/**
 * 卷状态 API 验收（真实调用路由处理函数，见 support/volume-status-api-check.mjs）：
 *   - GET /api/books/[id]/volumes 返回的卷实体带 status（未设置为 null）；
 *   - GET /api/volumes/[id] 返回的卷实体带 status；
 *   - PATCH /api/volumes/[id] 可写 status（planning / writing / finalized / null 清空）；
 *   - 只改 summary 时不丢已设的 status，只改 status 时不丢目标字数；
 *   - draft / 空串 / 大写 / 数字 / 布尔 / 对象 / 数组一律 400 且不落库，
 *     同一请求里的其它字段也不落库。
 */
const script = fileURLToPath(new URL('./support/volume-status-api-check.mjs', import.meta.url));
const output = execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', script], {
  encoding: 'utf8',
});
const result = JSON.parse(output.trim().split('\n').at(-1) ?? '{}');

const ERROR_TEXT = 'status 必须是 planning / writing / finalized 或 null';

test('GET /api/books/[id]/volumes 返回 status，未设置时为 null', () => {
  assert.equal(result.initialHasKey, true, '每个卷实体都应带 status 字段');
  assert.equal(result.initialStatuses.first, null);
  assert.equal(result.initialStatuses.second, null);
});

test('PATCH /api/volumes/[id]：合法 status 落库，并可从 GET /api/volumes/[id] 读回', () => {
  // planning
  assert.equal(result.setPlanning.status, 200);
  assert.equal(result.setPlanning.body.volume.status, 'planning');
  assert.equal(result.afterPlanning, 'planning');
  assert.equal(result.singleAfterPlanning.status, 200);
  assert.equal(result.singleAfterPlanning.body.volume.status, 'planning');

  // writing
  assert.equal(result.setWriting.status, 200);
  assert.equal(result.afterWriting, 'writing');

  // finalized
  assert.equal(result.setFinalized.status, 200);
  assert.equal(result.setFinalized.body.volume.status, 'finalized');
  assert.equal(result.afterFinalized, 'finalized');
  assert.equal(result.singleAfterFinalized.status, 200);
  assert.equal(result.singleAfterFinalized.body.volume.status, 'finalized');
});

test('PATCH /api/volumes/[id]：status 首尾空白被剥掉，落库为规范值', () => {
  assert.equal(result.setTrimmed.status, 200);
  assert.equal(result.setTrimmed.body.volume.status, 'writing');
  assert.equal(result.afterTrimmed, 'writing');
});

test('PATCH /api/volumes/[id]：只改 summary 不丢 status，只改 status 不丢目标字数', () => {
  assert.equal(result.summaryOnly.status, 200);
  assert.equal(result.summaryOnly.summary, '第一卷简介');
  assert.equal(result.summaryOnly.statusValue, 'planning');
  assert.equal(result.summaryOnly.targetWordCount, 40000);
});

test('PATCH /api/volumes/[id]：status = null 表示未设置（清空）', () => {
  assert.equal(result.clearNull.status, 200);
  assert.equal(result.clearNull.body.volume.status, null);
  assert.equal(result.afterClear, null);
  assert.equal(result.singleAfterClear.status, 200);
  assert.equal(result.singleAfterClear.body.volume.status, null);
});

test('PATCH /api/volumes/[id]：非法 status 一律 400 且不落库', () => {
  const names = Object.keys(result.invalid);
  assert.ok(names.length > 0, '应至少覆盖一批非法值');
  for (const [name, res] of Object.entries(result.invalid)) {
    assert.equal(res.status, 400, `${name} 应返回 400`);
    assert.equal(res.body.error, ERROR_TEXT, `${name} 的错误文案应统一`);
  }
  // 一串非法请求之后，先前设的 writing 原样保留，其它卷也不受影响
  assert.equal(result.afterInvalid, 'writing');
  assert.equal(result.secondStatus, null);
});

test('PATCH /api/volumes/[id]：status 校验失败时同一请求里的其它字段也不落库', () => {
  assert.equal(result.mixedInvalid.status, 400);
  assert.equal(result.mixedInvalid.body.error, ERROR_TEXT);
  // 非法请求里的『不应该写入』/123456 都没落库，status 仍是 writing
  assert.equal(result.mixedSummary, '第一卷简介');
  assert.equal(result.mixedTargetWordCount, 40000);
  assert.equal(result.mixedStatus, 'writing');
});
