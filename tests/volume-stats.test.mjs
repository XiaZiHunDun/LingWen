import test from 'node:test';
import assert from 'node:assert/strict';

import {
  UNGROUPED_VOLUME_LABEL,
  formatVolumeStat,
  groupChaptersByVolume,
  normalizeVolumeName,
} from '../src/lib/volume-stats.js';

/** 造一条最简章节（只带分组相关字段）。 */
function chapter(id, volume, wordCount) {
  return { id, title: `第 ${id} 章`, volume, wordCount };
}

test('normalizeVolumeName：null / undefined / 非字符串 / 纯空白都归一成未分卷（空串）', () => {
  assert.equal(normalizeVolumeName(null), '');
  assert.equal(normalizeVolumeName(undefined), '');
  assert.equal(normalizeVolumeName(''), '');
  assert.equal(normalizeVolumeName('   '), '');
  assert.equal(normalizeVolumeName('\t\n　'), '');
  assert.equal(normalizeVolumeName(42), '');
  assert.equal(normalizeVolumeName(' 第一卷 '), '第一卷');
});

test('groupChaptersByVolume：空卷名 / 空白卷名 / 缺字段的章节归入「未分卷」分组', () => {
  const groups = groupChaptersByVolume([
    chapter(1, '第一卷', 100),
    chapter(2, '', 10),
    chapter(3, '   ', 20),
    chapter(4, null, 30),
    { id: 5, title: '缺字段章节' },
  ]);

  const ungrouped = groups.find((group) => group.volume === '');
  assert.ok(ungrouped, '应存在未分卷分组');
  assert.equal(ungrouped.label, UNGROUPED_VOLUME_LABEL);
  assert.deepEqual(
    ungrouped.chapters.map((item) => item.id),
    [2, 3, 4, 5],
  );
  assert.equal(ungrouped.chapterCount, 4);
  // 缺 wordCount 的章节按 0 计
  assert.equal(ungrouped.wordCount, 60);
});

test('groupChaptersByVolume：未分卷分组始终排在所有有卷分组之后', () => {
  const groups = groupChaptersByVolume([
    chapter(1, null, 5),
    chapter(2, '第一卷', 100),
    chapter(3, '  ', 6),
    chapter(4, '第二卷', 200),
  ]);

  assert.deepEqual(
    groups.map((group) => group.label),
    ['第一卷', '第二卷', UNGROUPED_VOLUME_LABEL],
  );
  assert.equal(groups[groups.length - 1].volume, '');
});

test('groupChaptersByVolume：没有未分卷章节时不产出未分卷分组', () => {
  const groups = groupChaptersByVolume([chapter(1, '第一卷', 1), chapter(2, '第一卷', 2)]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].chapterCount, 2);
});

test('groupChaptersByVolume：字数为该卷所有章节 wordCount 之和，null 当 0', () => {
  const groups = groupChaptersByVolume([
    chapter(1, '第一卷', 1200),
    chapter(2, '第一卷', null),
    chapter(3, '第一卷', 0),
    chapter(4, '第一卷', 800),
  ]);

  assert.equal(groups.length, 1);
  assert.equal(groups[0].chapterCount, 4);
  assert.equal(groups[0].wordCount, 2000);
  assert.equal(formatVolumeStat(groups[0]), '4 章 · 2000 字');
});

test('groupChaptersByVolume：卷顺序保持首次出现顺序（即使章节交错）', () => {
  const groups = groupChaptersByVolume([
    chapter(1, '第二卷', 10),
    chapter(2, '第一卷', 20),
    chapter(3, '第二卷', 30),
    chapter(4, '第三卷', 40),
    chapter(5, '第一卷', 50),
  ]);

  assert.deepEqual(
    groups.map((group) => group.volume),
    ['第二卷', '第一卷', '第三卷'],
  );
  assert.deepEqual(
    groups.map((group) => group.wordCount),
    [40, 70, 40],
  );
  // 卷内章节保持原始先后顺序
  assert.deepEqual(
    groups[1].chapters.map((item) => item.id),
    [2, 5],
  );
});

test('groupChaptersByVolume：空列表 / null / undefined 返回空数组（不抛错）', () => {
  assert.deepEqual(groupChaptersByVolume([]), []);
  assert.deepEqual(groupChaptersByVolume(null), []);
  assert.deepEqual(groupChaptersByVolume(undefined), []);
});

test('formatVolumeStat：输出「N 章 · M 字」，缺字段按 0 处理', () => {
  assert.equal(formatVolumeStat({ chapterCount: 3, wordCount: 1234 }), '3 章 · 1234 字');
  assert.equal(formatVolumeStat({ chapterCount: 1, wordCount: 0 }), '1 章 · 0 字');
  assert.equal(formatVolumeStat({}), '0 章 · 0 字');
  assert.equal(formatVolumeStat(null), '0 章 · 0 字');
  assert.equal(formatVolumeStat(undefined), '0 章 · 0 字');
});
