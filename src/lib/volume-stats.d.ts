/** 章节目录卷级统计的类型声明（实现见 volume-stats.js）。 */

export interface VolumeStatsChapter {
  volume?: string | null;
  wordCount?: number | null;
}

export interface VolumeGroup<T extends VolumeStatsChapter = VolumeStatsChapter> {
  /** 归一化后的卷名（已 trim）；未分卷分组为 ''。 */
  volume: string;
  /** 展示名：有卷时为卷名，未分卷时为「未分卷」。 */
  label: string;
  chapters: T[];
  chapterCount: number;
  wordCount: number;
}

export declare const UNGROUPED_VOLUME_LABEL: string;

export declare function normalizeVolumeName(volume: unknown): string;

export declare function groupChaptersByVolume<T extends VolumeStatsChapter>(
  chapters: readonly T[] | null | undefined,
): VolumeGroup<T>[];

export declare function formatVolumeStat(
  group: { chapterCount?: number | null; wordCount?: number | null } | null | undefined,
): string;
