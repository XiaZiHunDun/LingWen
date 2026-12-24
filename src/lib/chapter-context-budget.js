/**
 * 写作上下文 prompt 字数预算汇总（纯函数）。
 *
 * 口径：按「汉字 / 字符」计数（与 selectChapterContext 的 block.chars 一致）；
 * 不做真实 tokenizer；estimatedTokens 仅作粗算（全中文场景约 1 字 ≈ 1 token）。
 */

/** 默认注入上限（字符），可用环境变量 LINGWEN_CONTEXT_CHAR_LIMIT 覆盖（路由层传入）。 */
export const DEFAULT_CONTEXT_CHAR_LIMIT = 28_000;

/**
 * @param {unknown} value
 * @param {number} fallback
 */
export function resolveContextCharLimit(value, fallback = DEFAULT_CONTEXT_CHAR_LIMIT) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const int = Math.floor(value);
    if (int > 0) return int;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
    }
  }
  return fallback;
}

/**
 * 粗算 token（展示用，非计费）。
 *
 * @param {number} chars
 */
export function estimatePromptTokens(chars) {
  if (!Number.isFinite(chars) || chars <= 0) return 0;
  return Math.ceil(chars);
}

/**
 * 汇总上下文预算。
 *
 * @param {{
 *   blocks?: Array<{ key?: string; label?: string; chars?: number }>;
 *   limitChars?: number;
 * }} input
 */
export function buildContextBudgetSummary(input) {
  const source = input !== null && typeof input === 'object' ? input : {};
  const limitChars = resolveContextCharLimit(source.limitChars);
  const blocks = Array.isArray(source.blocks) ? source.blocks : [];

  const breakdown = [];
  let totalChars = 0;
  for (const block of blocks) {
    if (block === null || typeof block !== 'object') continue;
    const chars =
      typeof block.chars === 'number' && Number.isFinite(block.chars) && block.chars > 0
        ? Math.floor(block.chars)
        : 0;
    if (chars === 0) continue;
    totalChars += chars;
    breakdown.push({
      key: typeof block.key === 'string' ? block.key : '',
      label: typeof block.label === 'string' ? block.label : '（未命名块）',
      chars,
    });
  }

  const remainingChars = Math.max(0, limitChars - totalChars);
  const overLimit = totalChars > limitChars;
  const usedPercent =
    limitChars > 0 ? Math.min(100, Math.round((totalChars / limitChars) * 100)) : 0;

  return {
    limitChars,
    totalChars,
    remainingChars,
    overLimit,
    usedPercent,
    estimatedTokens: estimatePromptTokens(totalChars),
    estimatedTokenLimit: estimatePromptTokens(limitChars),
    breakdown,
  };
}