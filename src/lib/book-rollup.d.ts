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
};
export declare function resolveRollupThroughChapterId(
  chapters: object[],
  currentChapterId: number | null,
): number | null;
export declare function isRollupCacheFresh(
  meta: { throughChapterId?: number | null },
  previousChapter: object | null,
): boolean;