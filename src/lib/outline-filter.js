/**
 * 大纲条目搜索与层级筛选的纯函数（不碰数据库 / 无 IO / 无 React 依赖，便于单测）。
 *
 * 约定（filterOutlineEntries，工作台大纲面板使用）：
 * - 「层级」的口径：本仓库大纲是扁平列表（outlines 表只有 seq / title / summary，
 *   没有 parent / depth 之类的嵌套层级字段），工作台每条渲染为「<seq>. 标题」，
 *   所以层级 = 该条目在全书大纲里的序号 seq（1 起的正整数）。
 * - query 先 trim；为空 / 未传 / 类型异常则不做关键词过滤；否则在标题 title 与
 *   摘要 summary 两个可见字段做大小写不敏感的包含匹配（命中任一字段即保留）。
 *   大纲条目可编辑字段只有标题与摘要，没有「备注」之类的其它可见字段。
 * - level 支持三种形态（同一参数表达「全部 / 指定层级 / 最小层级阈值」）：
 *     1) 未传 / null / '' / 纯空白 / 'all'（大小写不敏感）→ 全部层级，不过滤；
 *     2) 正整数或纯数字串（3 / '3'）→ 指定层级：只保留 seq 严格等于该值的条目；
 *     3) 最小层级阈值 '>=N'（'>=3' / '>= 3'）→ 只保留 seq >= N 的条目，
 *        用于「只看第 N 条及之后」的长大纲分段查看。
 *   N 必须是正整数，非法（0、负数、小数、'abc'、'>' 等）一律按「不过滤」处理，
 *   与 filterBibleEntries 对非法入参的宽容口径保持一致。
 *   seq 缺失 / 非正整数（is not a positive integer）的条目：无层级条件时保留，
 *   有层级条件时不命中（无法参与大小比较）。
 * - 关键词与层级 AND 叠加；保持输入顺序、返回命中条目的原对象引用。
 * - 空 / 非法入参安全：entries 非数组返回 []；options 缺省 / 类型异常按不过滤处理；
 *   列表里的 null / 数组 / 非对象元素跳过。
 */

/**
 * 取可见文本字段：只认字符串，其余（null / undefined / 数字等）一律按空串。
 * @param {unknown} value
 * @returns {string}
 */
function toText(value) {
  return typeof value === 'string' ? value : '';
}

/**
 * 解析正整数：正的安全整数 number 或纯数字串；其余返回 null。
 * @param {unknown} value
 * @returns {number | null}
 */
function parsePositiveInt(value) {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string') {
    const raw = value.trim();
    if (!/^\d+$/.test(raw)) return null;
    const parsed = Number(raw);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

/**
 * 把 level 入参归一成层级条件。
 * @param {unknown} level
 * @returns {{ mode: 'all' } | { mode: 'exact', value: number } | { mode: 'min', value: number }}
 */
function parseLevel(level) {
  if (typeof level === 'number') {
    const exact = parsePositiveInt(level);
    return exact === null ? { mode: 'all' } : { mode: 'exact', value: exact };
  }
  if (typeof level !== 'string') return { mode: 'all' };
  const raw = level.trim();
  if (raw === '' || raw.toLowerCase() === 'all') return { mode: 'all' };
  if (raw.startsWith('>=')) {
    const min = parsePositiveInt(raw.slice(2));
    return min === null ? { mode: 'all' } : { mode: 'min', value: min };
  }
  const exact = parsePositiveInt(raw);
  return exact === null ? { mode: 'all' } : { mode: 'exact', value: exact };
}

/**
 * 按关键词与层级（seq）筛选大纲条目。
 * @template {{ seq?: number | null, title?: string | null, summary?: string | null }} T
 * @param {readonly T[] | null | undefined} entries
 * @param {{ query?: string | null, level?: number | string | null } | null} [options]
 * @returns {T[]}
 */
export function filterOutlineEntries(entries, options) {
  const list = Array.isArray(entries) ? entries : [];
  const opts = options !== null && typeof options === 'object' ? options : {};
  const query = typeof opts.query === 'string' ? opts.query.trim().toLowerCase() : '';
  const level = parseLevel(opts.level);
  return list.filter((entry) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return false;
    if (query !== '') {
      const title = toText(entry.title).toLowerCase();
      const summary = toText(entry.summary).toLowerCase();
      if (!title.includes(query) && !summary.includes(query)) return false;
    }
    if (level.mode !== 'all') {
      const seq = parsePositiveInt(entry.seq);
      if (seq === null) return false;
      if (level.mode === 'exact' && seq !== level.value) return false;
      if (level.mode === 'min' && seq < level.value) return false;
    }
    return true;
  });
}
