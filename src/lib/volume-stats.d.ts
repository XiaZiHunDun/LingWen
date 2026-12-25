/** 章节目录卷级统计的类型声明（实现见 volume-stats.js）。 */

export interface VolumeStatsChapter {
  volume?: string | null;
  wordCount?: number | null;
  /** 章节状态；只有 'final' 才计入 finalCount。 */
  status?: string | null;
}

export interface VolumeGroup<T extends VolumeStatsChapter = VolumeStatsChapter> {
  /** 归一化后的卷名（已 trim）；未分卷分组为 ''。 */
  volume: string;
  /** 展示名：有卷时为卷名，未分卷时为「未分卷」。 */
  label: string;
  chapters: T[];
  chapterCount: number;
  wordCount: number;
  /** 该卷 status === 'final' 的定稿章数。 */
  finalCount: number;
}

export declare const UNGROUPED_VOLUME_LABEL: string;

export declare function normalizeVolumeName(volume: unknown): string;

export declare function groupChaptersByVolume<T extends VolumeStatsChapter>(
  chapters: readonly T[] | null | undefined,
): VolumeGroup<T>[];

export declare function formatVolumeStat(
  group: { chapterCount?: number | null; wordCount?: number | null } | null | undefined,
): string;

export interface VolumeListItem<T extends VolumeStatsChapter = VolumeStatsChapter>
  extends VolumeGroup<T> {
  /** 该卷当前没有任何章节（空卷：0 章 · 0 字）。 */
  empty: boolean;
}

export interface BuildVolumeListOptions {
  /** 已声明但可能还没有章节的卷名；没有章节的补成空卷（0 章 · 0 字）。 */
  declaredVolumes?: readonly unknown[] | null;
  /** 是否保留「未分卷」分组（默认 true；没有未分卷章节时它是一条 0 章 · 0 字的空卷占位）。 */
  includeUngrouped?: boolean;
}

export declare function buildVolumeList<T extends VolumeStatsChapter>(
  chapters: readonly T[] | null | undefined,
  options?: BuildVolumeListOptions | null,
): VolumeListItem<T>[];

export declare function formatVolumeLine(
  item:
    | {
        volume?: string | null;
        label?: string | null;
        chapterCount?: number | null;
        wordCount?: number | null;
      }
    | null
    | undefined,
): string;

/** 「定稿 X/Y 章」进度文案：X = finalCount，Y = chapterCount；缺字段按 0 处理。 */
export declare function formatFinalProgress(
  item: { chapterCount?: number | null; finalCount?: number | null } | null | undefined,
): string;

/**
 * 定稿占比百分比文案：`Math.round(finalCount / chapterCount * 100)%`。
 * 总章数为 0（含 0/0）或非法 / 缺失 / 负数入参一律返回「0%」；四舍五入取整（2/3 → 「67%」，3/4 → 「75%」）。
 */
export declare function formatFinalRate(
  finalCount: number | null | undefined,
  chapterCount: number | null | undefined,
): string;

/** 目标字数输入框校验失败的统一文案（留空 = 无目标）。 */
export declare const VOLUME_TARGET_INPUT_ERROR: string;

/** 归一化目标字数：只接受非负安全整数（>= 0），其余（含 null / 负数 / 小数 / 字符串）一律 null。 */
export declare function normalizeVolumeTarget(value: unknown): number | null;

/** 解析「目标字数」输入框草稿：空 = null（无目标），纯非负整数串 = 数字，其余非法。 */
export declare function parseVolumeTargetInput(
  raw: unknown,
): { ok: true; value: number | null } | { ok: false; error: string };

/** 卷目标字数进度（卷管理页用）。 */
export interface VolumeTargetProgress {
  /** 是否有目标（target 为 null / 非法时为 false：不显示目标与进度条）。 */
  hasTarget: boolean;
  /** 归一化后的当前字数（缺失 / 非法 / 负数按 0 计）。 */
  wordCount: number;
  target: number | null;
  /** 实际百分比（超 100% 时保留实际值，如 120）；无目标时为 null；目标为 0 时为 0（避免除零）。 */
  percent: number | null;
  /** 进度条占比：0–100，封顶 100。 */
  barPercent: number;
  /** 展示文案：无目标「当前 N 字」；有目标「当前 N / 目标 M 字（P%）」。 */
  text: string;
}

/**
 * 卷目标字数进度：percent = Math.round(wordCount / target * 100)，
 * barPercent 封顶 100（文字可显示实际百分比），目标为 0 时避免除零按 0% 处理。
 */
export declare function computeVolumeTargetProgress(
  wordCount: number | null | undefined,
  targetWordCount: number | null | undefined,
): VolumeTargetProgress;

/** 卷状态可选值（未设置用 '' 表示）。 */
export type VolumeStatusValue = '' | 'planning' | 'writing' | 'finalized';

/** 卷状态可选值（未设置用 '' 表示）。 */
export type ParsedVolumeStatus = 'planning' | 'writing' | 'finalized' | null;

/** 卷状态下拉的选项：未设置（''）/ planning / writing / finalized。 */
export declare const VOLUME_STATUS_OPTIONS: readonly {
  value: VolumeStatusValue;
  label: string;
}[];

/** 卷状态输入校验失败的统一文案。 */
export declare const VOLUME_STATUS_INPUT_ERROR: string;

/** 归一化卷状态：只认 planning / writing / finalized，其余（含 null / 空串 / 非法值）一律返回 ''。 */
export declare function normalizeVolumeStatusValue(value: unknown): VolumeStatusValue;

/**
 * 解析「状态」下拉选中值，得到 PATCH /api/volumes/[id] 的 `status` 字段：
 * '' / 空白 / null → null（未设置）；planning / writing / finalized → 原值；其余非法。
 */
export declare function parseVolumeStatusInput(
  raw: unknown,
): { ok: true; value: ParsedVolumeStatus } | { ok: false; error: string };

/** 全书汇总行统计（卷列表汇成一行）。 */
export interface BookVolumeSummary {
  /** 有章节的卷行数（chapterCount > 0 的行；空卷占位与空书的未分卷占位不计入，空书为 0）。 */
  volumeCount: number;
  chapterCount: number;
  wordCount: number;
  finalCount: number;
  /** 全书定稿占比文案（= formatFinalRate(finalCount, chapterCount)，空书为「0%」）。 */
  finalRate: string;
}

/**
 * 全书汇总：把卷列表（buildVolumeList 的结果）汇总为
 * `{ volumeCount, chapterCount, wordCount, finalCount, finalRate }`。
 * 「全书定稿进度」文案可直接用 `formatFinalProgress(summary)` 得到「定稿 X/Y 章」。
 */
export declare function buildBookVolumeSummary(
  items:
    | readonly {
        chapterCount?: number | null;
        wordCount?: number | null;
        finalCount?: number | null;
      }[]
    | null
    | undefined,
): BookVolumeSummary;
