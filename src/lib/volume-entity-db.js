/**
 * 卷实体与章节的 SQLite 同步（只接受 db 实例，避免与 db.js 循环依赖）。
 */

import {
  chapterVolumeMatchKey,
  orderedVolumeDescriptorsFromChapters,
} from './volume-entity-sync.js';

/**
 * 同步卷实体与章节。
 *
 * seq 口径（卷管理页上移 / 下移后要能持久生效）：
 *   - 已有卷实体保留自己的 seq，同步不再用章节顺序覆盖（否则 PATCH /api/volumes/[id]
 *     刚交换好的 seq 会在下一次读卷列表时被抹掉）；
 *   - 新建卷实体追加到末尾：seq = 当前最大 seq + 1（无实体时从 0 开始）；
 *   - 已有卷实体但 seq 缺失 / 非数字时补上同样的末尾序号，避免出现无序卷；
 *   - 卷改名（章节 volume 文本变了，但挂的 volume_id 还指向一个本次已不再使用的实体行）
 *     就地改那一行的 match_key / title，不再删旧建新，从而保留原 seq 与简介 / 状态 / 目标字数。
 *
 * @param {import('better-sqlite3').Database} db
 * @param {number} bookId
 */
export function syncVolumeEntitiesForBookWithDb(db, bookId) {
  const chapters = db
    .prepare('SELECT id, volume, seq, volume_id FROM chapters WHERE book_id = ? ORDER BY seq ASC, id ASC')
    .all(bookId);
  const descriptors = orderedVolumeDescriptorsFromChapters(chapters);
  const existing = db
    .prepare('SELECT id, match_key, summary, seq FROM volumes WHERE book_id = ?')
    .all(bookId);
  /** @type {Map<string, { id: number, summary: string | null, seq: number | null, matchKey: string }>} */
  const byKey = new Map();
  /** @type {Map<number, { id: number, summary: string | null, seq: number | null, matchKey: string }>} */
  const existingById = new Map();
  let nextSeq = 0;
  for (const row of existing) {
    const rowSeq = typeof row.seq === 'number' && Number.isFinite(row.seq) ? row.seq : null;
    const entry = {
      id: Number(row.id),
      summary: row.summary ?? null,
      seq: rowSeq,
      matchKey: String(row.match_key),
    };
    byKey.set(entry.matchKey, entry);
    existingById.set(entry.id, entry);
    if (rowSeq !== null && rowSeq + 1 > nextSeq) nextSeq = rowSeq + 1;
  }

  const descriptorKeys = new Set(descriptors.map((descriptor) => descriptor.matchKey));
  /**
   * 卷改名识别：描述符的 matchKey 在实体里找不到，但它名下的章节还挂着某个「本次已不再使用的卷实体」
   * 的 volume_id —— 说明这是卷改名而不是新建卷，直接就地改那一行的 match_key（保留 seq 与元数据）。
   * @type {Map<string, { id: number, summary: string | null, seq: number | null, matchKey: string }>}
   */
  const renamed = new Map();
  const claimedIds = new Set();
  for (const descriptor of descriptors) {
    if (byKey.has(descriptor.matchKey)) continue;
    for (const chapter of chapters) {
      if (chapterVolumeMatchKey(chapter) !== descriptor.matchKey) continue;
      const rawId = chapter.volume_id;
      if (typeof rawId !== 'number' || !Number.isFinite(rawId)) continue;
      const entry = existingById.get(rawId);
      if (entry === undefined) continue;
      if (descriptorKeys.has(entry.matchKey)) continue;
      if (claimedIds.has(entry.id)) continue;
      claimedIds.add(entry.id);
      renamed.set(descriptor.matchKey, entry);
      break;
    }
  }

  const usedVolumeIds = new Set();
  for (const descriptor of descriptors) {
    const prior = renamed.get(descriptor.matchKey) ?? byKey.get(descriptor.matchKey);
    let volumeId;
    if (prior === undefined) {
      const info = db
        .prepare(
          `INSERT INTO volumes (book_id, seq, title, summary, match_key, created_at, updated_at)
           VALUES (?, ?, ?, NULL, ?, datetime('now'), datetime('now'))`,
        )
        .run(bookId, nextSeq, descriptor.title, descriptor.matchKey);
      nextSeq += 1;
      volumeId = Number(info.lastInsertRowid);
    } else {
      volumeId = prior.id;
      const isRename = prior.matchKey !== descriptor.matchKey;
      if (prior.seq === null) {
        // 老行 seq 缺失：补上末尾序号
        db.prepare(
          `UPDATE volumes SET seq = ?, title = ?, updated_at = datetime('now') WHERE id = ? AND book_id = ?`,
        ).run(nextSeq, descriptor.title, volumeId, bookId);
        nextSeq += 1;
      } else if (isRename) {
        // 改名：只换 match_key / title，seq 与简介 / 状态 / 目标字数原地保留
        db.prepare(
          `UPDATE volumes SET match_key = ?, title = ?, updated_at = datetime('now') WHERE id = ? AND book_id = ?`,
        ).run(descriptor.matchKey, descriptor.title, volumeId, bookId);
      } else {
        // 保留用户通过卷管理页上移 / 下移设置好的 seq，只更新标题
        db.prepare(
          `UPDATE volumes SET title = ?, updated_at = datetime('now') WHERE id = ? AND book_id = ?`,
        ).run(descriptor.title, volumeId, bookId);
      }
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