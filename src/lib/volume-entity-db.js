/**
 * 卷实体与章节的 SQLite 同步（只接受 db 实例，避免与 db.js 循环依赖）。
 */

import {
  chapterVolumeMatchKey,
  orderedVolumeDescriptorsFromChapters,
} from './volume-entity-sync.js';

/**
 * @param {import('better-sqlite3').Database} db
 * @param {number} bookId
 */
export function syncVolumeEntitiesForBookWithDb(db, bookId) {
  const chapters = db
    .prepare('SELECT id, volume, seq FROM chapters WHERE book_id = ? ORDER BY seq ASC, id ASC')
    .all(bookId);
  const descriptors = orderedVolumeDescriptorsFromChapters(chapters);
  const existing = db.prepare('SELECT id, match_key, summary FROM volumes WHERE book_id = ?').all(bookId);
  /** @type {Map<string, { id: number, summary: string | null }>} */
  const byKey = new Map();
  for (const row of existing) {
    byKey.set(String(row.match_key), { id: Number(row.id), summary: row.summary ?? null });
  }

  const usedVolumeIds = new Set();
  let seq = 0;
  for (const descriptor of descriptors) {
    const prior = byKey.get(descriptor.matchKey);
    let volumeId;
    if (prior === undefined) {
      const info = db
        .prepare(
          `INSERT INTO volumes (book_id, seq, title, summary, match_key, created_at, updated_at)
           VALUES (?, ?, ?, NULL, ?, datetime('now'), datetime('now'))`,
        )
        .run(bookId, seq, descriptor.title, descriptor.matchKey);
      volumeId = Number(info.lastInsertRowid);
    } else {
      volumeId = prior.id;
      db.prepare(
        `UPDATE volumes SET seq = ?, title = ?, updated_at = datetime('now') WHERE id = ? AND book_id = ?`,
      ).run(seq, descriptor.title, volumeId, bookId);
    }
    usedVolumeIds.add(volumeId);
    for (const chapter of chapters) {
      if (chapterVolumeMatchKey(chapter) === descriptor.matchKey) {
        db.prepare('UPDATE chapters SET volume_id = ? WHERE id = ? AND book_id = ?').run(
          volumeId,
          chapter.id,
          bookId,
        );
      }
    }
    seq += 1;
  }

  for (const chapter of chapters) {
    if (chapterVolumeMatchKey(chapter) === '') {
      db.prepare('UPDATE chapters SET volume_id = NULL WHERE id = ? AND book_id = ?').run(
        chapter.id,
        bookId,
      );
    }
  }

  for (const row of existing) {
    if (!usedVolumeIds.has(Number(row.id))) {
      db.prepare('DELETE FROM volumes WHERE id = ? AND book_id = ?').run(row.id, bookId);
    }
  }
}

/**
 * @param {import('better-sqlite3').Database} db
 */
export function backfillVolumeEntitiesIfNeeded(db) {
  const row = db.prepare("SELECT value FROM app_settings WHERE key = 'volume_entities_v1'").get();
  if (row !== undefined && row !== null && String(row.value) === '1') return;
  const books = db.prepare('SELECT id FROM books').all();
  for (const book of books) {
    syncVolumeEntitiesForBookWithDb(db, Number(book.id));
  }
  db.prepare(
    "INSERT OR REPLACE INTO app_settings (key, value) VALUES ('volume_entities_v1', '1')",
  ).run();
}