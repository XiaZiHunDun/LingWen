/**
 * 设定集搜索与分类筛选的纯函数（不碰数据库，便于单测）。
 *
 * 约定（filterBibleEntries，工作台设定集面板使用）：
 *   - query 先 trim；为空/未传/类型异常则不做关键词过滤；否则在标题 title、
 *     内容 content、标签 tags 三个字段做大小写不敏感的包含匹配，命中任一即保留；
 *     标签来源有两处：tags 与 aliases（设定集的别名在库里就是标签形态，一起算）；
 *   - category 先 trim；为空/未传/类型异常 → 不过滤；否则只保留 trim 后完全相等的条目；
 *   - 两个条件叠加（AND），保持输入顺序，返回原对象引用，不改动任何字段；
 *   - 空/非法入参安全：entries 非数组返回 []，options 缺省/类型异常按不过滤处理，
 *     列表中的非对象元素跳过；标签字段兼容 string[] 与字符串（JSON 数组串 / 分隔串）。
 *
 * 约定（filterBibleItems，早期版本保留不动）：query 另把 category 与别名也算进搜索范围。
 */

/** 把任意值安全转成字符串（非字符串一律视为空串）。 */
function text(value) {
  return typeof value === 'string' ? value : '';
}

/** 把一个标签字段（string[] / JSON 数组串 / 分隔串）拉平成可搜索文本。 */
function tagsText(value) {
  if (Array.isArray(value)) {
    return value.filter((tag) => typeof tag === 'string').join('\n');
  }
  return text(value);
}

/**
 * 按关键词与分类筛选设定条目。
 *
 * @param {unknown} items 设定条目数组
 * @param {{ query?: string | null, category?: string | null }} [options]
 * @returns {any[]} 命中条目（原对象引用），非数组输入返回空数组
 */
export function filterBibleItems(items, options) {
  if (!Array.isArray(items)) return [];
  const opts = options !== null && typeof options === 'object' ? options : {};
  const query = typeof opts.query === 'string' ? opts.query.trim() : '';
  const category = typeof opts.category === 'string' ? opts.category.trim() : '';
  const needle = query.toLowerCase();

  const result = [];
  for (const item of items) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
    if (category !== '' && text(item.category).trim() !== category) continue;
    if (needle !== '') {
      // 别名同样参与搜索（数组或 JSON / 分隔串都能命中）。
      const aliasText = Array.isArray(item.aliases)
        ? item.aliases.filter((value) => typeof value === 'string').join('\n')
        : text(item.aliases);
      const haystack = `${text(item.title)}\n${text(item.content)}\n${text(item.category)}\n${aliasText}`;
      if (!haystack.toLowerCase().includes(needle)) continue;
    }
    result.push(item);
  }
  return result;
}

/**
 * 按关键词与分类筛选设定集条目（标题 / 内容 / 标签 + 分类）。
 *
 * @param {unknown} entries 设定集条目数组
 * @param {{ query?: string | null, category?: string | null }} [options] 筛选条件
 * @returns {any[]} 命中条目（原对象引用，保持输入顺序）；非数组输入返回空数组
 */
export function filterBibleEntries(entries, options) {
  if (!Array.isArray(entries)) return [];
  const opts = options !== null && typeof options === 'object' ? options : {};
  const query = typeof opts.query === 'string' ? opts.query.trim() : '';
  const category = typeof opts.category === 'string' ? opts.category.trim() : '';
  const needle = query.toLowerCase();

  const result = [];
  for (const entry of entries) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
    if (category !== '' && text(entry.category).trim() !== category) continue;
    if (needle !== '') {
      // 标签 = tags + aliases（别名在设定集里就是标签形态），数组 / 字符串两种形态都兼容。
      const tags = `${tagsText(entry.tags)}\n${tagsText(entry.aliases)}`;
      const haystack = `${text(entry.title)}\n${text(entry.content)}\n${tags}`;
      if (!haystack.toLowerCase().includes(needle)) continue;
    }
    result.push(entry);
  }
  return result;
}

/**
 * 收集所有非空分类，去重并按中文排序。
 *
 * @param {unknown} items 设定条目数组
 * @returns {string[]}
 */
export function collectBibleCategories(items) {
  if (!Array.isArray(items)) return [];
  const seen = new Set();
  for (const item of items) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
    const category = text(item.category).trim();
    if (category !== '') seen.add(category);
  }
  return [...seen].sort((a, b) => a.localeCompare(b, 'zh'));
}
