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
