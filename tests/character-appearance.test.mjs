import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildCharacterAppearanceMap,
  characterSearchTerms,
  countCharacterMentionsInText,
} from '../src/lib/character-appearance.js';
import { selectCharactersForMemory } from '../src/lib/chapter-context-memory.js';

test('characterSearchTerms 收集名称与别名且去重', () => {
  const terms = characterSearchTerms({ name: '林一', aliases: '小林,林一' });
  assert.deepEqual(terms, ['林一', '小林']);
});

test('buildCharacterAppearanceMap 统计当前章之前的出场', () => {
  const characters = [{ id: 1, name: '林一' }, { id: 2, name: '路人甲' }];
  const chapters = [
    { id: 1, seq: 1, title: '起', content: '林一出门' },
    { id: 2, seq: 2, title: '遇', content: '林一再见林一' },
    { id: 3, seq: 3, title: '写', content: '' },
  ];
  const map = buildCharacterAppearanceMap(characters, chapters, { id: 3, seq: 3 });
  assert.equal(map.get(1)?.chapterCount, 2);
  assert.equal(map.get(1)?.mentionCount, countCharacterMentionsInText('林一再见林一', ['林一']) + countCharacterMentionsInText('林一出门', ['林一']));
  assert.equal(map.get(2)?.mentionCount, 0);
});

test('selectCharactersForMemory 出场多的角色优先于仅本章相关文本', () => {
  const characters = [
    { id: 1, name: '沈九斤', status: 'active' },
    { id: 2, name: '林一', status: 'active' },
  ];
  const chapters = [
    { id: 1, seq: 1, content: '林一林一林一' },
    { id: 2, seq: 2, content: '林一' },
    { id: 3, seq: 3, content: '' },
  ];
  const appearanceMap = buildCharacterAppearanceMap(characters, chapters, { id: 3, seq: 3 });
  const picked = selectCharactersForMemory(characters, '沈九斤雨夜', 1, appearanceMap);
  assert.equal(picked[0].name, '林一');
});