import test from 'node:test';
import assert from 'node:assert/strict';

import { filterChapters } from '../src/lib/chapter-filter.js';

/** 与 GET /api/books/[id]/chapters 返回结构一致的样例列表（顺序即正文章节顺序）。 */
const chapters = [
  { id: 1, seq: 1, title: '初入江湖', volume: '第一卷 少年行', status: 'final' },
  { id: 2, seq: 2, title: '客栈夜话', volume: '第一卷 少年行', status: 'draft' },
  { id: 3, seq: 3, title: 'Final Battle 前夜', volume: '第二卷 风起', status: 'final' },
  { id: 4, seq: 4, title: '再见长安', volume: '第二卷 风起', status: 'draft' },
  { id: 5, seq: 5, title: '尾声', volume: null, status: 'draft' },
];

const ids = (list) => list.map((item) => item.id);
const allIds = ['1', '2', '3', '4', '5'].map(Number);

test('标题匹配：关键词命中章节标题', () => {
  assert.deepEqual(ids(filterChapters(chapters, { query: '江湖' })), [1]);
  assert.deepEqual(ids(filterChapters(chapters, { query: '长安' })), [4]);
  // 只匹配标题 / 卷名，不匹配 status 等其它字段。
  assert.deepEqual(ids(filterChapters(chapters, { query: 'draft' })), []);
  assert.deepEqual(ids(filterChapters(chapters, { query: '尾声' })), [5]);
});

test('卷名匹配：关键词命中卷名（含 null 卷不命中）', () => {
  assert.deepEqual(ids(filterChapters(chapters, { query: '第一卷' })), [1, 2]);
  assert.deepEqual(ids(filterChapters(chapters, { query: '少年行' })), [1, 2]);
  assert.deepEqual(ids(filterChapters(chapters, { query: '风起' })), [3, 4]);
  assert.deepEqual(ids(filterChapters(chapters, { query: '不存在' })), []);
});

test('大小写不敏感（标题 / 卷名均适用，含全大写入参）', () => {
  assert.deepEqual(ids(filterChapters(chapters, { query: 'final battle' })), [3]);
  assert.deepEqual(ids(filterChapters(chapters, { query: 'FINAL' })), [3]);
  assert.deepEqual(ids(filterChapters(chapters, { query: 'Battle' })), [3]);
  const upper = [{ id: 1, title: 'Hello World', volume: 'Volume One', status: 'draft' }];
  assert.deepEqual(ids(filterChapters(upper, { query: 'hello' })), [1]);
  assert.deepEqual(ids(filterChapters(upper, { query: 'VOLUME ONE' })), [1]);
});

test('onlyDraft：仅保留非 final 章节', () => {
  assert.deepEqual(ids(filterChapters(chapters, { onlyDraft: true })), [2, 4, 5]);
  assert.deepEqual(ids(filterChapters(chapters, { onlyDraft: false })), allIds);
  // status 缺省 / null 视为未定稿，仍然保留。
  const sparse = [
    { id: 1, title: 'a' },
    { id: 2, title: 'b', status: null },
    { id: 3, title: 'c', status: 'final' },
  ];
  assert.deepEqual(ids(filterChapters(sparse, { onlyDraft: true })), [1, 2]);
});

test('组合筛选：关键词 + onlyDraft 同时生效（AND）', () => {
  assert.deepEqual(ids(filterChapters(chapters, { query: '第一卷', onlyDraft: true })), [2]);
  assert.deepEqual(ids(filterChapters(chapters, { query: '江湖', onlyDraft: true })), []);
  assert.deepEqual(ids(filterChapters(chapters, { query: '风起', onlyDraft: true })), [4]);
  assert.deepEqual(ids(filterChapters(chapters, { query: 'final battle', onlyDraft: true })), []);
  // onlyDraft 关闭时等价于只按关键词过滤。
  assert.deepEqual(ids(filterChapters(chapters, { query: '风起', onlyDraft: false })), [3, 4]);
});

test('关键词 trim 后为空 / 未传则不过滤标题与卷名', () => {
  assert.deepEqual(ids(filterChapters(chapters, { query: '' })), allIds);
  assert.deepEqual(ids(filterChapters(chapters, { query: '   ' })), allIds);
  assert.deepEqual(ids(filterChapters(chapters, {})), allIds);
  assert.deepEqual(ids(filterChapters(chapters)), allIds);
  assert.deepEqual(ids(filterChapters(chapters, { query: '  初入江湖  ' })), [1]);
});

test('保持原有顺序并返回原对象引用', () => {
  const hit = filterChapters(chapters, { query: '卷', onlyDraft: true });
  assert.deepEqual(ids(hit), [2, 4]);
  assert.equal(hit[0], chapters[1]);
  assert.equal(hit[1], chapters[3]);
  const same = filterChapters(chapters, {});
  assert.equal(same[0], chapters[0]);
});

test('空结果：条件不命中返回空数组', () => {
  assert.deepEqual(filterChapters(chapters, { query: '没有这个标题' }), []);
  assert.deepEqual(filterChapters([], { query: '初入江湖' }), []);
  const allFinal = chapters.filter((item) => item.status === 'final');
  assert.deepEqual(filterChapters(allFinal, { onlyDraft: true }), []);
});

test('空入参安全：chapters 为空 / undefined / null / 非数组都不抛错', () => {
  assert.deepEqual(filterChapters([], { query: '初入江湖', onlyDraft: true }), []);
  assert.deepEqual(filterChapters(undefined, { query: '初入江湖' }), []);
  assert.deepEqual(filterChapters(null, { query: '初入江湖' }), []);
  assert.deepEqual(filterChapters(null), []);
  assert.deepEqual(filterChapters(new Array(0), { onlyDraft: true }), []);
  assert.deepEqual(filterChapters('not-an-array', { query: '初入江湖' }), []);
  assert.deepEqual(filterChapters({ length: 1 }, { query: '初入江湖' }), []);
});

test('非法入参：options / query / onlyDraft 类型异常按「不过滤」处理', () => {
  assert.deepEqual(ids(filterChapters(chapters, null)), allIds);
  assert.deepEqual(ids(filterChapters(chapters, undefined)), allIds);
  assert.deepEqual(ids(filterChapters(chapters, '第一卷')), allIds);
  assert.deepEqual(ids(filterChapters(chapters, 42)), allIds);
  assert.deepEqual(ids(filterChapters(chapters, { query: 123 })), allIds);
  assert.deepEqual(ids(filterChapters(chapters, { query: {} })), allIds);
  assert.deepEqual(ids(filterChapters(chapters, { query: [] })), allIds);
  // onlyDraft 只认严格 true，其它真值不做定稿过滤。
  assert.deepEqual(ids(filterChapters(chapters, { onlyDraft: 'true' })), allIds);
  assert.deepEqual(ids(filterChapters(chapters, { onlyDraft: 1 })), allIds);
  assert.deepEqual(ids(filterChapters(chapters, { onlyDraft: null })), allIds);
});

test('非法元素：列表中的 null / 数组 / 非对象被跳过，其余条目照常筛选', () => {
  const messy = [
    null,
    undefined,
    'x',
    42,
    ['nested'],
    { id: 9, title: '保留章节', volume: '第三卷', status: 'draft' },
  ];
  assert.deepEqual(ids(filterChapters(messy, { query: '保留' })), [9]);
  assert.deepEqual(ids(filterChapters(messy, { onlyDraft: true })), [9]);
  // 缺字段的条目：title / volume 缺失时不命中关键词，status 缺失视为未定稿。
  const sparse = [{ id: 1 }, { id: 2, title: null, volume: null, status: 'final' }];
  assert.deepEqual(filterChapters(sparse, { query: '章节' }), []);
  assert.deepEqual(ids(filterChapters(sparse, { onlyDraft: true })), [1]);
  assert.deepEqual(ids(filterChapters(sparse)), [1, 2]);
});
