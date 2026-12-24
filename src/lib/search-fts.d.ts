/** FTS5 搜索查询拼装（实现见 src/lib/search-fts.js）。 */

export declare function buildFtsMatchQuery(raw: unknown): string | null;

export declare function normalizeSearchLimit(
  value: unknown,
  defaultLimit?: number,
  maxLimit?: number,
): number;