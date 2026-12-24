import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

/**
 * PATCH /api/books/[id]/volumes 整书卷改名 API 验收（真实调用路由处理函数）：
 *   - 库里历史卷名带首尾空格（半角 / 全角）也能被命中；
 *   - 入参旧卷名带首尾空格、新卷名带首尾空格都会先 trim；
 *   - 清除卷（to 传 null，或 to 只含空白）把卷置为未分卷；
 *   - 返回结构仍是 { updated }，命中行的 version 各 +1，未命中行版本与卷名都不动；
 *   - 空 / 非法旧卷名仍按原校验 400 拒绝，不波及其它卷与其它书。
 */
const script = fileURLToPath(new URL('./support/volume-rename-api-check.mjs', import.meta.url));
const output = execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', script], {
  encoding: 'utf8',
});
const result = JSON.parse(output.trim().split('\n').at(-1) ?? '{}');

test('PATCH /api/books/[id]/volumes：库里/入参/新卷名的首尾空格都被 trim，只改命中卷', () => {
  // 入参：from 前后带空格、to 前后带空格
  assert.equal(result.rename.status, 200);
  // 返回结构保持不变：只有 updated 一个字段
  assert.deepEqual(Object.keys(result.rename.body), ['updated']);
  // 库里两章的脏卷名（' 第一卷 ' / '　第一卷　'）都命中，共 2 章
  assert.equal(result.rename.body.updated, 2);

  // 新卷名 trim 后落库
  assert.equal(result.afterRename.c1.volume, '第一卷 风起');
  assert.equal(result.afterRename.c2.volume, '第一卷 风起');
  // version 乐观锁语义不变：命中行各 +1
  assert.equal(result.beforeRename.c1.version, 1);
  assert.equal(result.afterRename.c1.version, result.beforeRename.c1.version + 1);
  assert.equal(result.afterRename.c2.version, result.beforeRename.c2.version + 1);

  // 其它卷不动
  assert.equal(result.afterRename.c3.volume, '第二卷');
  assert.equal(result.afterRename.c3.version, result.beforeRename.c3.version);
  // 其它书里同名（同样带空格）的卷不动
  assert.equal(result.afterRename.other.volume, ' 第一卷 ');
  assert.equal(result.afterRename.other.version, result.beforeRename.other.version);

  // 库里的卷名换成带全角空格的脏值后，再改一次依旧命中
  assert.equal(result.renameDirtyAgain.status, 200);
  assert.equal(result.renameDirtyAgain.body.updated, 2);
});

test('PATCH /api/books/[id]/volumes：to 传 null 或纯空白都按清除卷处理', () => {
  // to = null：把两章清成未分卷
  assert.equal(result.clearNull.status, 200);
  assert.equal(result.clearNull.body.updated, 2);
  assert.equal(result.afterClearNull.c1.volume, null);
  assert.equal(result.afterClearNull.c2.volume, null);
  // 清除同样会推高 version
  assert.ok(result.afterClearNull.c1.version > result.afterRename.c1.version);
  assert.ok(result.afterClearNull.c2.version > result.afterRename.c2.version);

  // to 只含空白（trim 后为空）等价于清除卷；from 无空格也能命中库里的 ' 第三卷 '
  assert.equal(result.clearBlank.status, 200);
  assert.equal(result.clearBlank.body.updated, 1);
  assert.equal(result.afterClearBlank.c1.volume, null);

  // 全程结束后：其它卷、其它书仍未被波及
  assert.equal(result.afterAll.c3.volume, '第二卷');
  assert.equal(result.afterAll.c3.version, result.beforeRename.c3.version);
  assert.equal(result.afterAll.other.volume, ' 第一卷 ');
  assert.equal(result.afterAll.other.version, result.beforeRename.other.version);
});

test('PATCH /api/books/[id]/volumes：空旧卷名与非法入参仍按原校验拒绝', () => {
  for (const key of ['emptyFrom', 'blankFrom', 'missingFrom', 'numericFrom']) {
    assert.equal(result[key].status, 400, `${key} 应返回 400`);
    assert.equal(result[key].body.error, 'from 不能为空', `${key} 的错误文案应保持不变`);
  }
  assert.equal(result.badTo.status, 400);
  assert.equal(result.badTo.body.error, 'to 必须是字符串或 null');
  assert.equal(result.badId.status, 400);
  assert.equal(result.badId.body.error, 'id 非法：必须是数字');
  assert.equal(result.missingBook.status, 404);
  assert.equal(result.missingBook.body.error, '书籍不存在');
});
