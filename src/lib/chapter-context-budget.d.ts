export declare const DEFAULT_CONTEXT_CHAR_LIMIT: number;

export declare function resolveContextCharLimit(
  value: unknown,
  fallback?: number,
): number;

export declare function estimatePromptTokens(chars: number): number;

export interface ContextBudgetBreakdownRow {
  readonly key: string;
  readonly label: string;
  readonly chars: number;
}

export interface ContextBudgetSummary {
  readonly limitChars: number;
  readonly totalChars: number;
  readonly remainingChars: number;
  readonly overLimit: boolean;
  readonly usedPercent: number;
  readonly estimatedTokens: number;
  readonly estimatedTokenLimit: number;
  readonly breakdown: readonly ContextBudgetBreakdownRow[];
  readonly trimmed?: boolean;
  readonly trimSteps?: readonly string[];
  readonly trimStepLabels?: readonly string[];
  readonly exhausted?: boolean;
}

export declare function buildContextBudgetSummary(input: {
  blocks?: ReadonlyArray<{ key?: string; label?: string; chars?: number }>;
  limitChars?: number;
}): ContextBudgetSummary;