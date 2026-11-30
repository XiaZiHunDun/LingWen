import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CHARACTER_STATUSES,
  DEFAULT_CHARACTER_STATUS,
  characterFormValues,
  characterStatusLabel,
  diffCharacterInput,
  normalizeCharacterAliases,
  normalizeCharacterInput,
  normalizeCharacterStatus,
  normalizeOptionalText,
} from '../src/lib/character-form.js';

test('normalizeCharacterInput：name 必填，trim 后为空一律拒绝', () => {
  for (const bad of [undefined, null, {}, { name: '' }, { name: '   ' }, { name: '\t\n' }]) {
    const result = normalizeCharacterInput(bad);
    assert.equal(result.ok, false, `name=${JSON.stringify(bad)} 应被拒绝`);
    assert.match(result.error, /名称不能为空/);
  }
  assert.equal(normalizeCharacterInput({ name: 123 }).ok, false, '非字符串 name 应被拒绝');
  assert.equal(normalizeCharacterInput({ name: ['林砚'] }).ok, false, '数组 name 应被拒绝');

  const ok = normalizeCharacterInput({ name: '  林砚  ' });
  assert.equal(ok.ok, true);
  assert.equal(ok.value.name, '林砚', 'name 应 trim');
});

test('normalizeCharacterInput：aliases 逗号文本归一（去空白 / 去空项 / 去重 / 统一分隔符）', () => {
  const result = normalizeCharacterInput({
    name: '苏晚',
    aliases: ' 小晚,晚娘 ，阿晚、小晚； ',
  });
  assert.equal(result.ok, true);
  assert.equal(result.value.aliases, '小晚,晚娘,阿晚', '应统一成半角逗号并去重');

  assert.equal(normalizeCharacterAliases('  '), null, '全空白 → null');
  assert.equal(normalizeCharacterAliases(',,，、'), null, '只有分隔符 → null');
  assert.equal(normalizeCharacterAliases(undefined), null);
  assert.equal(normalizeCharacterAliases(null), null);
  assert.equal(normalizeCharacterAliases(42), null, '非字符串非数组 → null');
  assert.equal(normalizeCharacterAliases([' 小晚 ', '晚娘']), '小晚,晚娘', '数组元素按单项处理');
  assert.equal(normalizeCharacterAliases('阿砚'), '阿砚', '单个别名原样返回');
});

test('normalizeCharacterInput：role / description 可空，trim 后为空落 null', () => {
  const filled = normalizeCharacterInput({
    name: '林砚',
    role: '  持灯人 ',
    description: ' 少年持灯夜行。 ',
  });
  assert.equal(filled.ok, true);
  assert.equal(filled.value.role, '持灯人');
  assert.equal(filled.value.description, '少年持灯夜行。');

  const empty = normalizeCharacterInput({
    name: '林砚',
    role: '   ',
    description: '',
  });
  assert.equal(empty.ok, true);
  assert.equal(empty.value.role, null);
  assert.equal(empty.value.description, null);
  assert.equal(empty.value.aliases, null);
  assert.equal(normalizeOptionalText(null), null);
  assert.equal(normalizeOptionalText(' ok '), 'ok');
});

test('normalizeCharacterInput：status 只接受白名单，缺省为 active', () => {
  assert.deepEqual(CHARACTER_STATUSES, ['active', 'archived']);
  assert.equal(DEFAULT_CHARACTER_STATUS, 'active');

  assert.equal(normalizeCharacterInput({ name: '林砚' }).value.status, 'active', '缺省 active');
  assert.equal(normalizeCharacterInput({ name: '林砚', status: null }).value.status, 'active');
  assert.equal(normalizeCharacterInput({ name: '林砚', status: '' }).value.status, 'active');
  assert.equal(normalizeCharacterInput({ name: '林砚', status: 'archived' }).value.status, 'archived');

  for (const bad of ['Active', 'deleted', 'removed', 1, {}]) {
    const result = normalizeCharacterInput({ name: '林砚', status: bad });
    assert.equal(result.ok, false, `status=${JSON.stringify(bad)} 应被拒绝`);
    assert.match(result.error, /状态非法/);
  }
  assert.equal(normalizeCharacterStatus('  archived '), 'archived', '合法值 trim 后可用');
  assert.equal(normalizeCharacterStatus('nope'), null);
});

test('diffCharacterInput：只回传真正改动的字段', () => {
  const original = {
    name: '林砚',
    aliases: '阿砚,小砚',
    role: '持灯人',
    description: '少年持灯。',
    status: 'active',
  };

  assert.deepEqual(diffCharacterInput(original, { ...original }), {}, '完全一致时没有改动');

  const sameAliases = diffCharacterInput(original, { ...original, aliases: ' 阿砚 , 小砚 ' });
  assert.deepEqual(sameAliases, {}, '别名归一后一致不算改动');

  assert.deepEqual(diffCharacterInput(original, { ...original, role: '夜行灯主' }), {
    role: '夜行灯主',
  });

  assert.deepEqual(diffCharacterInput(original, { ...original, aliases: '' }), { aliases: null });

  assert.deepEqual(diffCharacterInput(original, { ...original, status: 'archived' }), {
    status: 'archived',
  });

  assert.deepEqual(
    diffCharacterInput(original, { ...original, name: ' 林砚之 ', description: '' }),
    { name: '林砚之', description: null },
    '多字段改动应一并回传',
  );

  assert.deepEqual(diffCharacterInput(original, { ...original, name: '   ' }), {}, '非法新值不回传');
  assert.deepEqual(diffCharacterInput(null, original), {}, '原始值非法时按无改动处理');
});

test('characterFormValues：服务端行 → 表单值，缺字段兜底', () => {
  const values = characterFormValues({
    name: '苏晚',
    aliases: '小晚,晚娘',
    role: null,
    description: null,
    status: 'archived',
  });
  assert.deepEqual(values, {
    name: '苏晚',
    aliases: '小晚,晚娘',
    role: '',
    description: '',
    status: 'archived',
  });

  assert.deepEqual(characterFormValues(null), {
    name: '',
    aliases: '',
    role: '',
    description: '',
    status: 'active',
  });

  const weird = characterFormValues({ name: '林砚', aliases: 42, status: 'nope' });
  assert.equal(weird.aliases, '', '非字符串 aliases 兜底成空串');
  assert.equal(weird.status, 'active', '非法 status 兜底成默认值');
});

test('characterStatusLabel：常见状态有中文标签，未知值原样回显', () => {
  assert.equal(characterStatusLabel('active'), '在场');
  assert.equal(characterStatusLabel(' archived '), '归档');
  assert.equal(characterStatusLabel('paused'), 'paused', '未知状态不静默丢弃');
  assert.equal(characterStatusLabel(''), '在场', '空状态按默认展示');
  assert.equal(characterStatusLabel(null), '在场');
});
