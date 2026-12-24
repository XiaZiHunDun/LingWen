export type ContextTrimPlan = {
  readonly maxEarlierChapters: number;
  readonly maxBibleItems: number;
  readonly prevTailChars: number;
  readonly summaryChars: number;
  readonly fallbackOpeningChars: number;
  readonly existingTailChars: number;
  readonly ftsMaxHits: number;
  readonly ftsSnippetChars: number;
  readonly omitBook: boolean;
  readonly omitFts: boolean;
  readonly rollupBookMaxChars: number;
  readonly rollupVolumeMaxChars: number;
  readonly omitRollup: boolean;
};

export declare function createDefaultContextTrimPlan(baseLimits: object): ContextTrimPlan;
export declare function mergeContextTrimPlan(
  baseLimits: object,
  trimPlan: ContextTrimPlan,
): object;
export declare function advanceContextTrimPlan(
  plan: ContextTrimPlan,
  ctx?: {
    minBibleItems?: number;
    totalChars?: number;
    limitChars?: number;
  },
): { plan: ContextTrimPlan; step: string } | null;
export declare function describeContextTrimStep(step: string): string;