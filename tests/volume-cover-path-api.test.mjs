import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

/**
 * 卷封面路径 API 验收（真实调用路由处理函数，见 support/volume-cover-path-api-check.mjs）：
 *   - GET /api/books/[id]/volumes 与 GET /api/volumes/[id] 返回的卷实体都带 coverPath，未设置为 null；
 *   - PATCH /api/volumes/[id] 可写相对路径（反斜杠归成 `/`），null / 空串清空封面；
 *   - 只改 summary 时不丢已设的封面；
 *   - 绝对路径 / 含 `..` / 非字符串一律 400 且不落库，同一请求里的其它字段也不落库。
 */
const script = fileURLToPath(new URL('./support/volume-cover-path-api-check.mjs', import.meta.url));
const output = execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', script], {
  encoding: 'utf8',
});
const result = JSON.parse(output.trim().split('\n').at(-1) ?? '{}');

const ERROR_TEXT = 'coverPath 必须是不含 .. 的相对路径（相对项目根，如 public/covers/vol1.jpg）或 null';

test('GET /api/books/[id]/volumes 与 GET /api/volumes/[id] 都带 coverPath，未设置时为 null', () => {
  assert.equal(result.initialCovers.hasField, true, '列表响应里的卷实体应带 coverPath 字段');
  assert.equal(result.initialCovers.first, null);
  assert.equal(result.initialCovers.second, null);
  assert.equal(result.singleCovers.status, 200);
  assert.equal(result.singleCovers.hasField, true, '单卷响应里的卷实体应带 coverPath 字段');
  assert.equal(result.singleCovers.coverPath, 'public/covers/vol1.jpg');
});

test('PATCH /api/volumes/[id]：合法相对路径落库并可读回（反斜杠归成 /）', () => {
  assert.equal(result.setRelative.status, 200);
  assert.equal(result.setRelative.body.volume.coverPath, 'public/covers/vol1.jpg');
  assert.equal(result.afterRelative, 'public/covers/vol1.jpg');

  assert.equal(result.setBackslash.status, 200);
  assert.equal(result.setBackslash.body.volume.coverPath, 'public/covers/vol1.jpg');
  assert.equal(result.afterBackslash, 'public/covers/vol1.jpg');
});

test('PATCH /api/volumes/[id]：只改 summary 时不丢已设的 coverPath', () => {
  assert.equal(result.summaryOnly.status, 200);
  assert.equal(result.summaryOnly.body.volume.summary, '第一卷简介');
  assert.equal(result.summaryOnly.body.volume.coverPath, 'public/covers/vol1.jpg');
  assert.equal(result.afterSummaryOnly, 'public/covers/vol1.jpg');
});

test('PATCH /api/volumes/[id]：null 与空串都能清空 coverPath', () => {
  assert.equal(result.clearNull.status, 200);
  assert.equal(result.clearNull.body.volume.coverPath, null);
  assert.equal(result.afterClear, null);

  assert.equal(result.emptyStatus.setAgain, 200);
  assert.equal(result.clearEmpty.status, 200);
  assert.equal(result.clearEmpty.body.volume.coverPath, null);
  assert.equal(result.afterClearEmpty, null);
});

test('PATCH /api/volumes/[id]：绝对路径 / 含 .. / 非字符串一律 400 且不落库', () => {
  for (const [name, res] of Object.entries(result.invalid)) {
    assert.equal(res.status, 400, `${name} 应返回 400`);
    assert.equal(res.body.error, ERROR_TEXT, `${name} 的错误文案应统一`);
  }
  // 一串非法请求之后，先前设的封面原样保留，其它卷也不受影响
  assert.equal(result.afterInvalid, 'public/covers/vol1.jpg');
  assert.equal(result.secondCover, null);
});

test('PATCH /api/volumes/[id]：校验失败时同一请求里的其它字段也不落库', () => {
  assert.equal(result.mixedInvalid.status, 400);
  assert.equal(result.mixedInvalid.body.error, ERROR_TEXT);
  assert.equal(result.mixedSummary, '第一卷简介');
  assert.equal(result.mixedStatus, null);
  assert.equal(result.mixedCover, 'public/covers/vol1.jpg');
});
