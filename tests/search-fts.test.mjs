import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildFtsMatchQuery, normalizeSearchLimit } from '../src/lib/search-fts.js';

test('buildFtsMatchQuery：空 / 空白返回 null', () => {
  assert.equal(buildFtsMatchQuery(''), null);
  assert.equal(buildFtsMatchQuery('   '), null);
  assert.equal(buildFtsMatchQuery(null), null);
});

test('buildFtsMatchQuery：单词前缀匹配', () => {
  assert.equal(buildFtsMatchQuery('剑修'), '"剑修"*');
});

test('buildFtsMatchQuery：多词 AND + 引号转义', () => {
  assert.equal(buildFtsMatchQuery('剑 宗门'), '"剑"* AND "宗门"*');
  assert.equal(buildFtsMatchQuery('say "hello"'), '"say"* AND """hello"""*');
});

test('normalizeSearchLimit：默认与上限', () => {
  assert.equal(normalizeSearchLimit(null), 20);
  assert.equal(normalizeSearchLimit('99'), 50);
  assert.equal(normalizeSearchLimit('0'), 20);
  assert.equal(normalizeSearchLimit('30'), 30);
});