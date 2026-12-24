export declare const MAX_FTS_RECALL_ITEMS: number;
export declare const FTS_RECALL_SNIPPET_CHARS: number;
export declare const FTS_BIBLE_SCORE_BOOST: number;

export declare function buildContextFtsQuery(relevanceText: unknown): string | null;
export declare function buildRecallSnippet(text: string, needle: string): string;

export type FtsRecallHit = {
  readonly entityType: 'chapter' | 'outline' | 'bible';
  readonly entityId: number;
  readonly title: string;
  readonly body: string;
  readonly rank?: number;
};

export declare function normalizeFtsRecallHits(value: unknown): FtsRecallHit[];
export declare function mergeFtsChapterPins(
  pinChapterIds: number[],
  hits: FtsRecallHit[],
  allowedChapterIds: Set<number>,
  currentChapterId: number | null,
  excludeChapterSet: Set<number>,
): number[];
export declare function boostBibleRankFromFts(
  ranked: Array<{ item: object; score: number; index: number }>,
  hits: FtsRecallHit[],
): Array<{ item: object; score: number; index: number }>;
export declare function buildFtsRecallBlock(
  hits: FtsRecallHit[],
  snippetNeedle: string,
  limits?: { ftsRecallSnippetChars?: number },
): {
  block: { key: string; label: string; content: string; chars: number } | null;
  lines: number;
};