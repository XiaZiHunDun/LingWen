/**
 * 章节版本历史列表筛选的纯函数（不碰数据库 / React / 网络，便于单测）。
 *
 * 设计要点：
 *   1. 只按「备注 note 关键词」与「来源 source」两个维度做展示层过滤，不改动任何字段；
 *   2. query 先 trim：为空/未传 → 不过滤 note；否则对 note 做大小写不敏感的包含匹配
 *      （note 为 null / 缺失 / 空串时视为不命中）；
 *   3. source 先 trim：为空、未传或 'all'（大小写不敏感）→ 不过滤来源；
 *      其它情况按精确来源匹配（与后端 CHAPTER_REVISION_SOURCES 的取值一一对应）；
 *   4. 两个条件叠加，保持输入顺序，返回原对象引用；
 *   5. 空入参安全：revisions 非数组、options 缺省/非对象、元素非对象都不抛错。
 */

/** 来源筛选的「全部」取值：传 '' / 未传 / 'all' 都表示不过滤来源。 */
export const ALL_REVISION_SOURCES = 'all';

/** 把任意值安全转成字符串（非字符串一律视为空串）。 */
function text(value) {
  return typeof value === 'string' ? value : '';
}

/**
 * 按备注关键词与来源筛选章节版本历史列表。
 *
 * @param {unknown} revisions 版本历史列表（通常是 GET /api/chapters/[id]/revisions 的 revisions）
 * @param {{ query?: string | null, source?: string | null }} [options] 筛选条件
 * @returns {any[]} 命中条目（原对象引用，保持输入顺序）；非数组输入返回空数组
 */
export function filterRevisions(revisions, options) {
  if (!Array.isArray(revisions)) return [];
  const opts = options !== null && typeof options === 'object' ? options : {};
  const query = typeof opts.query === 'string' ? opts.query.trim() : '';
  const rawSource = typeof opts.source === 'string' ? opts.source.trim() : '';
  const source = rawSource.toLowerCase() === ALL_REVISION_SOURCES ? '' : rawSource;
  const needle = query.toLowerCase();

  const result = [];
  for (const revision of revisions) {
    if (revision === null || typeof revision !== 'object' || Array.isArray(revision)) continue;
    if (source !== '' && text(revision.source).trim() !== source) continue;
    if (needle !== '' && !text(revision.note).toLowerCase().includes(needle)) continue;
    result.push(revision);
  }
  return result;
}
