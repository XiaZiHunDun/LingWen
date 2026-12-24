/** 大纲筛选纯函数的类型声明（实现见 outline-filter.js）。 */

/** 大纲条目（工作台 OutlineRow / GET /api/books/[id]/outline 返回结构的子集）。 */
export interface OutlineFilterEntry {
  /** 条目在全书大纲里的序号（1 起正整数）：本仓库大纲是扁平列表，「层级」即 seq。 */
  seq?: number | null;
  /** 标题（可见字段，参与关键词匹配）。 */
  title?: string | null;
  /** 摘要（可见字段，参与关键词匹配）。 */
  summary?: string | null;
}

export interface OutlineFilterOptions {
  /** 关键词：大小写不敏感匹配 title / summary；trim 后为空或未传则不过滤。 */
  query?: string | null;
  /**
   * 层级筛选（层级 = 条目序号 seq）：
   * - 未传 / null / '' / 纯空白 / 'all'（大小写不敏感）→ 全部层级；
   * - 正整数或纯数字串（3 / '3'）→ 指定层级，只保留 seq 严格等于该值；
   * - '>=N'（'>=3' / '>= 3'）→ 最小层级阈值，只保留 seq >= N。
   * 非法值按「不过滤」处理。
   */
  level?: number | string | null;
}

/**
 * 按关键词与层级筛选大纲条目：关键词在 title / summary 做大小写不敏感包含匹配，
 * level 支持「全部 / 指定层级（seq 相等）/ 最小层级阈值（seq >= N）」，两条件 AND 叠加；
 * 保持输入顺序、返回命中条目的原对象引用；entries 非数组返回 []，元素非对象时跳过。
 */
export declare function filterOutlineEntries<T extends OutlineFilterEntry>(
  entries: readonly T[] | null | undefined,
  options?: OutlineFilterOptions | null,
): T[];
