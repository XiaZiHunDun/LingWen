import test from 'node:test';
import assert from 'node:assert/strict';

import {
  UNGROUPED_VOLUME_LABEL,
  buildBookVolumeSummary,
  buildVolumeList,
  formatFinalProgress,
  formatFinalRate,
  formatVolumeLine,
  formatVolumeStat,
  groupChaptersByVolume,
  normalizeVolumeName,
} from '../src/lib/volume-stats.js';

/** 造一条最简章节（只带分组相关字段）。 */
function chapter(id, volume, wordCount) {
  return { id, title: `第 ${id} 章`, volume, wordCount };
}

/** 造一条带状态的最简章节。 */
function statusChapter(id, volume, wordCount, status) {
  return { id, title: `第 ${id} 章`, volume, wordCount, status };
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

test('buildVolumeList：每卷一行，按首次出现排序，未分卷排最后', () => {
  const list = buildVolumeList([
    chapter(1, '第一卷', 100),
    chapter(2, '第二卷', 50),
    chapter(3, '第一卷', 200),
    chapter(4, null, 10),
  ]);

  assert.deepEqual(
    list.map((item) => [item.volume, item.label, item.chapterCount, item.wordCount, item.empty]),
    [
      ['第一卷', '第一卷', 2, 300, false],
      ['第二卷', '第二卷', 1, 50, false],
      ['', UNGROUPED_VOLUME_LABEL, 1, 10, false],
    ],
  );
  assert.deepEqual(
    list[0].chapters.map((item) => item.id),
    [1, 3],
  );
});

test('buildVolumeList：没有章节（空书）也返回一条 0 章 · 0 字的未分卷占位（空卷）', () => {
  for (const input of [[], null, undefined]) {
    const list = buildVolumeList(input);
    assert.equal(list.length, 1);
    assert.equal(list[0].volume, '');
    assert.equal(list[0].label, UNGROUPED_VOLUME_LABEL);
    assert.equal(list[0].chapterCount, 0);
    assert.equal(list[0].wordCount, 0);
    assert.equal(list[0].empty, true);
    assert.equal(formatVolumeLine(list[0]), '未分卷 · 0 章 · 0 字');
  }
});

test('buildVolumeList：章节全都分了卷时，未分卷是一条 0 章 · 0 字的空卷占位；includeUngrouped=false 可隐去', () => {
  const input = [chapter(1, '第一卷', 100)];
  const withPlaceholder = buildVolumeList(input);
  assert.deepEqual(
    withPlaceholder.map((item) => [item.volume, item.chapterCount, item.wordCount, item.empty]),
    [
      ['第一卷', 1, 100, false],
      ['', 0, 0, true],
    ],
  );

  const hidden = buildVolumeList(input, { includeUngrouped: false });
  assert.deepEqual(
    hidden.map((item) => item.volume),
    ['第一卷'],
  );

  // 有真实未分卷章节时，includeUngrouped=false 也不能把真实分组丢掉。
  const mixed = buildVolumeList([chapter(1, '第一卷', 100), chapter(2, '', 5)], {
    includeUngrouped: false,
  });
  assert.deepEqual(
    mixed.map((item) => [item.volume, item.chapterCount]),
    [
      ['第一卷', 1],
      ['', 1],
    ],
  );
});

test('buildVolumeList：declaredVolumes 补出空卷（0 章 · 0 字），去重并忽略空白 / 非法卷名', () => {
  const list = buildVolumeList([chapter(1, '第一卷', 100)], {
    declaredVolumes: ['第二卷', '  第一卷  ', '', '   ', null, 42, '第二卷', ' 第三卷 '],
  });

  assert.deepEqual(
    list.map((item) => [item.label, item.chapterCount, item.wordCount, item.empty]),
    [
      ['第一卷', 1, 100, false],
      ['第二卷', 0, 0, true],
      ['第三卷', 0, 0, true],
      [UNGROUPED_VOLUME_LABEL, 0, 0, true],
    ],
  );
  assert.deepEqual(list[1].chapters, []);
});

test('formatVolumeLine：「卷名 · N 章 · M 字」，空卷为「卷名 · 0 章 · 0 字」', () => {
  assert.equal(formatVolumeLine({ label: '第一卷', chapterCount: 2, wordCount: 3000 }), '第一卷 · 2 章 · 3000 字');
  assert.equal(formatVolumeLine({ volume: '第二卷', chapterCount: 0, wordCount: 0 }), '第二卷 · 0 章 · 0 字');
  // 缺 label 时用 volume 兜底；卷名也缺 / 纯空白 → 未分卷
  assert.equal(formatVolumeLine({ volume: '  第三卷 ', chapterCount: 1, wordCount: 5 }), '第三卷 · 1 章 · 5 字');
  assert.equal(formatVolumeLine({ label: '  ', volume: null, chapterCount: 0, wordCount: 0 }), '未分卷 · 0 章 · 0 字');
  assert.equal(formatVolumeLine({}), '未分卷 · 0 章 · 0 字');
  assert.equal(formatVolumeLine(null), '未分卷 · 0 章 · 0 字');
  assert.equal(formatVolumeLine(undefined), '未分卷 · 0 章 · 0 字');
});

test('卷管理面板（/books/[id]/volumes）走 buildVolumeList / formatVolumeLine 纯函数', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../src/app/books/[id]/volumes/page.tsx', import.meta.url), 'utf8');
  assert.match(source, /buildVolumeList/);
  assert.match(source, /formatVolumeLine/);
  // 卷改名 / 清除卷复用整书卷重命名接口
  assert.match(source, /\/volumes`/);
});

test('finalCount：只统计 status === "final" 的章节，其它状态（draft / 缺失 / 非法值）都不计入', () => {
  const groups = groupChaptersByVolume([
    statusChapter(1, '第一卷', 100, 'final'),
    statusChapter(2, '第一卷', 200, 'draft'),
    statusChapter(3, '第一卷', 300, null),
    chapter(4, '第一卷', 400),
    statusChapter(5, '第一卷', 500, 'unknown'),
    statusChapter(6, '第一卷', 600, ' final '),
    statusChapter(7, '第一卷', 700, 42),
  ]);

  assert.equal(groups.length, 1);
  assert.equal(groups[0].chapterCount, 7);
  assert.equal(groups[0].finalCount, 2);
  // formatVolumeLine 输出不受 finalCount 影响
  assert.equal(formatVolumeLine(groups[0]), '第一卷 · 7 章 · 2800 字');
});

test('finalCount：buildVolumeList 每卷各自计算定稿章数（含未分卷分组）', () => {
  const list = buildVolumeList([
    statusChapter(1, '第一卷', 100, 'final'),
    statusChapter(2, '第一卷', 100, 'final'),
    statusChapter(3, '第一卷', 100, 'draft'),
    statusChapter(4, '第二卷', 50, 'draft'),
    statusChapter(5, null, 10, 'final'),
  ]);

  assert.deepEqual(
    list.map((item) => [item.volume, item.chapterCount, item.finalCount]),
    [
      ['第一卷', 3, 2],
      ['第二卷', 1, 0],
      ['', 1, 1],
    ],
  );
  // 展示文案：「定稿 X/Y 章」，Y 为该卷总章数
  assert.deepEqual(
    list.map((item) => formatFinalProgress(item)),
    ['定稿 2/3 章', '定稿 0/1 章', '定稿 1/1 章'],
  );
});

test('finalCount：空卷（空书占位 / 未分卷占位 / declaredVolumes）一律为 0，展示「定稿 0/0 章」', () => {
  const emptyBook = buildVolumeList([]);
  assert.equal(emptyBook.length, 1);
  assert.equal(emptyBook[0].finalCount, 0);
  assert.equal(emptyBook[0].chapterCount, 0);
  assert.equal(formatFinalProgress(emptyBook[0]), '定稿 0/0 章');
  assert.equal(formatVolumeLine(emptyBook[0]), '未分卷 · 0 章 · 0 字');

  const withDeclared = buildVolumeList([statusChapter(1, '第一卷', 100, 'final')], {
    declaredVolumes: ['第二卷'],
  });
  assert.deepEqual(
    withDeclared.map((item) => [item.label, item.chapterCount, item.finalCount, item.empty]),
    [
      ['第一卷', 1, 1, false],
      ['第二卷', 0, 0, true],
      [UNGROUPED_VOLUME_LABEL, 0, 0, true],
    ],
  );
  assert.equal(formatFinalProgress(withDeclared[1]), '定稿 0/0 章');
  assert.equal(formatFinalProgress(withDeclared[2]), '定稿 0/0 章');
});

test('formatFinalProgress：缺字段 / null / undefined 按 0 处理', () => {
  assert.equal(formatFinalProgress({ chapterCount: 4, finalCount: 3 }), '定稿 3/4 章');
  assert.equal(formatFinalProgress({ chapterCount: 0, finalCount: 0 }), '定稿 0/0 章');
  assert.equal(formatFinalProgress({ chapterCount: 3 }), '定稿 0/3 章');
  assert.equal(formatFinalProgress({ finalCount: 2 }), '定稿 2/0 章');
  assert.equal(formatFinalProgress({}), '定稿 0/0 章');
  assert.equal(formatFinalProgress(null), '定稿 0/0 章');
  assert.equal(formatFinalProgress(undefined), '定稿 0/0 章');
});

test('卷管理面板：展示「定稿 X/Y 章」（走 formatFinalProgress）', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../src/app/books/[id]/volumes/page.tsx', import.meta.url), 'utf8');
  assert.match(source, /formatFinalProgress/);
  assert.match(source, /status\?: string \| null/);
});

test('formatFinalRate：四舍五入取整并加 %，总章数为 0 一律「0%」', () => {
  // 空书 / 空卷
  assert.equal(formatFinalRate(0, 0), '0%');
  // 部分定稿 / 全部定稿 / 未定稿
  assert.equal(formatFinalRate(3, 4), '75%');
  assert.equal(formatFinalRate(4, 4), '100%');
  assert.equal(formatFinalRate(1, 1), '100%');
  assert.equal(formatFinalRate(0, 5), '0%');
  // 四舍五入边界：2/3 = 66.67% → 67%；1/3 = 33.33% → 33%；1/8 = 12.5% → 13%
  assert.equal(formatFinalRate(2, 3), '67%');
  assert.equal(formatFinalRate(1, 3), '33%');
  assert.equal(formatFinalRate(1, 8), '13%');
  assert.equal(formatFinalRate(5, 8), '63%');
  // 总章数为 0 时无论定稿章数多少都返回 0%（不做除零）
  assert.equal(formatFinalRate(3, 0), '0%');
});

test('formatFinalRate：缺字段 / null / undefined / 负数 / 非法值都按 0 处理', () => {
  assert.equal(formatFinalRate(null, null), '0%');
  assert.equal(formatFinalRate(undefined, undefined), '0%');
  assert.equal(formatFinalRate(2, null), '0%');
  assert.equal(formatFinalRate(null, 4), '0%');
  assert.equal(formatFinalRate(-1, 4), '0%');
  assert.equal(formatFinalRate(3, -4), '0%');
  assert.equal(formatFinalRate(Number.NaN, 4), '0%');
  assert.equal(formatFinalRate(3, Number.POSITIVE_INFINITY), '0%');
  assert.equal(formatFinalRate('3', '4'), '0%');
});

test('buildBookVolumeSummary：空书（0 卷 / 0 章 / 0 字 / 0%）', () => {
  for (const chapters of [[], null, undefined]) {
    const summary = buildBookVolumeSummary(buildVolumeList(chapters));
    assert.deepEqual(summary, {
      volumeCount: 0,
      chapterCount: 0,
      wordCount: 0,
      finalCount: 0,
      finalRate: '0%',
    });
    // 全书定稿进度沿用 formatFinalProgress
    assert.equal(formatFinalProgress(summary), '定稿 0/0 章');
  }
  // 直接传空 / 非法入参也不抛错
  for (const input of [[], null, undefined]) {
    assert.deepEqual(buildBookVolumeSummary(input), {
      volumeCount: 0,
      chapterCount: 0,
      wordCount: 0,
      finalCount: 0,
      finalRate: '0%',
    });
  }
});

test('buildBookVolumeSummary：部分定稿的多卷全书汇总', () => {
  const list = buildVolumeList([
    statusChapter(1, '第一卷', 1000, 'final'),
    statusChapter(2, '第一卷', 2000, 'final'),
    statusChapter(3, '第一卷', 500, 'draft'),
    statusChapter(4, '第二卷', 300, 'draft'),
    statusChapter(5, '第二卷', 700, 'draft'),
    statusChapter(6, null, 100, 'final'),
  ]);
  const summary = buildBookVolumeSummary(list);

  // 3 行都有章节 → 3 个卷行（含未分卷行）
  assert.equal(summary.volumeCount, 3);
  assert.equal(summary.chapterCount, 6);
  assert.equal(summary.wordCount, 4600);
  assert.equal(summary.finalCount, 3);
  assert.equal(summary.finalRate, '50%');
  assert.equal(formatFinalProgress(summary), '定稿 3/6 章');
  // 单卷定稿占比各自独立
  assert.deepEqual(
    list.map((item) => formatFinalRate(item.finalCount, item.chapterCount)),
    ['67%', '0%', '100%'],
  );
});

test('buildBookVolumeSummary：全部定稿为 100%', () => {
  const list = buildVolumeList([
    statusChapter(1, '第一卷', 100, 'final'),
    statusChapter(2, '第一卷', 200, 'final'),
    statusChapter(3, '第二卷', 300, 'final'),
  ]);
  const summary = buildBookVolumeSummary(list);

  assert.equal(summary.volumeCount, 2);
  assert.equal(summary.chapterCount, 3);
  assert.equal(summary.wordCount, 600);
  assert.equal(summary.finalCount, 3);
  assert.equal(summary.finalRate, '100%');
  assert.equal(formatFinalProgress(summary), '定稿 3/3 章');
  assert.deepEqual(
    list.map((item) => formatFinalRate(item.finalCount, item.chapterCount)),
    ['100%', '100%', '0%'],
  );
});

test('buildBookVolumeSummary：空卷（包含 declaredVolumes）不计入总卷数，但不出错', () => {
  const list = buildVolumeList(
    [statusChapter(1, '第一卷', 100, 'final'), statusChapter(2, '第一卷', 100, 'draft')],
    { declaredVolumes: ['第二卷'] },
  );
  const summary = buildBookVolumeSummary(list);

  // 只有「第一卷」有章节 → 1 卷；第二卷（空卷）与空分卷占位不计入
  assert.equal(summary.volumeCount, 1);
  assert.equal(summary.chapterCount, 2);
  assert.equal(summary.wordCount, 200);
  assert.equal(summary.finalCount, 1);
  assert.equal(summary.finalRate, '50%');
  // 空卷那一行自己仍显示「0%」与「定稿 0/0 章」
  assert.equal(formatFinalRate(list[1].finalCount, list[1].chapterCount), '0%');
  assert.equal(formatFinalProgress(list[1]), '定稿 0/0 章');
});

test('buildBookVolumeSummary：缺字段 / 负数 / 非法计数字段按 0 计', () => {
  const summary = buildBookVolumeSummary([
    { chapterCount: 2, wordCount: 300, finalCount: 1 },
    {},
    null,
    undefined,
    { chapterCount: -5, wordCount: -100, finalCount: -1 },
    { chapterCount: Number.NaN, wordCount: null, finalCount: undefined },
  ]);

  assert.equal(summary.volumeCount, 1);
  assert.equal(summary.chapterCount, 2);
  assert.equal(summary.wordCount, 300);
  assert.equal(summary.finalCount, 1);
  assert.equal(summary.finalRate, '50%');
});

test('卷管理面板：顶部全书汇总行与每卷定稿占比（走 buildBookVolumeSummary / formatFinalRate）', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../src/app/books/[id]/volumes/page.tsx', import.meta.url), 'utf8');
  assert.match(source, /buildBookVolumeSummary/);
  assert.match(source, /formatFinalRate/);
  // 汇总行包含总卷数 / 总章数 / 总字数 / 定稿进度 / 定稿占比
  assert.match(source, /volumeCount/);
  assert.match(source, /chapterCount/);
  assert.match(source, /wordCount/);
  assert.match(source, /formatFinalProgress\(bookSummary\)/);
  assert.match(source, /bookSummary\.finalRate/);
  // 每卷行尾也显示该卷定稿占比
  assert.match(source, /formatFinalRate\(item\.finalCount, item\.chapterCount\)/);
});
