import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { filterBibleItems, filterBibleEntries, collectBibleCategories } from '../src/lib/bible-filter.js';

const items = [
  { id: 1, category: '人物', title: '林青', content: '剑宗大弟子，性格沉稳。' },
  { id: 2, category: '地点', title: '青云山', content: '剑宗山门所在，终年云雾。' },
  { id: 3, category: '法宝', title: '断水剑', content: '林青的佩剑，可斩断水流。' },
  { id: 4, category: '人物', title: '苏白', content: '魔宗长老，擅长幻术。' },
];

const ids = (list) => list.map((item) => item.id);

test('按标题命中', () => {
  assert.deepEqual(ids(filterBibleItems(items, { query: '林青' })), [1, 3]);
});

test('按内容命中', () => {
  assert.deepEqual(ids(filterBibleItems(items, { query: '幻术' })), [4]);
});

test('按分类命中', () => {
  assert.deepEqual(ids(filterBibleItems(items, { query: '地点' })), [2]);
});

test('大小写不敏感', () => {
  const mixed = [{ id: 9, category: 'Faction', title: 'Sky Sect', content: 'Ancient Sword Gate' }];
  assert.deepEqual(ids(filterBibleItems(mixed, { query: 'sky' })), [9]);
  assert.deepEqual(ids(filterBibleItems(mixed, { query: 'SWORD' })), [9]);
  assert.deepEqual(ids(filterBibleItems(mixed, { query: 'faction' })), [9]);
});

test('搜索 + 分类叠加', () => {
  assert.deepEqual(ids(filterBibleItems(items, { query: '剑', category: '法宝' })), [3]);
  assert.deepEqual(ids(filterBibleItems(items, { query: '剑', category: '人物' })), [1]);
});

test('空 query 不过滤关键词', () => {
  assert.deepEqual(ids(filterBibleItems(items, { query: '' })), [1, 2, 3, 4]);
  assert.deepEqual(ids(filterBibleItems(items, { query: '   ' })), [1, 2, 3, 4]);
  assert.deepEqual(ids(filterBibleItems(items, {})), [1, 2, 3, 4]);
  assert.deepEqual(ids(filterBibleItems(items)), [1, 2, 3, 4]);
  assert.deepEqual(ids(filterBibleItems(items, { query: '' , category: '  ' })), [1, 2, 3, 4]);
});

test('不存在的分类返回空数组', () => {
  assert.deepEqual(filterBibleItems(items, { category: '功法' }), []);
  assert.deepEqual(filterBibleItems(items, { query: '林青', category: '功法' }), []);
});

test('分类 trim 后完全匹配', () => {
  assert.deepEqual(ids(filterBibleItems(items, { category: ' 人物 ' })), [1, 4]);
});

test('空数组返回空数组', () => {
  assert.deepEqual(filterBibleItems([], { query: '林青' }), []);
  assert.deepEqual(collectBibleCategories([]), []);
});

test('非数组入参与脏元素不炸', () => {
  assert.deepEqual(filterBibleItems(null, { query: 'x' }), []);
  assert.deepEqual(filterBibleItems(undefined), []);
  assert.deepEqual(collectBibleCategories(null), []);
  assert.deepEqual(
    ids(filterBibleItems([...items, null, 'bad', 42], { query: '林青' })),
    [1, 3],
  );
});

test('保持原顺序且返回原对象引用', () => {
  const result = filterBibleItems(items, { query: '宗' });
  assert.deepEqual(ids(result), [1, 2, 4]);
  assert.equal(result[0], items[0]);
});

test('分类去重并按中文排序', () => {
  const list = [
    { category: '地点' },
    { category: '人物' },
    { category: '法宝' },
    { category: '人物' },
    { category: '' },
    { category: '   ' },
    { title: '无分类' },
    { category: null },
  ];
  assert.deepEqual(collectBibleCategories(list), ['地点', '法宝', '人物']);
  assert.deepEqual(collectBibleCategories(items), ['地点', '法宝', '人物']);
});

// ---------------------------------------------------------------------------
// filterBibleEntries：设定集面板实际使用的筛选纯函数（关键词匹配标题 / 内容 / 标签 + 分类）。
// 标签 = tags（数组或字符串）与 aliases（设定集的别名在库里就是标签形态）。
// ---------------------------------------------------------------------------

const entries = [
  { id: 11, category: '人物', title: '林青', content: '剑宗大弟子，性格沉稳。', tags: ['主角', '剑修'] },
  { id: 12, category: '地点', title: '青云山', content: '剑宗山门所在，终年云雾。', tags: '宗门, 山门' },
  { id: 13, category: '法宝', title: '断水剑', content: '林青的佩剑，可斩断水流。', tags: ['佩剑'], aliases: ['流水'] },
  { id: 14, category: '人物', title: '苏白', content: '魔宗长老，擅长幻术。', aliases: ['白长老'] },
];

const entryIds = (list) => list.map((entry) => entry.id);

test('filterBibleEntries：按标题命中', () => {
  assert.deepEqual(entryIds(filterBibleEntries(entries, { query: '林青' })), [11, 13]);
  assert.deepEqual(entryIds(filterBibleEntries(entries, { query: '断水剑' })), [13]);
});

test('filterBibleEntries：按内容命中', () => {
  assert.deepEqual(entryIds(filterBibleEntries(entries, { query: '幻术' })), [14]);
  assert.deepEqual(entryIds(filterBibleEntries(entries, { query: '终年云雾' })), [12]);
});

test('filterBibleEntries：按标签命中（数组与字符串两种形态）', () => {
  // tags 为字符串数组
  assert.deepEqual(entryIds(filterBibleEntries(entries, { query: '主角' })), [11]);
  assert.deepEqual(entryIds(filterBibleEntries(entries, { query: '剑修' })), [11]);
  // tags 为分隔字符串（逗号 / 空格），子串命中即可
  assert.deepEqual(entryIds(filterBibleEntries(entries, { query: '山门' })), [12]);
  // tags 为 JSON 数组串（库里落库形态）也能命中
  const jsonTags = [{ id: 21, category: '势力', title: '魔宗', content: '与剑宗对立。', tags: '["反派","盟友"]' }];
  assert.deepEqual(entryIds(filterBibleEntries(jsonTags, { query: '反派' })), [21]);
});

test('filterBibleEntries：别名也当标签参与关键词匹配', () => {
  assert.deepEqual(entryIds(filterBibleEntries(entries, { query: '白长老' })), [14]);
  assert.deepEqual(entryIds(filterBibleEntries(entries, { query: '流水' })), [13]);
});

test('filterBibleEntries：大小写不敏感', () => {
  const mixed = [
    { id: 31, category: 'Faction', title: 'Sky Sect', content: 'Ancient Sword Gate', tags: ['SwordCultivator'] },
    { id: 32, category: 'Faction', title: 'Abyss', content: 'Deep', tags: ['DemonPath'] },
  ];
  assert.deepEqual(entryIds(filterBibleEntries(mixed, { query: 'sky' })), [31]);
  assert.deepEqual(entryIds(filterBibleEntries(mixed, { query: 'SWORD' })), [31]);
  assert.deepEqual(entryIds(filterBibleEntries(mixed, { query: 'demonpath' })), [32]);
});

test('filterBibleEntries：关键词不匹配分类（分类只走 category 条件）', () => {
  assert.deepEqual(filterBibleEntries(entries, { query: '地点' }), []);
  assert.deepEqual(filterBibleEntries(entries, { query: '法宝' }), []);
});

test('filterBibleEntries：关键词 + 分类叠加（AND）', () => {
  assert.deepEqual(entryIds(filterBibleEntries(entries, { query: '剑', category: '法宝' })), [13]);
  assert.deepEqual(entryIds(filterBibleEntries(entries, { query: '剑', category: '人物' })), [11]);
  assert.deepEqual(entryIds(filterBibleEntries(entries, { category: '人物' })), [11, 14]);
  assert.deepEqual(entryIds(filterBibleEntries(entries, { query: '剑', category: '地点' })), [12]);
});

test('filterBibleEntries：空查询 / 未传条件不过滤', () => {
  assert.deepEqual(entryIds(filterBibleEntries(entries, { query: '' })), [11, 12, 13, 14]);
  assert.deepEqual(entryIds(filterBibleEntries(entries, { query: '   ' })), [11, 12, 13, 14]);
  assert.deepEqual(entryIds(filterBibleEntries(entries, {})), [11, 12, 13, 14]);
  assert.deepEqual(entryIds(filterBibleEntries(entries)), [11, 12, 13, 14]);
  assert.deepEqual(entryIds(filterBibleEntries(entries, { query: '', category: '  ' })), [11, 12, 13, 14]);
  assert.deepEqual(entryIds(filterBibleEntries(entries, { query: null, category: null })), [11, 12, 13, 14]);
});

test('filterBibleEntries：分类 trim 后完全匹配', () => {
  assert.deepEqual(entryIds(filterBibleEntries(entries, { category: ' 人物 ' })), [11, 14]);
  // 只做完全匹配，不做子串匹配
  assert.deepEqual(filterBibleEntries(entries, { category: '人' }), []);
  assert.deepEqual(filterBibleEntries(entries, { category: '功法' }), []);
});

test('filterBibleEntries：无命中返回空数组（面板空态的依据）', () => {
  assert.deepEqual(filterBibleEntries(entries, { query: '不存在的关键词' }), []);
  assert.deepEqual(filterBibleEntries(entries, { query: '林青', category: '地点' }), []);
  assert.deepEqual(filterBibleEntries([], { query: '林青' }), []);
});

test('filterBibleEntries：非数组入参与脏元素不炸', () => {
  assert.deepEqual(filterBibleEntries(null, { query: 'x' }), []);
  assert.deepEqual(filterBibleEntries(undefined), []);
  assert.deepEqual(filterBibleEntries('nope', { category: '人物' }), []);
  assert.deepEqual(entryIds(filterBibleEntries(entries, 'bad')), [11, 12, 13, 14]);
  assert.deepEqual(entryIds(filterBibleEntries(entries, { query: 123, category: 456 })), [11, 12, 13, 14]);
  assert.deepEqual(
    entryIds(filterBibleEntries([...entries, null, 'bad', 42, ['x']], { query: '林青' })),
    [11, 13],
  );
});

test('filterBibleEntries：字段缺失 / 非法类型安全，保持顺序且返回原对象引用', () => {
  const odd = [
    { id: 41, title: null, content: undefined, tags: null, aliases: null },
    { id: 42, tags: [null, 7, '反派'] },
    { id: 43, category: null, title: '无分类条目' },
  ];
  assert.deepEqual(entryIds(filterBibleEntries(odd, { query: '反派' })), [42]);
  assert.deepEqual(entryIds(filterBibleEntries(odd, { query: '无分类' })), [43]);
  assert.deepEqual(entryIds(filterBibleEntries(odd, {})), [41, 42, 43]);

  const result = filterBibleEntries(entries, { query: '宗' });
  assert.deepEqual(entryIds(result), [11, 12, 14]);
  assert.equal(result[0], entries[0]);
  assert.equal(result[2], entries[3]);
});

/** 面板验收：工作台设定集面板接入了 filterBibleEntries、搜索框、分类下拉、空态与清空筛选。 */
test('工作台设定集面板：接入关键词搜索 + 分类筛选（含空态与清空筛选）', () => {
  const source = readFileSync(
    new URL('../src/app/books/[id]/page.tsx', import.meta.url),
    'utf8',
  );

  // 纯函数接入：展示列表由 filterBibleEntries 计算，旧的三字段实现不再被面板引用。
  assert.match(
    source,
    /import \{[^}]*filterBibleEntries[^}]*\} from '\.\.\/\.\.\/\.\.\/lib\/bible-filter\.js';/,
  );
  assert.match(
    source,
    /filterBibleEntries\(bible, \{\s*query: bibleQuery,\s*category: bibleFilterCategory,\s*\}\)/,
  );
  assert.doesNotMatch(source, /filterBibleItems\(/);

  // 搜索框 + 分类下拉 + 计数。
  assert.match(source, /aria-label="搜索设定"[\s\S]{0,200}?value=\{bibleQuery\}/);
  assert.match(source, /placeholder="搜索标题 \/ 内容 \/ 标签"/);
  assert.match(source, /aria-label="按分类筛选"[\s\S]{0,200}?value=\{bibleFilterCategory\}/);
  assert.match(source, /<option value="">全部分类<\/option>/);
  assert.match(source, /显示 \$\{filteredBible\.length\} \/ \$\{bible\.length\} 条/);

  // 空态区分「本就空」与「筛选无命中」，无命中时给「清空筛选」把两个条件一起重置。
  assert.match(source, /<p className="empty">还没有设定<\/p>/);
  assert.match(source, /无匹配设定：没有找到符合当前筛选条件的设定（共 \$\{bible\.length\} 条）/);
  assert.match(source, /清空筛选/);
  assert.match(source, /setBibleQuery\(''\)/);
  assert.match(source, /setBibleFilterCategory\(''\)/);
});
