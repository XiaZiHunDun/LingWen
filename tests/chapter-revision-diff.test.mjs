import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DIFF_LINE_LIMIT, diffLines, splitDiffLines } from '../src/lib/chapter-revision-diff.js';

test('splitDiffLines：空串返回空数组，统一 CRLF 并丢掉末尾空行', () => {
  assert.deepEqual(splitDiffLines(''), []);
  assert.deepEqual(splitDiffLines('a\r\nb\rc'), ['a', 'b', 'c']);
  assert.deepEqual(splitDiffLines('a\nb\n'), ['a', 'b']);
  // 中间的空行要保留
  assert.deepEqual(splitDiffLines('a\n\nb'), ['a', '', 'b']);
});

test('diffLines：完全相同的正文全部标为 same，无增删', () => {
  const result = diffLines('第一行\n第二行', '第一行\n第二行');
  assert.equal(result.added, 0);
  assert.equal(result.removed, 0);
  assert.equal(result.truncated, false);
  assert.deepEqual(
    result.rows.map((row) => row.kind),
    ['same', 'same'],
  );
  assert.deepEqual(result.rows[0], { left: '第一行', right: '第一行', kind: 'same' });
});

test('diffLines：新增行只出右栏，左栏为 null 占位', () => {
  const result = diffLines('A\nC', 'A\nB\nC');
  assert.equal(result.added, 1);
  assert.equal(result.removed, 0);
  const adds = result.rows.filter((row) => row.kind === 'add');
  assert.equal(adds.length, 1);
  assert.equal(adds[0].left, null);
  assert.equal(adds[0].right, 'B');
  assert.deepEqual(
    result.rows.map((row) => row.left),
    ['A', null, 'C'],
  );
  assert.deepEqual(
    result.rows.map((row) => row.right),
    ['A', 'B', 'C'],
  );
});

test('diffLines：删除行只出左栏，右栏为 null 占位', () => {
  const result = diffLines('A\nB\nC', 'A\nC');
  assert.equal(result.added, 0);
  assert.equal(result.removed, 1);
  const dels = result.rows.filter((row) => row.kind === 'del');
  assert.equal(dels.length, 1);
  assert.equal(dels[0].left, 'B');
  assert.equal(dels[0].right, null);
});

test('diffLines：左右同长对齐，空正文与整段替换的边界', () => {
  const result = diffLines('旧一\n旧二', '新一\n新二');
  assert.equal(result.added, 2);
  assert.equal(result.removed, 2);
  assert.equal(result.rows.length, 4);
  assert.ok(result.rows.every((row) => (row.left === null) !== (row.right === null)));

  const emptyLeft = diffLines('', '新增一行');
  assert.deepEqual(emptyLeft.rows, [{ left: null, right: '新增一行', kind: 'add' }]);
  const bothEmpty = diffLines('', '');
  assert.deepEqual(bothEmpty.rows, []);
  assert.equal(bothEmpty.added, 0);
  assert.equal(bothEmpty.truncated, false);
});

test('diffLines：对齐结果左右栏行数相等，LCS 取最长公共子序列', () => {
  const result = diffLines('a\nb\nc\nd', 'a\nc\nd\ne');
  // LCS = a, c, d
  assert.equal(result.added, 1);
  assert.equal(result.removed, 1);
  const leftCount = result.rows.filter((row) => row.left !== null).length;
  const rightCount = result.rows.filter((row) => row.right !== null).length;
  assert.equal(leftCount, 4);
  assert.equal(rightCount, 4);
  assert.equal(result.rows.length, 5);
});

test('diffLines：超过 limit 行只比较前 limit 行并标记 truncated', () => {
  const limit = 3;
  const left = ['1', '2', '3', '4', '5'].join('\n');
  const right = ['1', '2', '3', '4', 'X'].join('\n');
  const result = diffLines(left, right, limit);
  assert.equal(result.truncated, true);
  assert.equal(result.added, 0);
  assert.equal(result.removed, 0);
  assert.equal(result.rows.length, limit);
  assert.ok(result.rows.every((row) => row.kind === 'same'));
});

test('DIFF_LINE_LIMIT 为合理正整数，默认 limit 生效', () => {
  assert.ok(Number.isInteger(DIFF_LINE_LIMIT) && DIFF_LINE_LIMIT > 0);
  assert.equal(DIFF_LINE_LIMIT, 2000);
  const short = diffLines('a', 'b');
  assert.equal(short.truncated, false);
});
