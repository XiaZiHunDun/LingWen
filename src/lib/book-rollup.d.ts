export declare const ROLLUP_BOOK_MAX_CHARS: number;
export declare const ROLLUP_VOLUME_MAX_CHARS: number;
export declare const ROLLUP_LINE_SUMMARY_CHARS: number;

export declare function chapterRollupLineText(chapter: object, lineLimit?: number): string;
export declare function stitchChapterRollupLines(
  chaptersOrderedAsc: object[],
  maxChars: number,
  lineLimit?: number,
): string;
export declare function buildRollingRollupTexts(
  chapters: object[],
  currentChapter: object | null,
  options?: {
    bookMaxChars?: number;
    volumeMaxChars?: number;
    lineSummaryChars?: number;
    excludeChapterIds?: number[];
  },
): {
  bookBody: string;
  volumeBody: string;
  volumeLabel: string;
  chapterCount: number;
  volumeChapterCount: number;
};
export declare function buildRollupPromptBlock(parts: {
  cachedBookRollup?: unknown;
  bookBody?: string;
  volumeBody?: string;
  volumeLabel?: string;
}): { key: string; label: string; content: string; chars: number } | null;
export declare function parseRollupMeta(raw: unknown): {
  throughChapterId: number | null;
  updatedAt: string | null;
  volumes: Record<
    string,
    {
      summary: string;
      throughChapterId: number | null;
      updatedAt: string | null;
      volumeLabel: string;
    }
  >;
};

/** 卷级浓缩缓存条目（旧数据里字段可能缺失）。 */
export declare type VolumeRollupEntry = {
  summary?: string;
  throughChapterId?: number | null;
  updatedAt?: string | null;
  volumeLabel?: string;
};

export declare function resolveVolumeRollupThroughChapterId(
  chapters: object[],
  currentChapter: object | null,
): number | null;

export declare function isVolumeRollupCacheFresh(
  volumeEntry: VolumeRollupEntry | null | undefined,
  chapters: object[],
  currentChapter: object | null,
): boolean;

export declare function pickCachedVolumeRollup(
  meta: ReturnType<typeof parseRollupMeta>,
  chapters: object[],
  currentChapter: object | null,
): string;

export declare function mergeRollupMetaForBook(
  existingMetaRaw: unknown,
  throughChapterId: number,
  updatedAt: string,
): string;

export declare function mergeRollupMetaForVolume(
  existingMetaRaw: unknown,
  volumeKey: string,
  entry: {
    summary: string;
    throughChapterId: number;
    updatedAt: string;
    volumeLabel: string;
  },
): string;

export declare function evaluateRollupCacheStatus(
  book: object | null | undefined,
  chapters: object[],
  currentChapter: object | null,
): {
  hasBookCache: boolean;
  bookCacheFresh: boolean;
  bookCacheStale: boolean;
  hasVolumeCache: boolean;
  volumeCacheFresh: boolean;
  volumeCacheStale: boolean;
};
export declare function resolveRollupThroughChapterId(
  chapters: object[],
  currentChapterId: number | null,
): number | null;
export declare function isRollupCacheFresh(
  meta: { throughChapterId?: number | null },
  previousChapter: object | null,
): boolean;