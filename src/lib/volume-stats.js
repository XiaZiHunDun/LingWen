/** 章节目录「卷级统计」纯函数：分组、计数、字数求和、展示文案。 */

/** 未分卷分组的展示名。 */
export const UNGROUPED_VOLUME_LABEL = '未分卷';

/**
 * 归一化卷名：null / undefined / 非字符串 / 纯空白 一律视为未分卷（返回 ''）。
 * @param {unknown} volume
 * @returns {string}
 */
export function normalizeVolumeName(volume) {
  if (typeof volume !== 'string') return '';
  return volume.trim();
}

/**
 * 单章字数：null / undefined / 非数字 / 负数 一律按 0 计。
 * @param {unknown} wordCount
 * @returns {number}
 */
function chapterWordCount(wordCount) {
  if (typeof wordCount !== 'number' || !Number.isFinite(wordCount)) return 0;
  return wordCount > 0 ? wordCount : 0;
}

/**
 * 按卷分组：有卷章节保持「卷名首次出现」的顺序；未分卷（空串 / 纯空白 / null）始终排在最后。
 * @param {readonly any[] | null | undefined} chapters
 * @returns {Array<{ volume: string, label: string, chapters: any[], chapterCount: number, wordCount: number }>}
 */
export function groupChaptersByVolume(chapters) {
  const list = Array.isArray(chapters) ? chapters : [];
  /** @type {Map<string, { volume: string, label: string, chapters: any[], chapterCount: number, wordCount: number }>} */
  const named = new Map();
  const ungrouped = {
    volume: '',
    label: UNGROUPED_VOLUME_LABEL,
    chapters: [],
    chapterCount: 0,
    wordCount: 0,
  };

  for (const chapter of list) {
    if (chapter === null || chapter === undefined) continue;
    const volume = normalizeVolumeName(chapter.volume);
    let group;
    if (volume === '') {
      group = ungrouped;
    } else {
      group = named.get(volume);
      if (group === undefined) {
        group = { volume, label: volume, chapters: [], chapterCount: 0, wordCount: 0 };
        named.set(volume, group);
      }
    }
    group.chapters.push(chapter);
    group.chapterCount += 1;
    group.wordCount += chapterWordCount(chapter.wordCount);
  }

  const groups = [...named.values()];
  // 未分卷分组只在有章节时出现，且恒定排在所有有卷分组之后。
  if (ungrouped.chapterCount > 0) groups.push(ungrouped);
  return groups;
}

/**
 * 卷统计展示文案：「N 章 · M 字」。缺字段按 0 处理。
 * @param {{ chapterCount?: number | null, wordCount?: number | null } | null | undefined} group
 * @returns {string}
 */
export function formatVolumeStat(group) {
  const chapterCount =
    group !== null && group !== undefined && typeof group.chapterCount === 'number'
      ? group.chapterCount
      : 0;
  const wordCount =
    group !== null && group !== undefined && typeof group.wordCount === 'number'
      ? group.wordCount
      : 0;
  return `${chapterCount} 章 · ${wordCount} 字`;
}
