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
 * 是否定稿章节：status 去首尾空白后等于 'final' 才算。
 * 其它值（缺失 / null / 'draft' / 非法值）一律不算定稿。
 * @param {any} chapter
 * @returns {boolean}
 */
function isFinalChapter(chapter) {
  if (chapter === null || chapter === undefined) return false;
  const status = chapter.status;
  return typeof status === 'string' && status.trim() === 'final';
}

/**
 * 按卷分组：有卷章节保持「卷名首次出现」的顺序；未分卷（空串 / 纯空白 / null）始终排在最后。
 * 每组额外统计 finalCount（status === 'final' 的定稿章数）。
 * @param {readonly any[] | null | undefined} chapters
 * @returns {Array<{ volume: string, label: string, chapters: any[], chapterCount: number, wordCount: number, finalCount: number }>}
 */
export function groupChaptersByVolume(chapters) {
  const list = Array.isArray(chapters) ? chapters : [];
  /** @type {Map<string, { volume: string, label: string, chapters: any[], chapterCount: number, wordCount: number, finalCount: number }>} */
  const named = new Map();
  const ungrouped = {
    volume: '',
    label: UNGROUPED_VOLUME_LABEL,
    chapters: [],
    chapterCount: 0,
    wordCount: 0,
    finalCount: 0,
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
        group = { volume, label: volume, chapters: [], chapterCount: 0, wordCount: 0, finalCount: 0 };
        named.set(volume, group);
      }
    }
    group.chapters.push(chapter);
    group.chapterCount += 1;
    group.wordCount += chapterWordCount(chapter.wordCount);
    if (isFinalChapter(chapter)) group.finalCount += 1;
  }

  const groups = [...named.values()];
  // 未分卷分组只在有章节时出现，且恒定排在所有有卷分组之后。
  if (ungrouped.chapterCount > 0) groups.push(ungrouped);
  return groups;
}

/**
 * 卷管理面板用的卷列表：按卷汇总章节数、总字数与定稿章数，并保证「空卷」也能出现在列表里。
 * - 有卷分组保持「卷名首次出现」顺序；
 * - options.declaredVolumes 里声明过但当前还没有任何章节的卷名，按声明顺序追加为空卷（0 章 · 0 字 · 定稿 0 章）；
 * - 「未分卷」分组默认恒排在最后（options.includeUngrouped === false 时可隐去），
 *   没有未分卷章节时它就是一条 0 章 · 0 字的空卷占位。
 *
 * @param {readonly any[] | null | undefined} chapters
 * @param {{ declaredVolumes?: readonly unknown[] | null, includeUngrouped?: boolean } | null} [options]
 * @returns {Array<{ volume: string, label: string, chapters: any[], chapterCount: number, wordCount: number, finalCount: number, empty: boolean }>}
 */
export function buildVolumeList(chapters, options) {
  const groups = groupChaptersByVolume(chapters);
  const includeUngrouped = options?.includeUngrouped !== false;
  const declared = Array.isArray(options?.declaredVolumes) ? options.declaredVolumes : [];

  /** @type {Array<{ volume: string, label: string, chapters: any[], chapterCount: number, wordCount: number, finalCount: number, empty: boolean }>} */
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
      finalCount: 0,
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
      finalCount: 0,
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

/**
 * 定稿进度展示文案：「定稿 X/Y 章」，X 为该卷定稿章数（finalCount），Y 为该卷总章数（chapterCount）。
 * 缺字段按 0 处理；空卷（Y = 0）输出「定稿 0/0 章」。
 * @param {{ chapterCount?: number | null, finalCount?: number | null } | null | undefined} item
 * @returns {string}
 */
export function formatFinalProgress(item) {
  const rawFinal = item !== null && item !== undefined ? item.finalCount : null;
  const rawTotal = item !== null && item !== undefined ? item.chapterCount : null;
  const finalCount = typeof rawFinal === 'number' && Number.isFinite(rawFinal) && rawFinal > 0 ? rawFinal : 0;
  const totalCount = typeof rawTotal === 'number' && Number.isFinite(rawTotal) && rawTotal > 0 ? rawTotal : 0;
  return `定稿 ${finalCount}/${totalCount} 章`;
}

/**
 * 非负整数计数：null / undefined / 非数字 / 负数 / NaN / Infinity 一律按 0 计。
 * @param {unknown} value
 * @returns {number}
 */
function safeCount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return value;
}

/**
 * 定稿占比百分比文案：「Math.round(定稿章数 / 总章数 * 100)%」。
 * - 总章数为 0（空书 / 空卷，含 0/0）一律返回「0%」；
 * - 四舍五入取整（如 2/3 → 「67%」，3/4 → 「75%」，1/1 → 「100%」）；
 * - 非法 / 缺失 / 负数入参按 0 处理（「0%」）。
 * @param {number | null | undefined} finalCount 定稿章数
 * @param {number | null | undefined} chapterCount 总章数
 * @returns {string}
 */
export function formatFinalRate(finalCount, chapterCount) {
  const final = safeCount(finalCount);
  const total = safeCount(chapterCount);
  if (total === 0 || final === 0) return '0%';
  return `${Math.round((final / total) * 100)}%`;
}

/** 目标字数输入框校验失败的统一文案（留空 = 无目标）。 */
export const VOLUME_TARGET_INPUT_ERROR = '目标字数必须是非负整数（留空表示无目标）';

/**
 * 归一化卷目标字数（展示 / 计算用）：只接受非负安全整数（>= 0）。
 * null / undefined / 负数 / 小数 / NaN / Infinity / 字符串 / 布尔 / 对象等一律视为「无目标」，返回 null。
 * @param {unknown} value
 * @returns {number | null}
 */
export function normalizeVolumeTarget(value) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return null;
  return value;
}

/**
 * 解析卷管理页「目标字数」输入框的草稿文本：
 *   - 空 / 纯空白 / null / undefined → `{ ok: true, value: null }`（清空目标 = 无目标）；
 *   - 纯非负整数串（如 `'120000'` / `' 90000 '`）或非负安全整数 → `{ ok: true, value: number }`；
 *   - 其余（负数 / 小数 / 非数字字符串 / 超过安全整数 / 布尔 / 对象 / 数组）→ `{ ok: false, error }`。
 * @param {unknown} raw 输入框草稿
 * @returns {{ ok: true, value: number | null } | { ok: false, error: string }}
 */
export function parseVolumeTargetInput(raw) {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw >= 0
      ? { ok: true, value: raw }
      : { ok: false, error: VOLUME_TARGET_INPUT_ERROR };
  }
  if (typeof raw !== 'string') return { ok: false, error: VOLUME_TARGET_INPUT_ERROR };
  const text = raw.trim();
  if (text === '') return { ok: true, value: null };
  if (!/^\d+$/.test(text)) return { ok: false, error: VOLUME_TARGET_INPUT_ERROR };
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed)) return { ok: false, error: VOLUME_TARGET_INPUT_ERROR };
  return { ok: true, value: parsed };
}

/**
 * 卷目标字数进度（卷管理页用）：
 *   - 无目标（target 为 null / 非法 / 缺失）→ `{ hasTarget: false, wordCount, target: null, percent: null,
 *     barPercent: 0, text: '当前 N 字' }`：只显示当前字数，不显示目标与进度条；
 *   - 有目标 → `percent = Math.round(当前字数 / 目标 * 100)`，`barPercent = Math.min(100, percent)`
 *     （进度条封顶 100%，文字百分比可以是实际值，如 120%）；
 *     目标为 0 时不做除法（避免除零），按「0%」处理；text 为「当前 N / 目标 M 字（P%）」。
 * @param {number | null | undefined} wordCount 该卷当前字数
 * @param {number | null | undefined} targetWordCount 该卷目标字数（null = 无目标）
 * @returns {{ hasTarget: boolean, wordCount: number, target: number | null, percent: number | null, barPercent: number, text: string }}
 */
export function computeVolumeTargetProgress(wordCount, targetWordCount) {
  const current = safeCount(wordCount);
  const target = normalizeVolumeTarget(targetWordCount);
  if (target === null) {
    return {
      hasTarget: false,
      wordCount: current,
      target: null,
      percent: null,
      barPercent: 0,
      text: `当前 ${current} 字`,
    };
  }
  const percent = target === 0 ? 0 : Math.round((current / target) * 100);
  const barPercent = percent > 100 ? 100 : percent < 0 ? 0 : percent;
  return {
    hasTarget: true,
    wordCount: current,
    target,
    percent,
    barPercent,
    text: `当前 ${current} / 目标 ${target} 字（${percent}%）`,
  };
}

/** 卷状态下拉的选项（`value: ''` = 未设置，提交给接口时转成 `null`）。 */
export const VOLUME_STATUS_OPTIONS = [
  { value: '', label: '未设置' },
  { value: 'planning', label: 'planning' },
  { value: 'writing', label: 'writing' },
  { value: 'finalized', label: 'finalized' },
];

/** 卷状态输入校验失败的统一文案。 */
export const VOLUME_STATUS_INPUT_ERROR = '卷状态只能是 planning / writing / finalized 或未设置';

/**
 * 归一化卷状态（展示 / 下拉选中值用）：只认 planning / writing / finalized（允许首尾空白）。
 * null / undefined / 空串 / 纯空白 / 其它字符串 / 非字符串一律视为「未设置」，返回 ''。
 * @param {unknown} value
 * @returns {'' | 'planning' | 'writing' | 'finalized'}
 */
export function normalizeVolumeStatusValue(value) {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (text === 'planning' || text === 'writing' || text === 'finalized') return text;
  return '';
}

/**
 * 解析卷管理页「状态」下拉的选中值，转成 PATCH /api/volumes/[id] 的 `status` 请求体字段：
 *   - '' / 纯空白 / null / undefined → `{ ok: true, value: null }`（未设置 = 清空状态）；
 *   - 'planning' / 'writing' / 'finalized'（允许首尾空白）→ `{ ok: true, value }`；
 *   - 其余（'draft' / 大写 / 数字 / 布尔 / 对象 / 数组）→ `{ ok: false, error }`（前端拦截，不发请求）。
 * @param {unknown} raw 下拉选中值
 * @returns {{ ok: true, value: 'planning' | 'writing' | 'finalized' | null } | { ok: false, error: string }}
 */
export function parseVolumeStatusInput(raw) {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw !== 'string') return { ok: false, error: VOLUME_STATUS_INPUT_ERROR };
  const text = raw.trim();
  if (text === '') return { ok: true, value: null };
  if (text === 'planning' || text === 'writing' || text === 'finalized') {
    return { ok: true, value: text };
  }
  return { ok: false, error: VOLUME_STATUS_INPUT_ERROR };
}

/**
 * 全书汇总行统计：把卷列表（buildVolumeList 的结果）汇成一个全书汇总对象。
 * - volumeCount：有章节的卷行数（chapterCount > 0 的行；空卷占位、空书的未分卷占位都不计入，故空书为 0 卷）；
 * - chapterCount / wordCount / finalCount：各卷对应字段之和（缺字段 / 非法 / 负数按 0 计）；
 * - finalRate：全书定稿占比（= formatFinalRate(finalCount, chapterCount)，空书为「0%」）。
 * 「全书定稿进度」文案可直接用 formatFinalProgress(汇总对象) 得到「定稿 X/Y 章」。
 * @param {readonly any[] | null | undefined} items 卷行数组（每行含 chapterCount / wordCount / finalCount）
 * @returns {{ volumeCount: number, chapterCount: number, wordCount: number, finalCount: number, finalRate: string }}
 */
export function buildBookVolumeSummary(items) {
  const list = Array.isArray(items) ? items : [];
  let volumeCount = 0;
  let chapterCount = 0;
  let wordCount = 0;
  let finalCount = 0;

  for (const item of list) {
    if (item === null || item === undefined) continue;
    const chapters = safeCount(item.chapterCount);
    if (chapters > 0) volumeCount += 1;
    chapterCount += chapters;
    wordCount += safeCount(item.wordCount);
    finalCount += safeCount(item.finalCount);
  }

  return {
    volumeCount,
    chapterCount,
    wordCount,
    finalCount,
    finalRate: formatFinalRate(finalCount, chapterCount),
  };
}
