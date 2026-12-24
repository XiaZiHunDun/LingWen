/** 书架书籍筛选纯函数的类型声明（实现见 book-filter.js）。 */

/** 能参与筛选的书籍字段（GET /api/books 返回结构的子集）。 */
export interface BookFilterItem {
  /** 书名。 */
  title?: string | null;
  /** 作者署名。 */
  author?: string | null;
  /** 简介。 */
  summary?: string | null;
  /** 简介的另一种字段名（兼容 description）。 */
  description?: string | null;
}

/**
 * 按关键词筛选书架书籍列表：大小写不敏感匹配 title / author / summary / description，
 * 保持输入顺序、返回命中条目的原对象引用；空查询返回原列表浅拷贝；
 * 非数组入参返回 []，元素非对象时跳过。
 */
export declare function filterBooks<T extends BookFilterItem>(
  books: readonly T[] | null | undefined,
  query?: string | null,
): T[];
