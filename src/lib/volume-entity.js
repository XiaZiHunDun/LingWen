/**
 * 卷实体表读写（读前会 sync；写 summary/title/seq/targetWordCount/status/coverPath）。
 *
 * 行映射：snake_case 列名里 book_id / match_key / created_at / updated_at / cover_path
 * 会转成 camelCase，其余列（id / seq / title / summary / target_word_count / status）原样透传，
 * 因此 `listVolumeEntities` / `getVolumeEntity` 的返回对象带 `target_word_count`、`status`
 * 与 `coverPath`（卷封面路径，无封面时为 null）。
 */

import { getDb } from './db.js';
import { syncVolumeEntitiesForBookWithDb } from './volume-entity-db.js';
import { volumeMatchKey } from './volume-match.js';

/** @type {Record<string, string>} */
const VOLUME_COLUMN_TO_FIELD = {
  book_id: 'bookId',
  match_key: 'matchKey',
  created_at: 'createdAt',
  updated_at: 'updatedAt',
  cover_path: 'coverPath',
};

/** 卷目标字数校验失败的统一文案。 */
export const TARGET_WORD_COUNT_ERROR = 'targetWordCount 必须是非负整数或 null';

/** 卷状态（`volumes.status`）合法取值：策划中 / 写作中 / 已定稿。 */
export const VOLUME_STATUSES = /** @type {const} */ (['planning', 'writing', 'finalized']);

/** 卷状态校验失败的统一文案。 */
export const VOLUME_STATUS_ERROR = 'status 必须是 planning / writing / finalized 或 null';

/** 卷封面路径校验失败的统一文案。 */
export const VOLUME_COVER_PATH_ERROR =
  'coverPath 必须是不含 .. 的相对路径（相对项目根，如 public/covers/vol1.jpg）或 null';

/**
 * 卷目标字数的入参校验错误（供路由层识别并回 400）。
 */
export class VolumeValidationError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'VolumeValidationError';
  }
}

/**
 * 校验并归一卷目标字数（`volumes.target_word_count`）。
 *
 * 口径（与项目其它数值字段一致）：
 *   - `null` → 清空目标（落库为 NULL）；
 *   - 非负安全整数（含纯整数字符串，如 `'120000'`）→ 原值；
 *   - 其余一律非法：负数、小数、NaN / Infinity、布尔、对象、数组、空串、非数字字符串。
 *
 * @param {unknown} value 原始入参
 * @returns {{ ok: true, value: number | null } | { ok: false, error: string }}
 */
export function normalizeTargetWordCount(value) {
  if (value === null) return { ok: true, value: null };
  /** @type {number} */
  let parsed;
  if (typeof value === 'number') {
    parsed = value;
  } else if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    parsed = Number(value.trim());
  } else {
    return { ok: false, error: TARGET_WORD_COUNT_ERROR };
  }
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return { ok: false, error: TARGET_WORD_COUNT_ERROR };
  }
  return { ok: true, value: parsed };
}

/**
 * 校验并归一卷状态（`volumes.status`）。
 *
 * 口径：
 *   - `null` → 清空状态（落库为 NULL = 未设置）；
 *   - `'planning'` / `'writing'` / `'finalized'`（允许首尾空白）→ 原值；
 *   - 其余一律非法：其它字符串（含 `''`、大小写不符、`'draft'` 等）、数字、布尔、对象、数组、
 *     undefined 等，抛 `VolumeValidationError`（路由层统一回收 400，且不落库）。
 *
 * 注意：与 `normalizeTargetWordCount` 的 `{ ok, ... }` 返回风格不同，这里按调用方约定直接抛错。
 *
 * @param {unknown} value 原始入参
 * @returns {'planning' | 'writing' | 'finalized' | null}
 */
export function normalizeVolumeStatus(value) {
  if (value === null) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/** @type {readonly string[]} */ (VOLUME_STATUSES).includes(trimmed)) {
      return /** @type {'planning' | 'writing' | 'finalized'} */ (trimmed);
    }
  }
  throw new VolumeValidationError(VOLUME_STATUS_ERROR);
}

/**
 * 校验并归一卷封面路径（`volumes.cover_path`）。
 *
 * 口径：
 *   - `null` / 空串 / 纯空白 → 清空封面（落库为 NULL = 无封面）；
 *   - 字符串 → 只允许**相对项目根**的路径（如 `public/covers/vol1.jpg`）：
 *     禁止绝对路径（`/x`、`\x`、`C:x`、`\\host\share`）、禁止路径里出现 `..`（防目录穿越）、
 *     禁止 NUL 字符；反斜杠统一归成 `/`，首尾空白剔除后落库；
 *   - 其余类型（数字 / 布尔 / 对象 / 数组 / undefined）一律非法，抛 `VolumeValidationError`
 *     （路由层统一回收 400，且不落库）。
 *
 * 与 `normalizeVolumeStatus` 一致：直接抛错（不返回 `{ ok, ... }`）。
 *
 * @param {unknown} value 原始入参
 * @returns {string | null}
 */
export function normalizeCoverPath(value) {
  if (value === null) return null;
  if (typeof value !== 'string') throw new VolumeValidationError(VOLUME_COVER_PATH_ERROR);
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (trimmed.includes('\u0000')) throw new VolumeValidationError(VOLUME_COVER_PATH_ERROR);
  // 反斜杠归成 /，Windows 风格的 `\foo` / `C:\foo` / `\\host\share` 也就落到下面的绝对路径判断里。
  const normalized = trimmed.replace(/\\/gu, '/');
  if (normalized.startsWith('/')) throw new VolumeValidationError(VOLUME_COVER_PATH_ERROR);
  if (/^[A-Za-z]:/u.test(normalized)) throw new VolumeValidationError(VOLUME_COVER_PATH_ERROR);
  if (normalized.includes('..')) throw new VolumeValidationError(VOLUME_COVER_PATH_ERROR);
  return normalized;
}

/**
 * @param {Record<string, unknown> | null | undefined} row
 */
function mapVolumeRow(row) {
  if (!row) return undefined;
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [key, value] of Object.entries(row)) {
    out[VOLUME_COLUMN_TO_FIELD[key] ?? key] = value;
  }
  return out;
}

/**
 * @param {number} bookId
 */
export function syncVolumeEntitiesForBook(bookId) {
  const db = getDb();
  syncVolumeEntitiesForBookWithDb(db, bookId);
}

/**
 * @param {number} bookId
 */
export function listVolumeEntities(bookId) {
  syncVolumeEntitiesForBook(bookId);
  const db = getDb();
  return db
    .prepare('SELECT * FROM volumes WHERE book_id = ? ORDER BY seq ASC, id ASC')
    .all(bookId)
    .map((row) => mapVolumeRow(row));
}

/**
 * @param {number} id
 * @param {{ seq?: number | null, title?: string | null, summary?: string | null, targetWordCount?: unknown, status?: unknown, coverPath?: unknown }} patch
 */
export function updateVolumeEntity(id, patch = {}) {
  const db = getDb();
  const current = mapVolumeRow(db.prepare('SELECT * FROM volumes WHERE id = ?').get(id));
  if (current === undefined) return undefined;
  const assignments = [];
  const values = [];
  if (patch.seq !== undefined && patch.seq !== null && Number.isInteger(patch.seq)) {
    assignments.push('seq = ?');
    values.push(patch.seq);
  }
  if (typeof patch.title === 'string' && patch.title.trim() !== '') {
    const title = patch.title.trim();
    assignments.push('title = ?', 'match_key = ?');
    values.push(title, volumeMatchKey(title));
  }
  if (patch.summary !== undefined) {
    assignments.push('summary = ?');
    const summary =
      typeof patch.summary === 'string' && patch.summary.trim() !== '' ? patch.summary.trim() : null;
    values.push(summary);
  }
  if (patch.targetWordCount !== undefined) {
    const normalized = normalizeTargetWordCount(patch.targetWordCount);
    // 非法值直接校验失败：抛错且不落库（路由层会在更早处回 400）。
    if (!normalized.ok) throw new VolumeValidationError(normalized.error);
    assignments.push('target_word_count = ?');
    values.push(normalized.value);
  }
  if (patch.status !== undefined) {
    // 非法值抛 VolumeValidationError；抛错发生在 UPDATE 之前，因此本次改动全部不落库。
    const status = normalizeVolumeStatus(patch.status);
    assignments.push('status = ?');
    values.push(status);
  }
  if (patch.coverPath !== undefined) {
    // 同上：非法路径（绝对路径 / 含 .. / 非字符串）抛错且本次改动全部不落库。
    const coverPath = normalizeCoverPath(patch.coverPath);
    assignments.push('cover_path = ?');
    values.push(coverPath);
  }
  if (assignments.length === 0) return current;
  assignments.push("updated_at = datetime('now')");
  db.prepare(`UPDATE volumes SET ${assignments.join(', ')} WHERE id = ?`).run(...values, id);
  const bookId = typeof current.bookId === 'number' ? current.bookId : null;
  if (bookId !== null && typeof patch.title === 'string') {
    db.prepare('UPDATE chapters SET volume = ? WHERE book_id = ? AND volume_id = ?').run(
      patch.title.trim(),
      bookId,
      id,
    );
    syncVolumeEntitiesForBook(bookId);
  }
  return mapVolumeRow(db.prepare('SELECT * FROM volumes WHERE id = ?').get(id));
}

/**
 * @param {number} id
 */
export function getVolumeEntity(id) {
  const db = getDb();
  return mapVolumeRow(db.prepare('SELECT * FROM volumes WHERE id = ?').get(id));
}