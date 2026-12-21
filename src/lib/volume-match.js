/**
 * 卷名规范化 / 匹配纯函数：批量设卷、整卷改名、合并卷、清除卷四处共用同一口径。
 *
 * 口径（只剥「首尾空白」，其余字符一律保持原样）：
 *   - 首尾空白包含半角空白、\t \n 等空白符，以及全角空格 U+3000、不间断空格 U+00A0、
 *     U+FEFF（BOM）、零宽空格 U+200B、词连接符 U+2060、U+180E 这类肉眼不可见的空白；
 *   - 不改大小写、不压缩中间空白、不做全半角互转：
 *     「第一卷 A」与「第一卷  A」是两个卷，「第一卷」与「第 一 卷」也是两个卷；
 *   - 非字符串（null / undefined / 数字 / 对象）一律视为「无卷」= 空键 ''。
 *
 * 为什么匹配不能直接用 SQL 的 `volume = ?`：库里可能存着带首尾不可见空白的卷名，
 * 严格等值比较会漏掉这些行。这里在 JS 侧规范化后再比较，**不改动任何已有数据**。
 */

/**
 * 需要从首尾剥离的不可见空白字符集合（用于拼正则字符类）。
 * `\s` 已覆盖 ASCII 空白、U+00A0、U+1680、U+2000–U+200A、U+2028/2029、
 * U+202F、U+205F、U+3000、U+FEFF，这里再显式补上零宽类字符。
 */
const EDGE_WHITESPACE_CLASS = '\\s\\u200b\\u2060\\u180e';

/** 首尾不可见空白（左端或右端，二选一）。 */
const EDGE_WHITESPACE_RE = new RegExp(
  `^[${EDGE_WHITESPACE_CLASS}]+|[${EDGE_WHITESPACE_CLASS}]+$`,
  'gu',
);

/**
 * 卷名匹配键：剥掉首尾不可见空白后的字符串；非字符串 / 纯空白 → ''。
 * 同一个键代表同一个卷，可直接用 === 比较。
 * @param {unknown} value 原始卷名（可能来自请求体，也可能是库里的历史值）
 * @returns {string} 匹配键；'' 表示「无卷」
 */
export function volumeMatchKey(value) {
  if (typeof value !== 'string') return '';
  return value.replace(EDGE_WHITESPACE_RE, '');
}

/**
 * 落库用的卷名：与匹配键同口径，但空值统一成 null（= 无卷）。
 * @param {unknown} value 原始卷名
 * @returns {string | null} 归一后的卷名，空 / 非字符串 → null
 */
export function toVolumeValue(value) {
  const key = volumeMatchKey(value);
  return key === '' ? null : key;
}

/**
 * 两个卷名是否指同一个卷：双方各自规范化后严格相等，且都不是「无卷」。
 * 空 / 非字符串永不匹配（否则「清除卷」会把未分卷的章节也算进去）。
 * @param {unknown} a 卷名 A
 * @param {unknown} b 卷名 B
 * @returns {boolean} 是否同一个卷
 */
export function isSameVolumeName(a, b) {
  const left = volumeMatchKey(a);
  if (left === '') return false;
  return left === volumeMatchKey(b);
}
