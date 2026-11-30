/**
 * 设定集别名（aliases）的纯函数工具：解析与归一化，不碰数据库、不做任何 IO。
 *
 * 存储口径：数据库里 bible.aliases 是一列 TEXT，内容为 JSON 数组字符串
 * （如 '["小李子","阿李"]'，无别名时为 '[]' 或 NULL）；
 * 读出不解析（repo 层原样返回），需要数组时一律走本模块的 parseAliases()。
 *
 * 设计要点：
 *   1. parseAliases 永不抛错：JSON 数组字符串 / 逗号或中文逗号分隔的字符串 /
 *      数组 / null / 非法值 一律归一为 string[]，逐项 trim、去空、去重、保序；
 *   2. normalizeAliases 在 parseAliases 之上再加业务约束：去掉与标题相同的别名
 *      （大小写敏感）、每条 ≤ 20 字、最多 10 个，超限返回 { error }；
 *   3. 长度按字符（而非 UTF-16 code unit）计算，中文/emoji 均算 1 字。
 */

/** 别名的业务上限：最多 10 个，每个 ≤ 20 字。 */
export const ALIAS_LIMITS = {
  maxCount: 10,
  maxChars: 20,
};

/** 按字符（而非 UTF-16 code unit）计算长度，中文/emoji 均算 1 字。 */
function charLength(value) {
  return [...value].length;
}

/**
 * 把任意输入解析成别名数组（永不抛错）。
 *
 * 支持：
 *   - JSON 数组字符串：'["甲","乙"]'；
 *   - 分隔字符串：'甲,乙' / '甲，乙'（逗号与中文逗号）；
 *   - 数组（元素可以是上面两种字符串形式，会递归展开）；
 *   - null / undefined / 数字 / 对象 等非法值：返回 []。
 *
 * 结果逐项 trim、丢弃空串、去重（大小写敏感）并保持首次出现的顺序。
 *
 * @param {unknown} raw 原始别名值
 * @returns {string[]} 归一后的别名数组
 */
export function parseAliases(raw) {
  /** @type {string[]} */
  const aliases = [];

  /**
   * @param {unknown} value
   * @returns {void}
   */
  const consume = (value) => {
    if (Array.isArray(value)) {
      for (const item of value) consume(item);
      return;
    }
    if (typeof value !== 'string') return;
    const text = value.trim();
    if (text === '') return;
    // JSON 数组字符串优先按 JSON 解析；解析不出数组时回退到分隔串解析。
    if (text.startsWith('[')) {
      try {
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed)) {
          for (const item of parsed) consume(item);
          return;
        }
      } catch {
        // 非法 JSON：按普通分隔串处理，不抛错。
      }
    }
    const pieces = text.split(/[,，]/);
    for (const piece of pieces) {
      const alias = piece.trim();
      if (alias === '') continue;
      if (aliases.includes(alias)) continue;
      aliases.push(alias);
    }
  };

  consume(raw);
  return aliases;
}

/**
 * 归一化用户提交的别名，并校验业务约束。
 *
 * 入参可以是数组或分隔字符串；也可以传 { title, aliases } 这样的对象，
 * 此时第二个参数缺省时用对象里的 title 做「去掉与标题相同的别名」比较。
 *
 * 规则：逐项 trim / 去空 / 去重 / 去掉与标题相同（大小写敏感）的别名；
 * 每个别名 ≤ {@link ALIAS_LIMITS.maxChars} 字、最多 {@link ALIAS_LIMITS.maxCount} 个。
 *
 * @param {unknown} input 数组 / 分隔字符串 / { title, aliases } / null
 * @param {unknown} [title] 设定标题（用于剔除与标题相同的别名）
 * @returns {{ aliases: string[], error?: undefined } | { error: string, aliases?: undefined }}
 *   成功返回 { aliases }；失败返回 { error }
 */
export function normalizeAliases(input, title) {
  /** @type {unknown} */
  let source = input;
  let heading = typeof title === 'string' ? title.trim() : '';

  if (source !== null && typeof source === 'object' && !Array.isArray(source)) {
    const obj = /** @type {{ title?: unknown, aliases?: unknown }} */ (source);
    if (heading === '' && typeof obj.title === 'string') heading = obj.title.trim();
    source = obj.aliases;
  }

  if (source === undefined || source === null) return { aliases: [] };
  if (typeof source !== 'string' && !Array.isArray(source)) {
    return { error: '别名必须是数组或用逗号分隔的字符串' };
  }

  /** @type {string[]} */
  const aliases = [];
  for (const alias of parseAliases(source)) {
    if (heading !== '' && alias === heading) continue;
    if (charLength(alias) > ALIAS_LIMITS.maxChars) {
      return { error: `别名「${alias}」不能超过 ${ALIAS_LIMITS.maxChars} 字` };
    }
    if (aliases.includes(alias)) continue;
    aliases.push(alias);
  }
  if (aliases.length > ALIAS_LIMITS.maxCount) {
    return { error: `别名最多 ${ALIAS_LIMITS.maxCount} 个` };
  }
  return { aliases };
}

/**
 * 把数据库行（aliases 为 JSON 字符串）转成对外响应用的对象：
 * aliases 统一为 string[]，无别名时为 []；其余字段原样透传，不修改入参。
 *
 * @param {unknown} item 设定集条目
 * @returns {Record<string, unknown> | null} 转换后的副本；非对象输入原样返回
 */
export function withAliases(item) {
  if (item === null || typeof item !== 'object') {
    return /** @type {null} */ (item);
  }
  const record = /** @type {Record<string, unknown>} */ (item);
  return { ...record, aliases: parseAliases(record.aliases) };
}

/**
 * 把数组形式的别名序列化成落库字符串；字符串原样返回，其它值返回 null。
 * @param {unknown} value 别名（数组 / 字符串 / null）
 * @returns {string | null}
 */
export function aliasesToColumn(value) {
  if (Array.isArray(value)) return JSON.stringify(parseAliases(value));
  if (typeof value === 'string') return value;
  return null;
}
