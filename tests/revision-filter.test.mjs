import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ALL_REVISION_SOURCES,
  filterRevisions,
} from '../src/lib/revision-filter.js';

/** 与 GET /api/chapters/[id]/revisions 返回结构一致的样例列表（顺序即时间倒序）。 */
const revisions = [
  {
    id: 'r1',
    source: 'manual',
    wordCount: 120,
    createdAt: '2026-12-20 09:00:00',
    preview: '第一章初稿',
    note: '初稿保存',
  },
  {
    id: 'r2',
    source: 'generate',
    wordCount: 980,
    createdAt: '2026-12-20 10:00:00',
    preview: 'AI 生成的第一版',
    note: 'AI 扩写第二段',
  },
  {
    id: 'r3',
    source: 'restore',
    wordCount: 150,
    createdAt: '2026-12-20 11:00:00',
    preview: '回滚后的正文',
    note: null,
  },
  {
    id: 'r4',
    source: 'pre-restore',
    wordCount: 160,
    createdAt: '2026-12-20 11:00:01',
    preview: '恢复前备份',
    note: '恢复前的备份',
  },
  {
    id: 'r5',
    source: 'manual',
    wordCount: 300,
    createdAt: '2026-12-20 12:00:00',
    preview: 'Final Polish Draft',
    note: 'Final Polish',
  },
];

const ids = (list) => list.map((item) => item.id);

test('关键词筛选：按 note 命中（大小写不敏感由后续用例覆盖）', () => {
  assert.deepEqual(ids(filterRevisions(revisions, { query: '初稿' })), ['r1']);
  assert.deepEqual(ids(filterRevisions(revisions, { query: '备份' })), ['r4']);
  // 「生成」只出现在 note，不出现在 preview —— 确认只匹配 note 字段。
  assert.deepEqual(ids(filterRevisions(revisions, { query: 'AI 扩写' })), ['r2']);
  assert.deepEqual(ids(filterRevisions(revisions, { query: 'AI 生成的第一版' })), []);
});

test('关键词大小写不敏感（含全大写入参）', () => {
  assert.deepEqual(ids(filterRevisions(revisions, { query: 'final polish' })), ['r5']);
  assert.deepEqual(ids(filterRevisions(revisions, { query: 'FINAL' })), ['r5']);
  assert.deepEqual(ids(filterRevisions(revisions, { query: 'Polish' })), ['r5']);
});

test('关键词 trim 后为空/未传则不过滤 note', () => {
  assert.deepEqual(ids(filterRevisions(revisions, { query: '' })), [
    'r1',
    'r2',
    'r3',
    'r4',
    'r5',
  ]);
  assert.deepEqual(ids(filterRevisions(revisions, { query: '   ' })), [
    'r1',
    'r2',
    'r3',
    'r4',
    'r5',
  ]);
  assert.deepEqual(ids(filterRevisions(revisions, {})), ['r1', 'r2', 'r3', 'r4', 'r5']);
  assert.deepEqual(ids(filterRevisions(revisions)), ['r1', 'r2', 'r3', 'r4', 'r5']);
});

test('来源筛选：精确来源匹配，空 / 未传 / all 不过滤', () => {
  assert.deepEqual(ids(filterRevisions(revisions, { source: 'manual' })), ['r1', 'r5']);
  assert.deepEqual(ids(filterRevisions(revisions, { source: 'generate' })), ['r2']);
  assert.deepEqual(ids(filterRevisions(revisions, { source: 'restore' })), ['r3']);
  assert.deepEqual(ids(filterRevisions(revisions, { source: 'pre-restore' })), ['r4']);
  // 精确匹配：'manu' 不算命中，大小写不同也不算命中。
  assert.deepEqual(filterRevisions(revisions, { source: 'manu' }), []);
  assert.deepEqual(filterRevisions(revisions, { source: 'manual ' }), revisions.filter((r) => r.source === 'manual'));
  assert.deepEqual(filterRevisions(revisions, { source: 'MANUAL' }), []);
  // 空 / all 视为不过滤。
  assert.equal(ALL_REVISION_SOURCES, 'all');
  assert.deepEqual(ids(filterRevisions(revisions, { source: '' })), [
    'r1',
    'r2',
    'r3',
    'r4',
    'r5',
  ]);
  assert.deepEqual(ids(filterRevisions(revisions, { source: '   ' })), [
    'r1',
    'r2',
    'r3',
    'r4',
    'r5',
  ]);
  assert.deepEqual(ids(filterRevisions(revisions, { source: 'all' })), [
    'r1',
    'r2',
    'r3',
    'r4',
    'r5',
  ]);
  assert.deepEqual(ids(filterRevisions(revisions, { source: 'ALL' })), [
    'r1',
    'r2',
    'r3',
    'r4',
    'r5',
  ]);
});

test('关键词 + 来源组合筛选', () => {
  assert.deepEqual(ids(filterRevisions(revisions, { query: '初稿', source: 'manual' })), ['r1']);
  assert.deepEqual(ids(filterRevisions(revisions, { query: '备份', source: 'manual' })), []);
  assert.deepEqual(ids(filterRevisions(revisions, { query: '备份', source: 'pre-restore' })), ['r4']);
  // 来源 all 与关键词叠加：等价于只按关键词过滤。
  assert.deepEqual(ids(filterRevisions(revisions, { query: '备份', source: 'all' })), ['r4']);
});

test('保持原有顺序并返回原对象引用', () => {
  const multi = [
    { id: 'a', source: 'manual', note: '同一备注' },
    { id: 'b', source: 'generate', note: '同一备注' },
    { id: 'c', source: 'manual', note: '同一备注' },
  ];
  const hit = filterRevisions(multi, { query: '同一', source: 'manual' });
  assert.deepEqual(ids(hit), ['a', 'c']);
  assert.equal(hit[0], multi[0]);
  assert.equal(hit[1], multi[2]);
});

test('空结果：条件不命中返回空数组', () => {
  assert.deepEqual(filterRevisions(revisions, { query: '不存在的关键词' }), []);
  assert.deepEqual(filterRevisions(revisions, { source: 'unknown-source' }), []);
  assert.deepEqual(filterRevisions(revisions, { query: '初稿', source: 'generate' }), []);
  // note 为 null 的条目在带关键词时不会命中。
  assert.deepEqual(ids(filterRevisions(revisions, { query: '回滚' })), []);
});

test('空入参安全：revisions 为空/undefined/null/非数组都不抛错', () => {
  assert.deepEqual(filterRevisions([], { query: '初稿', source: 'manual' }), []);
  assert.deepEqual(filterRevisions(undefined, { query: '初稿' }), []);
  assert.deepEqual(filterRevisions(null, { query: '初稿' }), []);
  assert.deepEqual(filterRevisions(null), []);
  assert.deepEqual(filterRevisions(new Array(0)), []);
});

test('非法入参：options / query / source 类型异常按「不过滤」处理', () => {
  assert.deepEqual(ids(filterRevisions(revisions, null)), ['r1', 'r2', 'r3', 'r4', 'r5']);
  assert.deepEqual(ids(filterRevisions(revisions, undefined)), ['r1', 'r2', 'r3', 'r4', 'r5']);
  assert.deepEqual(ids(filterRevisions(revisions, 'manual')), ['r1', 'r2', 'r3', 'r4', 'r5']);
  assert.deepEqual(
    ids(filterRevisions(revisions, { query: 123, source: 456 })),
    ['r1', 'r2', 'r3', 'r4', 'r5'],
  );
  assert.deepEqual(ids(filterRevisions(revisions, { query: {}, source: [] })), [
    'r1',
    'r2',
    'r3',
    'r4',
    'r5',
  ]);
});

test('非法元素：列表中的 null / 数组 / 非对象被跳过，其余条目照常筛选', () => {
  const messy = [null, undefined, 'x', 42, ['nested'], { id: 'ok', source: 'manual', note: '保 留' }];
  assert.deepEqual(ids(filterRevisions(messy, { query: '保' })), ['ok']);
  assert.deepEqual(ids(filterRevisions(messy, { source: 'manual' })), ['ok']);
  // 缺字段的条目：source 缺失时不命中具体来源，note 缺失时不命中关键词。
  const sparse = [{ id: 's1' }, { id: 's2', source: 'manual', note: null }];
  assert.deepEqual(filterRevisions(sparse, { source: 'generate' }), []);
  assert.deepEqual(filterRevisions(sparse, { query: '备注' }), []);
  assert.deepEqual(ids(filterRevisions(sparse, { source: 'manual' })), ['s2']);
  assert.deepEqual(ids(filterRevisions(sparse)), ['s1', 's2']);
});
