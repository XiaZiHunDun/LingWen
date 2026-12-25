/**
 * 卷实体表读写（读前会 sync；写 summary/title 等）。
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
};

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
 * @param {{ seq?: number | null, title?: string | null, summary?: string | null }} patch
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