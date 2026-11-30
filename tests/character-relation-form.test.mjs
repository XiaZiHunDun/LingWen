import assert from 'node:assert/strict';
import test from 'node:test';

import {
  characterNameIndex,
  diffRelationInput,
  filterRelationsByCharacters,
  normalizeRelationInput,
  relationEndpointName,
  relationFormValues,
  relationSummary,
} from '../src/lib/character-relation.js';

const CHARACTERS = [
  { id: 1, name: '林砚' },
  { id: 2, name: '苏晚' },
  { id: 7, name: '  沈九  ' },
];

test('characterNameIndex：只收合法 id + 非空姓名，姓名 trim', () => {
  const index = characterNameIndex(CHARACTERS);
  assert.deepEqual(index, { '1': '林砚', '2': '苏晚', '7': '沈九' });

  const dirty = characterNameIndex([
    { id: 1, name: '  ' },
    { id: '3', name: '阿砚' },
    { id: 1.5, name: '小数' },
    { id: null, name: '空 id' },
    { name: '没有 id' },
    null,
    'not-an-object',
  ]);
  assert.deepEqual(dirty, { '3': '阿砚' }, '非整数 id / 空姓名应被跳过，数字字符串 id 可用');
  assert.deepEqual(characterNameIndex(null), {});
  assert.deepEqual(characterNameIndex(undefined), {});
  assert.deepEqual(characterNameIndex('林砚'), {}, '非数组入参返回空表');
});

test('relationEndpointName / relationSummary：命中用姓名，缺失回退 #id', () => {
  const index = characterNameIndex(CHARACTERS);
  assert.equal(relationEndpointName(index, 1), '林砚');
  assert.equal(relationEndpointName(index, '2'), '苏晚', '数字字符串 id 也能命中');
  assert.equal(relationEndpointName(index, 99), '#99', '找不到人物回退 #id');
  assert.equal(relationEndpointName(index, null), '#?');
  assert.equal(relationEndpointName(index, 'abc'), '#?', '非法 id 回退 #?');
  assert.equal(relationEndpointName(null, 3), '#3', '空查找表也回退 #id');

  const relation = {
    fromCharacterId: 1,
    toCharacterId: 2,
    relationType: '  同门  ',
    description: null,
  };
  assert.equal(relationSummary(relation, index), '林砚 → 同门 → 苏晚');
  assert.equal(
    relationSummary({ ...relation, toCharacterId: 404 }, index),
    '林砚 → 同门 → #404',
    '一端缺失也要渲染出 #id',
  );
  assert.equal(
    relationSummary({ ...relation, relationType: '   ' }, index),
    '林砚 → 未填写关系 → 苏晚',
    '关系类型为空时用兜底文案',
  );
  assert.equal(relationSummary(null, index), '#? → 未填写关系 → #?');
});

test('filterRelationsByCharacters：端点人物不存在的关系被过滤，不改原数组', () => {
  const relations = [
    { id: 10, fromCharacterId: 1, toCharacterId: 2 },
    { id: 11, fromCharacterId: 1, toCharacterId: 7 },
    { id: 12, fromCharacterId: 2, toCharacterId: 999 },
    { id: 13, fromCharacterId: '7', toCharacterId: '1' },
    { id: 14, fromCharacterId: null, toCharacterId: 1 },
  ];
  const kept = filterRelationsByCharacters(relations, CHARACTERS);
  assert.deepEqual(
    kept.map((row) => row.id),
    [10, 11, 13],
    '仅保留两端都还在人物列表里的关系（id 类型不一致也按数值比对）',
  );
  assert.equal(relations.length, 5, '原数组不应被修改');

  // 人物被删掉后，引用它的关系立即消失。
  const afterDelete = filterRelationsByCharacters(relations, CHARACTERS.filter((c) => c.id !== 2));
  assert.deepEqual(
    afterDelete.map((row) => row.id),
    [11, 13],
    '删除人物 2 后，引用 2 的关系（10 / 12）应被过滤掉，其余保留',
  );
  assert.deepEqual(filterRelationsByCharacters(relations, []), [], '人物列表为空时全部过滤');
  assert.deepEqual(filterRelationsByCharacters(null, CHARACTERS), []);
  assert.deepEqual(filterRelationsByCharacters([], CHARACTERS), []);
});

test('normalizeRelationInput：关系类型必填、两端必填且不能相同', () => {
  for (const bad of [
    undefined,
    null,
    {},
    { fromCharacterId: 1, toCharacterId: 2 },
    { fromCharacterId: 1, toCharacterId: 2, relationType: '   ' },
  ]) {
    const result = normalizeRelationInput(bad);
    assert.equal(result.ok, false, `relationType 为空应被拒绝：${JSON.stringify(bad)}`);
    assert.match(result.error, /关系类型不能为空/);
  }

  assert.equal(normalizeRelationInput({ relationType: '同门' }).ok, false);
  assert.match(
    normalizeRelationInput({ toCharacterId: 2, relationType: '同门' }).error,
    /起点/,
  );
  assert.match(
    normalizeRelationInput({ fromCharacterId: 1, relationType: '同门' }).error,
    /终点/,
  );

  for (const badId of [0, -1, 1.5, '', 'abc', null, undefined, true]) {
    const result = normalizeRelationInput({
      fromCharacterId: badId,
      toCharacterId: 2,
      relationType: '同门',
    });
    assert.equal(result.ok, false, `fromCharacterId=${JSON.stringify(badId)} 应被拒绝`);
  }

  const same = normalizeRelationInput({
    fromCharacterId: '3',
    toCharacterId: 3,
    relationType: '同门',
  });
  assert.equal(same.ok, false, '两端相同应被拒绝（不支持自指）');
  assert.match(same.error, /不能相同/);
});

test('normalizeRelationInput：成功时归一类型与可空描述（下拉框字符串 id 转数字）', () => {
  const ok = normalizeRelationInput({
    fromCharacterId: '1',
    toCharacterId: 2,
    relationType: '  宿敌  ',
    description: '  十年前结下的仇  ',
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value, {
    fromCharacterId: 1,
    toCharacterId: 2,
    relationType: '宿敌',
    description: '十年前结下的仇',
  });

  for (const emptyDesc of ['', '   ', undefined, null, 42]) {
    const result = normalizeRelationInput({
      fromCharacterId: 1,
      toCharacterId: 2,
      relationType: '同门',
      description: emptyDesc,
    });
    assert.equal(result.ok, true);
    assert.equal(result.value.description, null, '空描述应落成 null');
  }
});

test('diffRelationInput：只返回改动的 relationType / description', () => {
  const original = { relationType: '同门', description: '一起长大' };
  assert.deepEqual(diffRelationInput(original, { relationType: ' 同门 ', description: '一起长大' }), {});
  assert.deepEqual(
    diffRelationInput(original, { relationType: '宿敌', description: '一起长大' }),
    { relationType: '宿敌' },
    '只改类型时不应带 description',
  );
  assert.deepEqual(
    diffRelationInput(original, { relationType: '同门', description: '   ' }),
    { description: null },
    '描述清空应传 null',
  );
  assert.deepEqual(diffRelationInput(original, { relationType: '', description: '一起长大' }), {}, '空类型不参与差分（由校验报错）');
  assert.deepEqual(diffRelationInput(original, null), { description: null });
  assert.deepEqual(diffRelationInput(null, null), {});
  assert.deepEqual(
    diffRelationInput({ relationType: '同门', description: null }, { relationType: '同门', description: '新描述' }),
    { description: '新描述' },
  );
});

test('relationFormValues：null 描述回填空串，非法入参兜底', () => {
  assert.deepEqual(
    relationFormValues({ relationType: '同门', description: null }),
    { relationType: '同门', description: '' },
  );
  assert.deepEqual(
    relationFormValues({ relationType: '宿敌', description: '旧怨' }),
    { relationType: '宿敌', description: '旧怨' },
  );
  assert.deepEqual(relationFormValues(null), { relationType: '', description: '' });
  assert.deepEqual(relationFormValues({ relationType: 42, description: ['x'] }), {
    relationType: '',
    description: '',
  });
});
