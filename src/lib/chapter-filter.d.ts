/** 章节目录筛选纯函数的类型声明（实现见 chapter-filter.js）。 */

export interface ChapterFilterItem {
  /** 章节标题。 */
  title?: string | null;
  /** 所属卷名；null / 缺省表示未分卷。 */
  volume?: string | null;
  /** 章节状态：'final' 为定稿，其余（'draft' / 缺省）视为未定稿。 */
  status?: string | null;
}

export interface ChapterFilterOptions {
  /** 关键词：匹配章节标题或卷名（大小写不敏感，trim 后为空则不过滤）。 */
  query?: string | null;
  /** 为 true 时仅保留非 final 章节。 */
  onlyDraft?: boolean;
}

export declare function filterChapters<T extends ChapterFilterItem>(
  chapters: readonly T[] | null | undefined,
  options?: ChapterFilterOptions,
): T[];
