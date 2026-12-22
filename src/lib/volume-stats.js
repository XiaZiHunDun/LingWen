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
 * 卷管理面板用的卷列表：按卷汇总章节数与总字数，并保证「空卷」也能出现在列表里。
 * - 有卷分组保持「卷名首次出现」顺序；
 * - options.declaredVolumes 里声明过但当前还没有任何章节的卷名，按声明顺序追加为空卷（0 章 · 0 字）；
 * - 「未分卷」分组默认恒排在最后（options.includeUngrouped === false 时可隐去），
 *   没有未分卷章节时它就是一条 0 章 · 0 字的空卷占位。
 *
 * @param {readonly any[] | null | undefined} chapters
 * @param {{ declaredVolumes?: readonly unknown[] | null, includeUngrouped?: boolean } | null} [options]
 * @returns {Array<{ volume: string, label: string, chapters: any[], chapterCount: number, wordCount: number, empty: boolean }>}
 */
export function buildVolumeList(chapters, options) {
  const groups = groupChaptersByVolume(chapters);
  const includeUngrouped = options?.includeUngrouped !== false;
  const declared = Array.isArray(options?.declaredVolumes) ? options.declaredVolumes : [];

  /** @type {Array<{ volume: string, label: string, chapters: any[], chapterCount: number, wordCount: number, empty: boolean }>} */
  const list = [];
  const seen = new Set();
  let ungrouped = null;

  for (const group of groups) {
    if (group.volume === '') {
      ungrouped = group;
      continue;
    }
    seen.add(group.volume);
    list.push({ ...group, empty: group.chapterCount === 0 });
  }

  // 已声明但还没有章节的卷：按声明顺序补成空卷，重复 / 空白卷名忽略。
  for (const name of declared) {
    const volume = normalizeVolumeName(name);
    if (volume === '' || seen.has(volume)) continue;
    seen.add(volume);
    list.push({
      volume,
      label: volume,
      chapters: [],
      chapterCount: 0,
      wordCount: 0,
      empty: true,
    });
  }

  if (ungrouped !== null) {
    list.push({ ...ungrouped, empty: ungrouped.chapterCount === 0 });
  } else if (includeUngrouped) {
    list.push({
      volume: '',
      label: UNGROUPED_VOLUME_LABEL,
      chapters: [],
      chapterCount: 0,
      wordCount: 0,
      empty: true,
    });
  }

  return list;
}

/**
 * 卷行展示文案：「卷名 · N 章 · M 字」；空卷为「卷名 · 0 章 · 0 字」。
 * 缺 label / 卷名（null、空串、纯空白）时按「未分卷」展示。
 * @param {{ volume?: string | null, label?: string | null, chapterCount?: number | null, wordCount?: number | null } | null | undefined} item
 * @returns {string}
 */
export function formatVolumeLine(item) {
  const rawLabel = item !== null && item !== undefined ? item.label : null;
  let label = typeof rawLabel === 'string' ? rawLabel.trim() : '';
  if (label === '') {
    const volume = normalizeVolumeName(item !== null && item !== undefined ? item.volume : null);
    label = volume === '' ? UNGROUPED_VOLUME_LABEL : volume;
  }
  return `${label} · ${formatVolumeStat(item)}`;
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
