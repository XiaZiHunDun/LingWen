/**
 * SQLite 持久层（better-sqlite3）。
 *
 * 设计要点：
 *   1. 同步 API：better-sqlite3 天然同步，Next.js 路由里无需额外 Promise 包装。
 *   2. 单例连接：initDb() 打开（并保证 schema 就绪）唯一连接，getDb() 取用，
 *      closeDb() 关闭并释放；所有调用方共享同一个句柄。
 *   3. 每个连接都开启 PRAGMA journal_mode = WAL 与 PRAGMA foreign_keys = ON。
 *      内存库（:memory:）上 WAL 会自动回退为 memory 模式，属正常现象。
 *   4. schema 使用 CREATE TABLE IF NOT EXISTS，幂等可重复执行。
 *   5. 表结构围绕「书（books）」组织：books / bible / characters / outlines / chapters /
 *      llm_logs / chapter_revisions / timeline_events，子表通过 book_id 外键 ON DELETE CASCADE 随书清理；
 *      chapter_revisions 通过 chapter_id 外键随章节清理。
 *   6. 列级迁移：migrate() 在建表之后用 PRAGMA table_info 检查缺列并 ALTER TABLE
 *      补列（如 bible.aliases、chapters.volume），保证老库升级不丢数据、重复执行无副作用。
 */

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { ensureSearchFtsSchema } from './search-fts-index.js';
import { backfillVolumeEntitiesIfNeeded } from './volume-entity-db.js';

/** 默认数据库文件路径，可用环境变量 LINGWEN_DB_PATH 覆盖。 */
const DEFAULT_DB_PATH = 'data/lingwen.db';

/** 内存库哨兵值：WAL 在其上不生效，属正常现象。 */
const MEMORY = ':memory:';

/**
 * 建表语句。主要表：
 *   books             —— 书籍主表
 *   bible             —— 设定集（分类条目，aliases 为别名 JSON 数组字符串）
 *   characters        —— 人物卡（aliases 为逗号分隔文本，status 为 active / archived）
 *   character_relations —— 人物关系（from/to 两端均引用 characters，随书/随人物级联清理）
 *   outlines          —— 大纲
 *   volumes           —— 分卷实体（title/summary/seq/target_word_count/status；chapters.volume 文本与之双写兼容）
 *   chapters          —— 章节（含字数、摘要、状态、volume 文本与 volume_id）
 *   llm_logs          —— 大模型调用日志
 *   chapter_revisions —— 章节版本快照（正文历史）
 *   timeline_events   —— 时间线事件（随书级联清理；chapter_id 随章节删除置 NULL）
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS books (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  title       TEXT NOT NULL,
  genre       TEXT,
  summary     TEXT,
  style       TEXT,
  author      TEXT,
  created_at  TEXT,
  updated_at  TEXT
);

CREATE TABLE IF NOT EXISTS bible (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id   INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  category  TEXT,
  title     TEXT,
  content   TEXT,
  aliases   TEXT,
  foreshadow_resolved INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_bible_book ON bible (book_id);

-- 人物卡：aliases 为逗号分隔文本（如「小李子,阿林」），status 取 'active' / 'archived'。
CREATE TABLE IF NOT EXISTS characters (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id     INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  aliases     TEXT,
  role        TEXT,
  description TEXT,
  status      TEXT DEFAULT 'active',
  created_at  TEXT,
  updated_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_characters_book ON characters (book_id);

-- 人物关系：有向边 from → to，两端都必须指向同一本书里的人物卡。
-- relation_type 必填（如「师徒」「宿敌」），description 可空。
CREATE TABLE IF NOT EXISTS character_relations (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id           INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  from_character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  to_character_id   INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  relation_type     TEXT NOT NULL,
  description       TEXT,
  created_at        TEXT,
  updated_at        TEXT
);
CREATE INDEX IF NOT EXISTS idx_character_relations_book ON character_relations (book_id);
CREATE INDEX IF NOT EXISTS idx_character_relations_from ON character_relations (from_character_id);
CREATE INDEX IF NOT EXISTS idx_character_relations_to ON character_relations (to_character_id);

CREATE TABLE IF NOT EXISTS outlines (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id   INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  seq       INTEGER,
  title     TEXT,
  summary   TEXT,
  status    TEXT
);
CREATE INDEX IF NOT EXISTS idx_outlines_book ON outlines (book_id);

CREATE TABLE IF NOT EXISTS volumes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id     INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  seq         INTEGER DEFAULT 0,
  title       TEXT NOT NULL,
  summary     TEXT,
  -- 卷目标字数：可空整数（>= 0），NULL 表示未设置目标。
  target_word_count INTEGER,
  -- 卷状态：planning / writing / finalized，NULL 表示未设置（老库由 ensureColumn 补列）。
  status      TEXT,
  -- 卷封面：相对项目根的路径（如 public/covers/vol1.jpg），NULL 表示无封面（老库由 ensureColumn 补列）。
  cover_path  TEXT,
  match_key   TEXT NOT NULL,
  created_at  TEXT,
  updated_at  TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_volumes_book_match ON volumes (book_id, match_key);
CREATE INDEX IF NOT EXISTS idx_volumes_book_seq ON volumes (book_id, seq);

CREATE TABLE IF NOT EXISTS chapters (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id     INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  outline_id  INTEGER,
  seq         INTEGER,
  title       TEXT,
  content     TEXT,
  word_count  INTEGER DEFAULT 0,
  summary     TEXT,
  status      TEXT,
  volume      TEXT,
  -- 乐观锁版本号：每次写入 +1，客户端保存时回传持有的版本号做冲突检测。
  version     INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT,
  updated_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_chapters_book ON chapters (book_id);

-- 时间线事件：写作时间线上的一个节点（time_label 如「第一日」「三年前」）。
-- chapter_id 可空，指向 chapters：删章节时置 NULL（ON DELETE SET NULL），绝不级联删事件；
-- 事件本身随书级联清理。sort_order 为整数排序位（缺省 0），同值按 id 升序。
CREATE TABLE IF NOT EXISTS timeline_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id     INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  time_label  TEXT,
  description TEXT,
  sort_order  INTEGER DEFAULT 0,
  chapter_id  INTEGER REFERENCES chapters(id) ON DELETE SET NULL,
  created_at  TEXT,
  updated_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_timeline_events_book ON timeline_events (book_id);
CREATE INDEX IF NOT EXISTS idx_timeline_events_sort ON timeline_events (book_id, sort_order);

CREATE TABLE IF NOT EXISTS llm_logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id     INTEGER,
  kind        TEXT,
  prompt      TEXT,
  response    TEXT,
  elapsed_ms  INTEGER,
  created_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_llm_logs_book ON llm_logs (book_id);

CREATE TABLE IF NOT EXISTS chapter_revisions (
  id          TEXT PRIMARY KEY,
  chapter_id  TEXT NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
  content     TEXT NOT NULL,
  word_count  INTEGER NOT NULL,
  source      TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  note        TEXT
);

-- 写作会话：每次章节正文净增删一条（book_id / chapter_id 仅作冗余索引，不做外键约束，
-- 以便历史统计在书/章节删除后仍然保留）。
CREATE TABLE IF NOT EXISTS writing_sessions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  book_id     INTEGER,
  chapter_id  INTEGER,
  delta_words INTEGER,
  created_at  TEXT
);
CREATE INDEX IF NOT EXISTS idx_writing_sessions_created ON writing_sessions (created_at);
CREATE INDEX IF NOT EXISTS idx_writing_sessions_book ON writing_sessions (book_id);

-- 应用级键值配置（如每日目标 daily_goal），无需预插数据，读取时给默认值。
CREATE TABLE IF NOT EXISTS app_settings (
  key    TEXT PRIMARY KEY,
  value  TEXT
);
`;

/** 当前连接（单例）。@type {import('better-sqlite3').Database | null} */
let connection = null;

/** 当前连接对应的数据库路径（用于判断是否需要重开）。@type {string | null} */
let connectionPath = null;

/**
 * 从参数中解析数据库路径。
 * 允许 initDb()、initDb(path)、initDb({ path })、initDb({ file / filePath / dbPath })。
 * @param {unknown} [input]
 * @returns {string}
 */
function resolvePath(input) {
  let value = input;
  if (value && typeof value === 'object') {
    const obj = /** @type {Record<string, unknown>} */ (value);
    value = obj.path ?? obj.filePath ?? obj.file ?? obj.dbPath;
  }
  if (typeof value === 'string' && value.trim() !== '') return value;
  const fromEnv = process.env.LINGWEN_DB_PATH;
  return typeof fromEnv === 'string' && fromEnv.trim() !== '' ? fromEnv : DEFAULT_DB_PATH;
}

/**
 * 对连接应用必需的 PRAGMA。
 * @param {import('better-sqlite3').Database} db
 */
function applyPragmas(db) {
  // 文件库启用 WAL；内存库上 SQLite 会回退为 memory 模式，不视为错误。
  try {
    db.pragma('journal_mode = WAL');
  } catch {
    // WAL 在某些文件系统上不可用，退回默认模式，不影响功能。
  }
  // 每个连接都必须开启外键约束（SQLite 默认关闭）。
  db.pragma('foreign_keys = ON');
}

/**
 * 幂等补列：表中缺该列时执行 ALTER TABLE ... ADD COLUMN。
 *
 * 只用 PRAGMA table_info 探测 + ALTER TABLE 补列，
 * 绝不 DROP / 重建表，因此老库里的既有数据一条都不会丢；
 * 列已存在时直接返回 false（重复调用无副作用）。
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} table 表名（仅内部常量）
 * @param {string} column 列名（仅内部常量）
 * @param {string} definition 列定义（仅内部常量，如 'TEXT'）
 * @returns {boolean} 是否真的执行了 ALTER TABLE
 */
function ensureColumn(db, table, column, definition) {
  const columns = /** @type {Array<{ name?: unknown }>} */ (
    db.pragma(`table_info(${table})`)
  );
  if (Array.isArray(columns) && columns.some((col) => col && col.name === column)) {
    return false;
  }
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  return true;
}

/**
 * 建表 / 建索引 / 补列（幂等）。
 * @param {import('better-sqlite3').Database} db
 */
function migrate(db) {
  db.exec(SCHEMA);
  // bible.aliases：设定集别名（JSON 数组字符串），老库在此自动补列。
  ensureColumn(db, 'bible', 'aliases', 'TEXT');
  // chapters.volume：自由文本卷名（如「第一卷 风起」），老库在此自动补列。
  ensureColumn(db, 'chapters', 'volume', 'TEXT');
  ensureColumn(db, 'chapters', 'volume_id', 'INTEGER REFERENCES volumes(id) ON DELETE SET NULL');
  ensureColumn(db, 'bible', 'foreshadow_resolved', 'INTEGER NOT NULL DEFAULT 0');
  // chapters.version：乐观锁版本号，老库补列后既有行默认 1。
  ensureColumn(db, 'chapters', 'version', 'INTEGER NOT NULL DEFAULT 1');
  // volumes.target_word_count：卷目标字数（可空整数 >= 0），老库在此自动补列，
  // 既有卷行补出后为 NULL（= 未设置目标），既有数据一条都不丢。
  ensureColumn(db, 'volumes', 'target_word_count', 'INTEGER');
  // volumes.status：卷状态（planning / writing / finalized，可空），老库在此自动补列，
  // 既有卷行补出后为 NULL（= 未设置状态），既有数据一条都不丢。
  ensureColumn(db, 'volumes', 'status', 'TEXT');
  // volumes.cover_path：卷封面路径（相对项目根，如 public/covers/vol1.jpg，可空），老库在此自动补列，
  // 既有卷行补出后为 NULL（= 无封面），既有数据一条都不丢。
  ensureColumn(db, 'volumes', 'cover_path', 'TEXT');
  backfillVolumeEntitiesIfNeeded(db);
  // books.author：作者署名，老库在此自动补列。
  ensureColumn(db, 'books', 'author', 'TEXT');
  ensureColumn(db, 'books', 'rollup_summary', 'TEXT');
  ensureColumn(db, 'books', 'rollup_meta', 'TEXT');
  // chapter_revisions.note：版本备注（可空，≤50 字），老库在此自动补列，既有数据 note 为 NULL。
  ensureColumn(db, 'chapter_revisions', 'note', 'TEXT');
  ensureSearchFtsSchema(db);
}

/**
 * 打开（或复用）数据库连接，并保证 schema 已就绪。
 * 重复调用且路径一致时返回同一个连接；路径变化时先关闭旧连接。
 * @param {string | { path?: string, filePath?: string, file?: string, dbPath?: string }} [filePath]
 *  数据库文件路径；传 ':memory:' 可得到内存库（测试用）。
 * @returns {import('better-sqlite3').Database}
 */
export function initDb(filePath) {
  const target = resolvePath(filePath);

  if (connection && connection.open && connectionPath === target) {
    migrate(connection);
    return connection;
  }
  if (connection) {
    closeDb();
  }

  if (target !== MEMORY) {
    mkdirSync(dirname(target), { recursive: true });
  }

  const db = new BetterSqlite3(target);
  applyPragmas(db);
  migrate(db);

  connection = db;
  connectionPath = target;
  return db;
}

/**
 * 获取当前连接。
 * 未初始化时抛出清晰错误，提示调用方先执行 initDb()。
 * @returns {import('better-sqlite3').Database}
 */
export function getDb() {
  if (!connection || !connection.open) {
    throw new Error(
      '数据库尚未初始化：请先调用 initDb(path) 打开连接，再使用 getDb()。',
    );
  }
  return connection;
}

/**
 * 关闭连接并清空单例。重复调用是安全的。
 * @returns {void}
 */
export function closeDb() {
  const db = connection;
  connection = null;
  connectionPath = null;
  if (db && db.open) {
    try {
      db.close();
    } catch {
      // 关闭失败（例如仍有未完成语句）不应让调用方崩溃。
    }
  }
}
