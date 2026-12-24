/**
 * 全局搜索 FTS5 查询串拼装（纯函数，无 IO）。
 */

/**
 * 把用户输入转为 FTS5 MATCH 子句用的查询串。
 * - trim 后为空 → null（调用方应回空结果，不走 MATCH）；
 * - 按空白切词，每词包成前缀匹配 `"token"*`；
 * - 多词用 AND 连接（全部词都要命中）；
 * - 双引号按 FTS 规则转义。
 *
 * @param {unknown} raw
 * @returns {string | null}
 */
export function buildFtsMatchQuery(raw) {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (text === '') return null;
  const tokens = text.split(/\s+/).filter((part) => part.length > 0);
  if (tokens.length === 0) return null;
  const parts = tokens.map((token) => {
    const escaped = token.replace(/"/g, '""');
    return `"${escaped}"*`;
  });
  return parts.join(' AND ');
}

/** @param {unknown} value */
export function normalizeSearchLimit(value, defaultLimit = 20, maxLimit = 50) {
  if (value === null || value === undefined) return defaultLimit;
  const raw = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
  if (raw === '') return defaultLimit;
  const n = Number(raw);
  if (!Number.isFinite(n)) return defaultLimit;
  const int = Math.trunc(n);
  if (int < 1) return defaultLimit;
  return int > maxLimit ? maxLimit : int;
}