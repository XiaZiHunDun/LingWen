/**
 * 书架书籍列表按关键词筛选的纯函数（不碰数据库 / React / 网络，便于单测）。
 *
 * 设计要点：
 *   1. 只做展示层过滤，不改动任何字段、不落库；
 *   2. query 先 trim：为空/未传 → 返回原列表的浅拷贝（保持全部书籍）；
 *      否则对书名 title、作者 author、简介 summary / description 做大小写不敏感的包含匹配；
 *   3. 命中任意一个字段即保留，保持输入顺序，返回原对象引用；
 *   4. 空入参安全：books 非数组、query 非字符串、元素非对象都不抛错。
 */

/** 把任意值安全转成字符串（非字符串一律视为空串）。 */
function text(value) {
  return typeof value === 'string' ? value : '';
}

/**
 * 按关键词筛选书架书籍列表。
 *
 * @param {unknown} books 书籍列表（通常是 GET /api/books 的 books）
 * @param {unknown} [query] 关键词（非字符串视为未传）
 * @returns {any[]} 命中条目（原对象引用，保持输入顺序）；空查询返回原列表浅拷贝；非数组输入返回空数组
 */
export function filterBooks(books, query) {
  if (!Array.isArray(books)) return [];
  const needle = typeof query === 'string' ? query.trim().toLowerCase() : '';
  if (needle === '') return books.slice();

  const result = [];
  for (const book of books) {
    if (book === null || typeof book !== 'object' || Array.isArray(book)) continue;
    const fields = [text(book.title), text(book.author), text(book.summary), text(book.description)];
    if (fields.some((field) => field.toLowerCase().includes(needle))) result.push(book);
  }
  return result;
}
