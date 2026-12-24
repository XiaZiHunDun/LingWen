import test from 'node:test';
import assert from 'node:assert/strict';

import { filterBooks } from '../src/lib/book-filter.js';

/** 与 GET /api/books 返回结构一致的样例列表。 */
const books = [
  {
    id: 1,
    title: '长夜将明',
    author: '沈砚',
    summary: '雪原上的孤城，守将与旧友重逢。',
  },
  {
    id: 2,
    title: 'Final Horizon',
    author: 'Alice',
    summary: 'A slow journey across the last ocean.',
  },
  {
    id: 3,
    title: '云上书院',
    author: null,
    summary: '少年求学的日常，偏群像。',
  },
  {
    id: 4,
    title: '无名之书',
    author: '沈砚',
    summary: null,
  },
];

const ids = (list) => list.map((book) => book.id);

test('书名匹配', () => {
  assert.deepEqual(ids(filterBooks(books, '长夜')), [1]);
  assert.deepEqual(ids(filterBooks(books, '书院')), [3]);
  assert.deepEqual(ids(filterBooks(books, '无名之书')), [4]);
});

test('作者匹配', () => {
  assert.deepEqual(ids(filterBooks(books, '沈砚')), [1, 4]);
  assert.deepEqual(ids(filterBooks(books, 'Alice')), [2]);
  // 仅作者命中的条目也能被筛出。
  assert.deepEqual(ids(filterBooks(books, 'alice')), [2]);
});

test('简介匹配（summary / description）', () => {
  assert.deepEqual(ids(filterBooks(books, '孤城')), [1]);
  assert.deepEqual(ids(filterBooks(books, '群像')), [3]);
  const withDescription = [
    { id: 10, title: '甲', description: '带 description 字段的简介' },
    { id: 11, title: '乙', summary: '带 summary 字段的简介' },
  ];
  assert.deepEqual(ids(filterBooks(withDescription, '简介')), [10, 11]);
  assert.deepEqual(ids(filterBooks(withDescription, 'description')), [10]);
});

test('大小写不敏感（含全大写入参与首尾空格）', () => {
  assert.deepEqual(ids(filterBooks(books, 'final horizon')), [2]);
  assert.deepEqual(ids(filterBooks(books, 'FINAL')), [2]);
  assert.deepEqual(ids(filterBooks(books, 'horizon')), [2]);
  assert.deepEqual(ids(filterBooks(books, '  OCEAN  ')), [2]);
});

test('空查询返回原列表浅拷贝（保持顺序与对象引用）', () => {
  for (const query of ['', '   ', undefined, null]) {
    const result = filterBooks(books, query);
    assert.deepEqual(ids(result), [1, 2, 3, 4]);
    assert.notEqual(result, books);
    assert.equal(result[0], books[0]);
  }
  assert.deepEqual(ids(filterBooks(books)), [1, 2, 3, 4]);
});

test('保持原有顺序并返回原对象引用', () => {
  const hit = filterBooks(books, '沈砚');
  assert.deepEqual(ids(hit), [1, 4]);
  assert.equal(hit[0], books[0]);
  assert.equal(hit[1], books[3]);
});

test('无匹配结果返回空数组', () => {
  assert.deepEqual(filterBooks(books, '不存在的关键词'), []);
  assert.deepEqual(filterBooks(books, 'zzz'), []);
});

test('空入参安全：books 为空 / undefined / null / 非数组都不抛错', () => {
  assert.deepEqual(filterBooks([], '长夜'), []);
  assert.deepEqual(filterBooks(undefined, '长夜'), []);
  assert.deepEqual(filterBooks(null, '长夜'), []);
  assert.deepEqual(filterBooks('not-an-array', '长夜'), []);
  assert.deepEqual(filterBooks(undefined), []);
});

test('非法入参：query 类型异常按「不过滤」处理', () => {
  assert.deepEqual(ids(filterBooks(books, 123)), [1, 2, 3, 4]);
  assert.deepEqual(ids(filterBooks(books, {})), [1, 2, 3, 4]);
  assert.deepEqual(ids(filterBooks(books, [])), [1, 2, 3, 4]);
});

test('非法元素：列表中的 null / 数组 / 非对象被跳过，其余条目照常筛选', () => {
  const messy = [null, undefined, 'x', 42, ['nested'], { id: 9, title: '保 留' }];
  assert.deepEqual(ids(filterBooks(messy, '保')), [9]);
  // 缺字段的条目：字段缺失 / null 时不会命中关键词，但空查询仍然保留。
  const sparse = [{ id: 1 }, { id: 2, title: null, author: null, summary: null }];
  assert.deepEqual(filterBooks(sparse, '简介'), []);
  assert.deepEqual(ids(filterBooks(sparse, '')), [1, 2]);
});
