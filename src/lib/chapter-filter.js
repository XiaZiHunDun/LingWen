/**
 * 工作台章节目录按「标题 / 卷名关键词」与「只看未定稿」筛选的纯函数
 * （不碰数据库 / React / 网络，便于单测）。
 *
 * 设计要点：
 * 1. 只做展示层过滤，不改动任何字段、不落库；
 * 2. query 先 trim：为空/未传/类型异常 → 不做关键词过滤；否则对章节标题 title
 *    与卷名 volume 做大小写不敏感的包含匹配，命中任一字段即保留；
 * 3. onlyDraft 为 true 时仅保留非 final（status !== 'final'）的章节；
 * 4. 两个条件同时生效（AND），保持输入原顺序、返回原对象引用；
 * 5. 空/非法入参安全：chapters 非数组返回 []，options 缺省/类型异常按「不过滤」处理，
 *    列表中的非对象元素跳过。
 */

/** 把任意值安全转成字符串（非字符串一律视为空串）。 */
function text(value) {
  return typeof value === 'string' ? value : '';
}

/**
 * 按关键词与「只看未定稿」筛选章节。
 *
 * @param {unknown} chapters 章节数组
 * @param {{ query?: string | null, onlyDraft?: boolean }} [options]
 * @returns {any[]} 命中章节（原对象引用），非数组输入返回空数组
 */
export function filterChapters(chapters, options) {
  if (!Array.isArray(chapters)) return [];
  const opts = options !== null && typeof options === 'object' ? options : {};
  const query = typeof opts.query === 'string' ? opts.query.trim() : '';
  const needle = query.toLowerCase();
  const onlyDraft = opts.onlyDraft === true;

  const result = [];
  for (const chapter of chapters) {
    if (chapter === null || typeof chapter !== 'object' || Array.isArray(chapter)) continue;
    if (onlyDraft && chapter.status === 'final') continue;
    if (needle !== '') {
      const haystack = `${text(chapter.title)}\n${text(chapter.volume)}`;
      if (!haystack.toLowerCase().includes(needle)) continue;
    }
    result.push(chapter);
  }
  return result;
}
