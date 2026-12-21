/**
 * 章节历史版本并排对比：行级 LCS diff（不引第三方库）的纯函数实现。
 *
 * 设计要点：
 *   1. 无 IO、无 React、无数据库依赖，便于单测；页面只负责取数据与渲染；
 *   2. 左/右两侧可以是任意两段正文：历史版本 vs 当前正文，或历史版本 A vs 历史版本 B；
 *   3. 对齐行的 left/right 为 null 表示该侧渲染占位行，保证左右行严格对齐；
 *   4. 正文长度超过 limit 行时只比较前 limit 行，并回传 truncated 供 UI 提示，
 *      避免 10 万字单章把 DP 表撑到内存风险区。
 */

/** 对比时单侧最多比较的行数（超出只对比前 N 行并提示）。 */
export const DIFF_LINE_LIMIT = 2000;

/**
 * 对齐后的单行。
 *
 * @typedef {Object} DiffAlignRow
 * @property {string | null} left 左栏文本；null = 占位行（左侧无对应行）
 * @property {string | null} right 右栏文本；null = 占位行（右侧无对应行）
 * @property {'same' | 'del' | 'add'} kind 行类型：未变 / 仅在左侧（删除/被改前）/ 仅在右侧（新增/改后）
 */

/**
 * 对齐后的 diff 结果。
 *
 * @typedef {Object} DiffResult
 * @property {DiffAlignRow[]} rows 对齐后的行序列（左右同长）
 * @property {number} added 右侧独有的行数
 * @property {number} removed 左侧独有的行数
 * @property {boolean} truncated 是否因超出 limit 行而只比较了前 limit 行
 */

/**
 * 正文 → 行数组：统一换行符，丢掉末尾多余的空行。
 *
 * @param {string} text 正文（可为空串）
 * @returns {string[]} 行数组；空正文返回空数组
 */
export function splitDiffLines(text) {
  const normalized = text.replace(/\r\n?/g, '\n');
  if (normalized === '') return [];
  const lines = normalized.split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/**
 * 行级 LCS diff：dp[i][j] = left[i:] 与 right[j:] 的最长公共子序列长度，
 * 再从左上回溯产出对齐行序列：删除行只出左边、新增行只出右边，另一侧为 null 占位。
 *
 * @param {string} leftText 左栏正文（对比基准，通常是较早的版本）
 * @param {string} rightText 右栏正文（对比对象，当前正文或另一版历史版本）
 * @param {number} [limit] 单侧最多比较的行数，默认 {@link DIFF_LINE_LIMIT}
 * @returns {DiffResult} 对齐行序列 + 增删行数 + 是否被截断
 */
export function diffLines(leftText, rightText, limit = DIFF_LINE_LIMIT) {
  const leftAll = splitDiffLines(leftText);
  const rightAll = splitDiffLines(rightText);
  const truncated = leftAll.length > limit || rightAll.length > limit;
  const left = truncated ? leftAll.slice(0, limit) : leftAll;
  const right = truncated ? rightAll.slice(0, limit) : rightAll;
  const n = left.length;
  const m = right.length;
  const width = m + 1;
  const dp = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i * width + j] =
        left[i] === right[j]
          ? dp[(i + 1) * width + j + 1] + 1
          : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1]);
    }
  }
  /** @type {DiffAlignRow[]} */
  const rows = [];
  let added = 0;
  let removed = 0;
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (left[i] === right[j]) {
      rows.push({ left: left[i], right: right[j], kind: 'same' });
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
      rows.push({ left: left[i], right: null, kind: 'del' });
      removed += 1;
      i += 1;
    } else {
      rows.push({ left: null, right: right[j], kind: 'add' });
      added += 1;
      j += 1;
    }
  }
  while (i < n) {
    rows.push({ left: left[i], right: null, kind: 'del' });
    removed += 1;
    i += 1;
  }
  while (j < m) {
    rows.push({ left: null, right: right[j], kind: 'add' });
    added += 1;
    j += 1;
  }
  return { rows, added, removed, truncated };
}
