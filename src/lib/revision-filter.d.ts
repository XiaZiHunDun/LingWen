/** 章节版本历史筛选纯函数的类型声明（实现见 revision-filter.js）。 */

/** 能参与筛选的版本历史条目字段（列表接口返回的元信息子集）。 */
export interface RevisionFilterItem {
  /** 版本备注；无备注为 null / 缺省。 */
  note?: string | null;
  /** 版本来源：manual / generate / restore / pre-restore。 */
  source?: string | null;
}

export interface RevisionFilterOptions {
  /** 备注关键词：trim 后为空不过滤；否则大小写不敏感包含匹配（只匹配 note）。 */
  query?: string | null;
  /** 来源：空 / 未传 / 'all'（大小写不敏感）不过滤；其它值按精确来源匹配。 */
  source?: string | null;
}

/** 「全部来源」取值：`source: 'all'` 与空串同义，表示不过滤来源。 */
export declare const ALL_REVISION_SOURCES: 'all';

/**
 * 按备注关键词与来源筛选版本历史列表：两条件叠加、保持输入顺序、
 * 返回命中条目的原对象引用；非数组入参返回 []，元素非对象时跳过。
 */
export declare function filterRevisions<T extends RevisionFilterItem>(
  revisions: readonly T[] | null | undefined,
  options?: RevisionFilterOptions | null,
): T[];
