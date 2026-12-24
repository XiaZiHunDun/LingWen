/**
 * search_fts 虚拟表：建表、触发器与全量重建（仅在 initDb/migrate 时调用）。
 */

const FTS_DDL = `
CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
  title,
  body,
  book_id UNINDEXED,
  entity_type UNINDEXED,
  entity_id UNINDEXED,
  tokenize = 'unicode61'
);
`;

const TRIGGER_DDL = `
CREATE TRIGGER IF NOT EXISTS search_fts_chapters_ai AFTER INSERT ON chapters BEGIN
  INSERT INTO search_fts(title, body, book_id, entity_type, entity_id)
  VALUES (new.title, COALESCE(new.content, ''), new.book_id, 'chapter', new.id);
END;
CREATE TRIGGER IF NOT EXISTS search_fts_chapters_au AFTER UPDATE ON chapters BEGIN
  DELETE FROM search_fts WHERE entity_type = 'chapter' AND entity_id = old.id;
  INSERT INTO search_fts(title, body, book_id, entity_type, entity_id)
  VALUES (new.title, COALESCE(new.content, ''), new.book_id, 'chapter', new.id);
END;
CREATE TRIGGER IF NOT EXISTS search_fts_chapters_ad AFTER DELETE ON chapters BEGIN
  DELETE FROM search_fts WHERE entity_type = 'chapter' AND entity_id = old.id;
END;

CREATE TRIGGER IF NOT EXISTS search_fts_outlines_ai AFTER INSERT ON outlines BEGIN
  INSERT INTO search_fts(title, body, book_id, entity_type, entity_id)
  VALUES (COALESCE(new.title, ''), COALESCE(new.summary, ''), new.book_id, 'outline', new.id);
END;
CREATE TRIGGER IF NOT EXISTS search_fts_outlines_au AFTER UPDATE ON outlines BEGIN
  DELETE FROM search_fts WHERE entity_type = 'outline' AND entity_id = old.id;
  INSERT INTO search_fts(title, body, book_id, entity_type, entity_id)
  VALUES (COALESCE(new.title, ''), COALESCE(new.summary, ''), new.book_id, 'outline', new.id);
END;
CREATE TRIGGER IF NOT EXISTS search_fts_outlines_ad AFTER DELETE ON outlines BEGIN
  DELETE FROM search_fts WHERE entity_type = 'outline' AND entity_id = old.id;
END;

CREATE TRIGGER IF NOT EXISTS search_fts_bible_ai AFTER INSERT ON bible BEGIN
  INSERT INTO search_fts(title, body, book_id, entity_type, entity_id)
  VALUES (COALESCE(new.title, ''), COALESCE(new.content, ''), new.book_id, 'bible', new.id);
END;
CREATE TRIGGER IF NOT EXISTS search_fts_bible_au AFTER UPDATE ON bible BEGIN
  DELETE FROM search_fts WHERE entity_type = 'bible' AND entity_id = old.id;
  INSERT INTO search_fts(title, body, book_id, entity_type, entity_id)
  VALUES (COALESCE(new.title, ''), COALESCE(new.content, ''), new.book_id, 'bible', new.id);
END;
CREATE TRIGGER IF NOT EXISTS search_fts_bible_ad AFTER DELETE ON bible BEGIN
  DELETE FROM search_fts WHERE entity_type = 'bible' AND entity_id = old.id;
END;
`;

/**
 * 若 search_fts 尚未创建则建表、触发器并全量灌入。
 *
 * @param {import('better-sqlite3').Database} db
 * @returns {boolean} 是否在本调用中首次创建并完成重建
 */
export function ensureSearchFtsSchema(db) {
  const row = db
    .prepare(
      `SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'search_fts' LIMIT 1`,
    )
    .get();
  if (row !== undefined) return false;

  db.exec(FTS_DDL);
  db.exec(TRIGGER_DDL);
  rebuildSearchFts(db);
  return true;
}

/**
 * 清空并重建 FTS 索引（运维/测试用；正常写入靠触发器增量维护）。
 *
 * @param {import('better-sqlite3').Database} db
 */
export function rebuildSearchFts(db) {
  db.exec('DELETE FROM search_fts');
  db.exec(`
    INSERT INTO search_fts(title, body, book_id, entity_type, entity_id)
    SELECT title, COALESCE(content, ''), book_id, 'chapter', id FROM chapters;
  `);
  db.exec(`
    INSERT INTO search_fts(title, body, book_id, entity_type, entity_id)
    SELECT COALESCE(title, ''), COALESCE(summary, ''), book_id, 'outline', id FROM outlines;
  `);
  db.exec(`
    INSERT INTO search_fts(title, body, book_id, entity_type, entity_id)
    SELECT COALESCE(title, ''), COALESCE(content, ''), book_id, 'bible', id FROM bible;
  `);
}