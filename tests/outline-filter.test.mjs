import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { filterOutlineEntries } from '../src/lib/outline-filter.js';

/** 与工作台 outlineRows / GET /api/books/[id]/outline 结构一致的样例（顺序即大纲顺序）。 */
const entries = [
  { key: 'outline-1', id: 1, seq: 1, title: '初入江湖', summary: '少年离乡，夜宿破庙' },
  { key: 'outline-2', id: 2, seq: 2, title: 'Sky Sect 试炼', summary: '拜入剑宗外门' },
  { key: 'outline-3', id: 3, seq: 3, title: '魔宗来客', summary: 'Bring the SWORD of dusk' },
  { key: 'outline-4', id: 4, seq: 4, title: '长安决战', summary: '' },
];

const seqs = (list) => list.map((item) => item.seq);
const allSeqs = [1, 2, 3, 4];

test('关键词：命中标题 title', () => {
  assert.deepEqual(seqs(filterOutlineEntries(entries, { query: '江湖' })), [1]);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { query: '试炼' })), [2]);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { query: '长安' })), [4]);
  // 只匹配标题 / 摘要，不匹配 key / id / seq 等其它字段。
  assert.deepEqual(filterOutlineEntries(entries, { query: 'outline-1' }), []);
  assert.deepEqual(filterOutlineEntries(entries, { query: '3' }), []);
});

test('关键词：命中摘要 summary', () => {
  assert.deepEqual(seqs(filterOutlineEntries(entries, { query: '破庙' })), [1]);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { query: '外门' })), [2]);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { query: '不存在' })), []);
});

test('关键词：大小写不敏感（标题 / 摘要均适用）', () => {
  assert.deepEqual(seqs(filterOutlineEntries(entries, { query: 'sky sect' })), [2]);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { query: 'SWORD' })), [3]);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { query: 'sword of DUSK' })), [3]);
});

test('关键词：trim 后为空 / 未传则不过滤', () => {
  assert.deepEqual(seqs(filterOutlineEntries(entries, { query: '' })), allSeqs);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { query: '   ' })), allSeqs);
  assert.deepEqual(seqs(filterOutlineEntries(entries, {})), allSeqs);
  assert.deepEqual(seqs(filterOutlineEntries(entries)), allSeqs);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { query: '  初入江湖  ' })), [1]);
});

test('层级 level：全部（未传 / 空串 / 纯空白 / all）不过滤', () => {
  assert.deepEqual(seqs(filterOutlineEntries(entries, { level: '' })), allSeqs);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { level: '   ' })), allSeqs);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { level: 'all' })), allSeqs);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { level: 'ALL' })), allSeqs);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { level: ' all ' })), allSeqs);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { level: null })), allSeqs);
});

test('层级 level：指定层级（seq 严格相等，不做前缀 / 子串匹配）', () => {
  assert.deepEqual(seqs(filterOutlineEntries(entries, { level: '2' })), [2]);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { level: 3 })), [3]);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { level: ' 4 ' })), [4]);
  // 只做完全相等，不做子串 / 前缀匹配。
  assert.deepEqual(filterOutlineEntries(entries, { level: '1' }), [
    { key: 'outline-1', id: 1, seq: 1, title: '初入江湖', summary: '少年离乡，夜宿破庙' },
  ]);
  assert.equal(filterOutlineEntries(entries, { level: '1' }).length, 1);
  // 不存在的层级 → 无命中。
  assert.deepEqual(filterOutlineEntries(entries, { level: '9' }), []);
});

test('层级 level：最小层级阈值 >=N（seq >= N）', () => {
  assert.deepEqual(seqs(filterOutlineEntries(entries, { level: '>=2' })), [2, 3, 4]);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { level: '>=3' })), [3, 4]);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { level: '>= 3' })), [3, 4]);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { level: '>=4' })), [4]);
  // 阈值 1 等于全部层级；超过最后一条则无命中。
  assert.deepEqual(seqs(filterOutlineEntries(entries, { level: '>=1' })), allSeqs);
  assert.deepEqual(filterOutlineEntries(entries, { level: '>=5' }), []);
});

test('层级 level：非法值按「不过滤」处理', () => {
  const bad = ['abc', '>=', '>=abc', '>=0', '0', '-1', '1.5', '>3', '=3', '2a', true, {}, []];
  for (const value of bad) {
    assert.deepEqual(seqs(filterOutlineEntries(entries, { level: value })), allSeqs, `level=${String(value)}`);
  }
  assert.deepEqual(seqs(filterOutlineEntries(entries, { level: 0 })), allSeqs);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { level: -2 })), allSeqs);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { level: 1.5 })), allSeqs);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { level: NaN })), allSeqs);
});

test('关键词 + 层级叠加（AND）', () => {
  assert.deepEqual(seqs(filterOutlineEntries(entries, { query: '宗', level: '>=2' })), [2, 3]);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { query: '剑', level: '>=2' })), [2]);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { query: '剑', level: '2' })), [2]);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { query: '江湖', level: '>=2' })), []);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { query: '长安', level: '>=4' })), [4]);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { query: '', level: '>=3' })), [3, 4]);
});

test('seq 缺失 / 非正整数的条目：无层级条件时保留，有层级条件时不命中', () => {
  const sparse = [
    { key: 'a', seq: null, title: '无序号甲', summary: '' },
    { key: 'b', title: '缺字段乙' },
    { key: 'c', seq: 0, title: '零序号丙', summary: '' },
    { key: 'd', seq: 2, title: '正常丁', summary: '' },
  ];
  assert.deepEqual(filterOutlineEntries(sparse, {}).map((item) => item.key), ['a', 'b', 'c', 'd']);
  assert.deepEqual(filterOutlineEntries(sparse, { level: '>=2' }).map((item) => item.key), ['d']);
  assert.deepEqual(filterOutlineEntries(sparse, { level: '2' }).map((item) => item.key), ['d']);
  // 关键词仍然只认 title / summary，不受 seq 缺失影响。
  assert.deepEqual(filterOutlineEntries(sparse, { query: '缺字段' }).map((item) => item.key), ['b']);
});

test('无命中返回空数组（面板空态的依据）', () => {
  assert.deepEqual(filterOutlineEntries(entries, { query: '没有这个标题' }), []);
  assert.deepEqual(filterOutlineEntries(entries, { query: '江湖', level: '>=4' }), []);
  assert.deepEqual(filterOutlineEntries([], { query: '江湖' }), []);
});

test('字段缺失 / 非法类型安全，保持顺序且返回原对象引用', () => {
  const odd = [
    { key: 'x', seq: 1, title: null, summary: undefined },
    { key: 'y', seq: 2, title: 7, summary: ['不是字符串'] },
    { key: 'z', seq: 3, title: '有效条目', summary: null },
  ];
  assert.deepEqual(filterOutlineEntries(odd, { query: '有效' }).map((item) => item.key), ['z']);
  assert.deepEqual(filterOutlineEntries(odd, { query: '7' }), []);
  assert.deepEqual(filterOutlineEntries(odd, {}).map((item) => item.key), ['x', 'y', 'z']);

  const hit = filterOutlineEntries(entries, { query: '宗', level: '>=2' });
  assert.deepEqual(seqs(hit), [2, 3]);
  assert.equal(hit[0], entries[1]);
  assert.equal(hit[1], entries[2]);
});

test('非数组入参与脏元素不炸', () => {
  assert.deepEqual(filterOutlineEntries(null, { query: 'x' }), []);
  assert.deepEqual(filterOutlineEntries(undefined), []);
  assert.deepEqual(filterOutlineEntries('nope', { level: '>=2' }), []);
  assert.deepEqual(filterOutlineEntries({ length: 1 }, { query: 'x' }), []);
  // options 非法：按不过滤处理。
  assert.deepEqual(seqs(filterOutlineEntries(entries, null)), allSeqs);
  assert.deepEqual(seqs(filterOutlineEntries(entries, 'bad')), allSeqs);
  assert.deepEqual(seqs(filterOutlineEntries(entries, 42)), allSeqs);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { query: 123, level: {} })), allSeqs);
  assert.deepEqual(seqs(filterOutlineEntries(entries, { query: [] })), allSeqs);
  // 列表里的非对象 / 数组元素被跳过，其余照常筛选。
  assert.deepEqual(
    seqs(filterOutlineEntries([...entries, null, undefined, 'x', 42, ['nested']], { query: '江湖' })),
    [1],
  );
  assert.deepEqual(
    seqs(filterOutlineEntries([...entries, null, ['nested']], { level: '>=3' })),
    [3, 4],
  );
});

/** 面板验收：工作台大纲面板接入了 filterOutlineEntries、搜索框、层级下拉、计数、空态与清空筛选。 */
test('工作台大纲面板：接入关键词搜索 + 层级筛选（含空态、清空筛选与编辑中条目保留）', () => {
  const source = readFileSync(
    new URL('../src/app/books/[id]/page.tsx', import.meta.url),
    'utf8',
  );

  // 纯函数接入：展示列表由 filterOutlineEntries 计算（查询 + 层级）。
  assert.match(
    source,
    /import \{[^}]*filterOutlineEntries[^}]*\} from '\.\.\/\.\.\/\.\.\/lib\/outline-filter\.js';/,
  );
  assert.match(
    source,
    /filterOutlineEntries\(outlineRows, \{ query: outlineQuery, level: outlineFilterLevel \}\)/,
  );

  // 搜索框 + 层级下拉 + 计数。
  assert.match(source, /aria-label="搜索大纲"[\s\S]{0,200}?value=\{outlineQuery\}/);
  assert.match(source, /placeholder="搜索标题 \/ 摘要"/);
  assert.match(source, /aria-label="按层级筛选大纲"[\s\S]{0,200}?value=\{outlineFilterLevel\}/);
  assert.match(source, /<option value="">全部层级<\/option>/);
  // 层级下拉同时提供「指定层级」与「最小层级（阈值）」两种语义。
  assert.match(source, /<optgroup label="指定层级">/);
  assert.match(source, /<optgroup label="最小层级（阈值）">/);
  assert.match(source, /value=\{`>=\$\{seq\}`\}/);
  assert.match(source, /\{`显示 \$\{filteredOutlineRows\.length\} \/ \$\{outlineRows\.length\} 条`\}/);

  // 列表渲染改用筛选结果，原始 outlineRows 仍用于保存 / 计数。
  assert.match(source, /\{filteredOutlineRows\.map\(\(row\) => \(/);
  assert.match(source, /const merged = outlineRows\.map\(\(row\) => \{/);

  // 空态区分「本就空」与「筛选无命中」，无命中时给「清空筛选」把两个条件一起重置。
  assert.match(source, /<p className="empty">还没有大纲<\/p>/);
  assert.match(
    source,
    /无匹配大纲：没有找到符合当前筛选条件的大纲条目（共 \$\{outlineRows\.length\} 条）/,
  );
  assert.match(source, /清空筛选/);
  assert.match(source, /setOutlineQuery\(''\)/);
  assert.match(source, /setOutlineFilterLevel\(''\)/);

  // 关键约束：正在编辑的条目即使不匹配筛选也固定保留展示（未保存草稿不丢）。
  assert.match(
    source,
    /if \(outlineFilterMatched\.some\(\(row\) => row\.key === editingOutlineKey\)\) return outlineFilterMatched;/,
  );
  assert.match(
    source,
    /const editing = outlineRows\.find\(\(row\) => row\.key === editingOutlineKey\);\s*\n\s*return editing === undefined \? outlineFilterMatched : \[\.\.\.outlineFilterMatched, editing\];/,
  );
  assert.match(source, /正在编辑的条目始终展示/);
});
