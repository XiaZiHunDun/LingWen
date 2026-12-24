/** 设定集筛选纯函数的类型声明（实现见 bible-filter.js）。 */

export interface BibleFilterItem {
  title?: string | null;
  content?: string | null;
  category?: string | null;
}

export interface BibleFilterOptions {
  query?: string | null;
  category?: string | null;
}

/** 设定集条目（GET /api/books/[id]/bible 返回结构的子集）。 */
export interface BibleEntry {
  /** 分类，如「人物」「地点」；null / 缺省视为无分类。 */
  category?: string | null;
  /** 标题。 */
  title?: string | null;
  /** 内容（正文描述）。 */
  content?: string | null;
  /** 标签：字符串数组（库里也可能是 JSON 数组串）；与 aliases 一同参与关键词匹配。 */
  tags?: string[] | string | null;
  /** 别名：设定集里以标签形态存在，同样参与关键词匹配。 */
  aliases?: string[] | string | null;
}

/**
 * 按关键词与分类筛选设定集条目：关键词大小写不敏感匹配 title / content / tags
 * （tags 与 aliases 同当标签算），category trim 后完全相等；两条件 AND 叠加，
 * 保持输入顺序、返回命中条目的原对象引用；非数组入参返回 []，元素非对象时跳过。
 */
export declare function filterBibleEntries<T extends BibleEntry>(
  entries: readonly T[] | null | undefined,
  options?: BibleFilterOptions,
): T[];

export declare function filterBibleItems<T extends BibleFilterItem>(
  items: readonly T[] | null | undefined,
  options?: BibleFilterOptions,
): T[];

export declare function collectBibleCategories(
  items: readonly BibleFilterItem[] | null | undefined,
): string[];
