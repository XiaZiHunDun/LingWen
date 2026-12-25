import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildStructuredMemoryBlock,
  isBibleForeshadowResolved,
  isForeshadowBibleCategory,
  partitionBibleByForeshadow,
  scoreCharacterMention,
  selectCharactersForMemory,
} from '../src/lib/chapter-context-memory.js';
import { EXCLUDABLE_BLOCK_KEYS, selectChapterContext } from '../src/lib/chapter-context.js';

test('partitionBibleByForeshadow 拆分伏笔类设定', () => {
  const bible = [
    { id: 1, category: '人物', title: '甲', content: '主角' },
    { id: 2, category: '伏笔', title: '玉佩', content: '后文揭示身世' },
    { id: 3, category: '设定', title: '乙', content: '普通' },
    { id: 4, category: '未回收伏笔', title: '雨夜承诺', content: '第三章要兑现' },
  ];
  const { main, foreshadow } = partitionBibleByForeshadow(bible);
  assert.equal(main.length, 2);
  assert.equal(foreshadow.length, 2);
  assert.ok(isForeshadowBibleCategory('  伏笔  '));
  assert.equal(isForeshadowBibleCategory('人物'), false);
});

test('selectCharactersForMemory 按本章相关度排序', () => {
  const characters = [
    { id: 1, name: '路人', description: '无关' },
    { id: 2, name: '沈九斤', aliases: '九斤叔', description: '剑客' },
    { id: 3, name: '林一', description: '主角' },
  ];
  const picked = selectCharactersForMemory(characters, '雨夜沈九斤与林一对峙', 2);
  assert.equal(picked.length, 2);
  assert.equal(picked[0].name, '沈九斤');
});

test('selectChapterContext 注入 structured memory 且伏笔不进设定块', () => {
  const chapters = [
    { id: 1, seq: 1, title: '开端', summary: '林一出发' },
    { id: 2, seq: 2, title: '雨夜', summary: '沈九斤现身' },
  ];
  const current = { id: 3, seq: 3, title: '对峙', summary: '', content: '' };
  const ctx = selectChapterContext({
    book: { title: '夜行' },
    bible: [
      { id: 10, category: '人物', title: '林一', content: '主角' },
      { id: 11, category: '伏笔', title: '玉佩裂纹', content: '终卷揭示' },
    ],
    characters: [
      { id: 1, name: '林一', role: '主角', description: '少年剑客', status: 'active' },
      { id: 2, name: '沈九斤', role: '对手', description: '雨夜现身', status: 'active' },
    ],
    characterRelations: [
      { fromCharacterId: 1, toCharacterId: 2, relationType: '宿敌', description: null },
    ],
    chapters,
    currentChapter: current,
    instruction: '写沈九斤与林一对话',
  });
  assert.ok(ctx.blocks.some((block) => block.key === 'memory'));
  assert.match(ctx.promptText, /结构化记忆/);
  assert.match(ctx.promptText, /沈九斤/);
  assert.match(ctx.promptText, /玉佩裂纹/);
  assert.equal(ctx.stats.memory.injected, true);
  assert.equal(ctx.stats.memory.foreshadowCount, 1);
  const bibleBlock = ctx.blocks.find((block) => block.key === 'bible');
  assert.ok(bibleBlock !== undefined);
  assert.ok(!bibleBlock.content.includes('玉佩裂纹'));

  const excluded = selectChapterContext({
    book: { title: '夜行' },
    bible: [{ id: 11, category: '伏笔', title: '玉佩', content: 'x' }],
    characters: [{ id: 1, name: '甲', status: 'active' }],
    chapters,
    currentChapter: current,
    excludeKeys: ['memory'],
  });
  assert.equal(excluded.blocks.some((block) => block.key === 'memory'), false);
  assert.equal(excluded.stats.memory.injected, false);
});

test('EXCLUDABLE_BLOCK_KEYS 含 memory', () => {
  assert.ok(EXCLUDABLE_BLOCK_KEYS.includes('memory'));
});

test('buildStructuredMemoryBlock 无内容返回 null', () => {
  assert.equal(buildStructuredMemoryBlock({ characters: [], foreshadowEntries: [] }), null);
});

test('partitionBibleByForeshadow 排除已回收分类', () => {
  const { main, foreshadow } = partitionBibleByForeshadow([
    { category: '已揭示伏笔', title: 'A' },
    { category: '伏笔', title: 'B' },
  ]);
  assert.equal(main.length, 1);
  assert.equal(foreshadow.length, 1);
  assert.equal(main[0].title, 'A');
});

test('partitionBibleByForeshadow 尊重 foreshadowResolved 字段', () => {
  const { main, foreshadow } = partitionBibleByForeshadow([
    { category: '伏笔', title: '已标记', foreshadowResolved: true },
    { category: '伏笔', title: '未标记', foreshadowResolved: false },
  ]);
  assert.equal(main.length, 1);
  assert.equal(foreshadow.length, 1);
  assert.equal(main[0].title, '已标记');
  assert.equal(foreshadow[0].title, '未标记');
  assert.equal(isBibleForeshadowResolved({ category: '伏笔', foreshadowResolved: true }), true);
});

test('buildStructuredMemoryBlock 含出场统计段落', () => {
  const block = buildStructuredMemoryBlock({
    characters: [{ id: 1, name: '林一', status: 'active' }],
    chapters: [{ id: 1, seq: 1, content: '林一开口' }, { id: 2, seq: 2, content: '' }],
    currentChapter: { id: 2, seq: 2 },
    relevanceText: '',
  });
  assert.ok(block !== null);
  assert.match(block.content, /出场统计/);
  assert.match(block.content, /林一：1 章/);
});