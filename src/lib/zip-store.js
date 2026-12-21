/**
 * 极简 ZIP 写入能力（纯内存、无第三方依赖）。
 *
 * 从 book-docx.js 抽出，供 docx / epub 共用：
 * - buildStoredZip：所有条目按 stored（method=0）写入，docx 用；
 * - buildZip：按条目决定 stored（method=0）或 deflate（method=8，node:zlib 的 raw deflate），
 *   epub 用（mimetype 必须 stored，其余条目 deflate 压缩）；
 * - 条目按入参数组顺序写入；
 * - 每个条目 = local file header + 文件名 + 数据；
 * - 之后是 central directory（与 local 一一对应）+ EOCD；
 * - 时间 / 日期固定写 0（DOS 时间不可用时的确定性写法），文件名保持 ASCII（不置 UTF-8 flag）；
 * - 多字节整数一律小端。
 */

import { deflateRawSync } from 'node:zlib';

/** CRC32 查表（多项式 0xEDB88320，只建一次）。 */
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) === 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

/**
 * 手写 CRC32（与 node:zlib 的 crc32 结果一致）。
 * @param {Buffer} buf
 * @returns {number} 无符号 32 位整数
 */
export function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * 把条目内容统一成 Buffer。
 * @param {unknown} value
 * @returns {Buffer}
 */
function toBuffer(value) {
  if (Buffer.isBuffer(value)) return value;
  return Buffer.from(typeof value === 'string' ? value : '', 'utf8');
}

/**
 * 拼一个 ZIP：条目可用 `stored: true` 指定不压缩（method=0），
 * 其余条目用 raw deflate 压缩（method=8）。
 * @param {{ name: string, data: string | Buffer, stored?: boolean }[]} entries 条目名（ASCII）与内容，按数组顺序写入
 * @returns {Buffer}
 */
export function buildZip(entries) {
  const list = Array.isArray(entries) ? entries : [];
  /** @type {Buffer[]} */
  const chunks = [];
  /** @type {Buffer[]} */
  const directory = [];
  let offset = 0;

  for (const entry of list) {
    const name = Buffer.from(entry.name, 'ascii');
    const data = toBuffer(entry.data);
    const crc = crc32(data);
    const method = entry.stored === true ? 0 : 8;
    const payload = method === 0 ? data : deflateRawSync(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); // local file header 签名
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0, 6); // flags
    local.writeUInt16LE(method, 8); // method：0=stored / 8=deflate
    local.writeUInt16LE(0, 10); // 时间固定 0
    local.writeUInt16LE(0, 12); // 日期固定 0
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18); // compressed size
    local.writeUInt32LE(data.length, 22); // uncompressed size
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28); // extra length
    chunks.push(local, name, payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); // central directory 签名
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0, 8); // flags
    central.writeUInt16LE(method, 10); // method
    central.writeUInt16LE(0, 12); // 时间固定 0
    central.writeUInt16LE(0, 14); // 日期固定 0
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30); // extra length
    central.writeUInt16LE(0, 32); // comment length
    central.writeUInt16LE(0, 34); // disk number start
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE(0, 38); // external attrs
    central.writeUInt32LE(offset, 42); // local header 偏移
    directory.push(central, name);

    offset += local.length + name.length + payload.length;
  }

  const centralBuffer = Buffer.concat(directory);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // EOCD 签名
  eocd.writeUInt16LE(0, 4); // 当前磁盘号
  eocd.writeUInt16LE(0, 6); // central directory 起始磁盘号
  eocd.writeUInt16LE(list.length, 8); // 本磁盘条目数
  eocd.writeUInt16LE(list.length, 10); // 总条目数
  eocd.writeUInt32LE(centralBuffer.length, 12); // central directory 大小
  eocd.writeUInt32LE(offset, 16); // central directory 偏移
  eocd.writeUInt16LE(0, 20); // comment 长度

  return Buffer.concat([...chunks, centralBuffer, eocd]);
}

/**
 * 拼一个 stored（不压缩）ZIP：所有条目 method=0，保持 docx 的既有行为。
 * @param {{ name: string, data: string | Buffer }[]} entries 条目名（ASCII）与内容，按数组顺序写入
 * @returns {Buffer}
 */
export function buildStoredZip(entries) {
  const list = (Array.isArray(entries) ? entries : []).map((entry) => ({
    name: entry.name,
    data: entry.data,
    stored: true,
  }));
  return buildZip(list);
}
