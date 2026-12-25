/**
 * 数据访问层（repository）：对 SQLite 六张表做最小可用的 CRUD 封装。
 *
 * 设计要点：
 *   1. 连接惰性获取：模块顶层**不**调用 getDb()，因为导入本模块时数据库可能尚未
 *      initDb()，顶层取连接会抛错。所有函数内部才调用 getDb()，因此 stmt 也只能
 *      在函数内 prepare（或按 db 实例做惰性缓存），不能写成模块级常量。
 *   2. 全部使用 better-sqlite3 的 prepare + 参数化（? 占位符），SQL 中出现的值一律
 *      走参数绑定；动态部分（如 UPDATE 的 SET 子句）只拼接「白名单列名」，绝不拼接值。
 *   3. 行对象统一转 camelCase 后返回：book_id→bookId、outline_id→outlineId、
 *      word_count→wordCount、elapsed_ms→elapsedMs、created_at→createdAt、
 *      updated_at→updatedAt、chapter_id→chapterId。写入方向则做反向映射。
 *   4. 时间戳统一由 SQLite 的 datetime('now') 生成（UTC，'YYYY-MM-DD HH:MM:SS'）。
 *   5. 约定：getBook / getChapter / getChapterRevision 查不到时返回 undefined
 *      （即 Statement#get 的原始结果）。
 */

import { randomUUID } from 'node:crypto';
import { getDb } from './db.js';
import { isSameVolumeName, toVolumeValue, volumeMatchKey } from './volume-match.js';
import { listVolumeEntities, syncVolumeEntitiesForBook } from './volume-entity.js';
import { countWords } from './wordcount.js';

/**
 * snake_case → camelCase 的列名映射表。
 * 未列出的列名（id / title / genre / summary / style / content / status / seq /
 * category / kind / prompt / response / source）在两种风格下拼写一致，直接透传。
 * @type {Record<string, string>}
 */
const COLUMN_TO_FIELD = {
  book_id: 'bookId',
  outline_id: 'outlineId',
  chapter_id: 'chapterId',
  from_character_id: 'fromCharacterId',
  to_character_id: 'toCharacterId',
  relation_type: 'relationType',
  time_label: 'timeLabel',
  sort_order: 'sortOrder',
  word_count: 'wordCount',
  volume_id: 'volumeId',
  elapsed_ms: 'elapsedMs',
  created_at: 'createdAt',
  updated_at: 'updatedAt',
  rollup_summary: 'rollupSummary',
  rollup_meta: 'rollupMeta',
  foreshadow_resolved: 'foreshadowResolved',
};

/** camelCase → snake_case 的反向映射（写入方向使用）。 */
const FIELD_TO_COLUMN = Object.fromEntries(
  Object.entries(COLUMN_TO_FIELD).map(([column, field]) => [field, column]),
);

/**
 * 把数据库行对象转成 camelCase 行对象；null/undefined 原样返回。
 * @param {Record<string, unknown> | null | undefined} row
 * @returns {Record<string, unknown> | undefined}
 */
function mapRow(row) {
  if (!row) return undefined;
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [key, value] of Object.entries(row)) {
    const field = COLUMN_TO_FIELD[key] ?? key;
    if (field === 'foreshadowResolved') {
      out[field] = value === 1 || value === true;
      continue;
    }
    out[field] = value;
  }
  return out;
}

/**
 * 批量转换行数组。
 * @param {Array<Record<string, unknown>>} rows
 * @returns {Array<Record<string, unknown>>}
 */
function mapRows(rows) {
  return rows.map((row) => mapRow(row));
}

/**
 * 把 patch 对象的键翻译为列名，并只保留 allowed 白名单内的字段。
 * 返回 [列名数组, 值数组]，顺序一致，供 SET 子句与参数绑定使用。
 * @param {Record<string, unknown>} patch
 * @param {string[]} allowed 允许更新的 camelCase 字段名
 * @returns {{ columns: string[], values: unknown[] }}
 */
function pickColumns(patch, allowed) {
  const columns = [];
  const values = [];
  for (const field of allowed) {
    if (patch && Object.prototype.hasOwnProperty.call(patch, field) && patch[field] !== undefined) {
      columns.push(FIELD_TO_COLUMN[field] ?? field);
      values.push(/** @type {unknown} */ (patch[field]));
    }
  }
  return { columns, values };
}

/**
 * 新建一本书。
 * @param {{ title: string, genre?: string|null, summary?: string|null, style?: string|null,
 *   author?: string|null }} input
 * @returns {Record<string, unknown>} 新建的 camelCase book 行
 */
export function createBook({ title, genre = null, summary = null, style = null, author = null }) {
  const db = getDb();
  const info = db
    .prepare(
      `INSERT INTO books (title, genre, summary, style, author, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
    )
    .run(title, genre, summary, style, author);
  const row = db.prepare('SELECT * FROM books WHERE id = ?').get(info.lastInsertRowid);
  return mapRow(row);
}

/** 书架排序白名单（顺序即前端选项顺序）。 */
export const BOOK_SORTS = ['updated', 'created', 'title', 'words'];

/** 默认排序：最近编辑。 */
export const DEFAULT_BOOK_SORT = 'updated';

/**
 * 排序键 → ORDER BY 片段。
 * 这些是模块内固定常量（白名单），因此可以安全地拼进 SQL；
 * 用户传入的字符串只用于查表，绝不直接拼接。
 * @type {Record<string, string>}
 */
const BOOK_SORT_ORDER_BY = {
  updated: 'lastEditedAt DESC, b.id DESC',
  created: 'b.created_at DESC, b.id DESC',
  title: 'b.title COLLATE NOCASE ASC, b.id ASC',
  words: 'wordCount DESC, b.id ASC',
};

/**
 * 列出全部书籍，支持排序。
 *
 * 在 books 原有字段全部保留的前提下，额外聚合四个计算字段：
 *   - chapterCount：该书的章节总数；
 *   - doneChapterCount：status = 'final' 的章节数；
 *   - wordCount：全部章节 word_count 之和（无章节时为 0）；
 *   - lastEditedAt：章节 updated_at 的最大值，无章节时回落到书的 b.updated_at。
 * 用 LEFT JOIN + COUNT/SUM/MAX 聚合，无章节的书数值列都是 0（COALESCE 兜底）。
 * 别名直接取 camelCase，mapRow 对未在映射表中的键原样透传。
 *
 * @param {{ sort?: 'updated'|'created'|'title'|'words' }} [options] 不传默认 'updated'
 * @returns {Array<{ chapterCount: number, doneChapterCount: number, wordCount: number,
 *   lastEditedAt: string|null } & Record<string, unknown>>}
 * @throws {Error} sort 不在白名单内时抛出（路由层会先校验并返回 400）
 */
export function listBooks({ sort } = {}) {
  const key = sort === undefined || sort === null ? DEFAULT_BOOK_SORT : String(sort);
  const orderBy = Object.prototype.hasOwnProperty.call(BOOK_SORT_ORDER_BY, key)
    ? BOOK_SORT_ORDER_BY[key]
    : null;
  if (orderBy === null) {
    throw new Error(`非法的排序方式：${key}（仅允许 ${BOOK_SORTS.join(' / ')}）`);
  }

  const db = getDb();
  const rows = /** @type {Array<Record<string, unknown>>} */ (
    db
      .prepare(
        `SELECT b.*,
                COUNT(c.id) AS chapterCount,
                COALESCE(SUM(CASE WHEN c.status = 'final' THEN 1 ELSE 0 END), 0) AS doneChapterCount,
                COALESCE(SUM(c.word_count), 0) AS wordCount,
                COALESCE(MAX(c.updated_at), b.updated_at) AS lastEditedAt
           FROM books b
           LEFT JOIN chapters c ON c.book_id = b.id
          GROUP BY b.id
          ORDER BY ${orderBy}`,
      )
      .all()
  );
  return rows.map((row) => {
    /** @type {Record<string, unknown>} */
    const mapped = mapRow(row) ?? {};
    const lastEditedAt = mapped.lastEditedAt;
    return {
      ...mapped,
      chapterCount: Number(mapped.chapterCount ?? 0),
      doneChapterCount: Number(mapped.doneChapterCount ?? 0),
      wordCount: Number(mapped.wordCount ?? 0),
      lastEditedAt: typeof lastEditedAt === 'string' ? lastEditedAt : null,
    };
  });
}

/**
 * 按 id 取单本书。
 * @param {number} id
 * @returns {Record<string, unknown> | undefined} 不存在时返回 undefined
 */
export function getBook(id) {
  const db = getDb();
  return mapRow(db.prepare('SELECT * FROM books WHERE id = ?').get(id));
}

/**
 * 整书导出所需的聚合数据：书籍 + 章节（工作台显示顺序）+ 章数 + 总字数。
 *
 * 顺序口径与工作台一致（listChapters 的 seq ASC, id ASC）；
 * wordCount 用 countWords 累加正文，与统计页 / 单章导出同口径。
 *
 * @param {number} bookId
 * `volumes` 与 `GET /api/books/[id]/volumes` 同源（listVolumes → 同步后的卷实体行，
 * 含 title / matchKey / summary），供 EPUB 卷扉页取卷简介。
 *
 * @returns {{ book: Record<string, unknown>, chapters: Array<Record<string, unknown>>,
 *   chapterCount: number, wordCount: number,
 *   outlines: Array<Record<string, unknown>>, bible: Array<Record<string, unknown>>,
 *   volumes: Array<Record<string, unknown>> } | undefined}
 *   查不到书时返回 undefined
 */
export function getBookExport(bookId) {
  const book = getBook(bookId);
  if (book === undefined) return undefined;
  const chapters = listChapters(bookId);
  let wordCount = 0;
  for (const chapter of chapters) {
    wordCount += countWords(chapter.content);
  }
  return {
    book,
    chapters,
    chapterCount: chapters.length,
    wordCount,
    outlines: listOutlines(bookId),
    bible: listBible(bookId),
    volumes: listVolumes(bookId),
  };
}

/**
 * 局部更新一本书：只更新 patch 中出现的 title/genre/summary/style/author，
 * 并始终刷新 updated_at = datetime('now')。
 * @param {number} id
 * @param {{ title?: string, genre?: string|null, summary?: string|null, style?: string|null,
 *   author?: string|null, rollupSummary?: string|null, rollupMeta?: string|null }} patch
 * @returns {Record<string, unknown> | undefined} 更新后的 camelCase 行
 */
export function updateBook(id, patch) {
  const db = getDb();
  const { columns, values } = pickColumns(patch ?? {}, [
    'title',
    'genre',
    'summary',
    'style',
    'author',
    'rollupSummary',
    'rollupMeta',
  ]);
  // 动态部分只有列名（来自固定白名单），值仍是占位符绑定。
  const assignments = columns.map((column) => `${column} = ?`);
  assignments.push("updated_at = datetime('now')");
  db.prepare(`UPDATE books SET ${assignments.join(', ')} WHERE id = ?`).run(...values, id);
  return mapRow(db.prepare('SELECT * FROM books WHERE id = ?').get(id));
}

/**
 * 列出某本书的全部设定集条目（按 id 升序）。
 * @param {number} bookId
 * @returns {Array<Record<string, unknown>>}
 */
export function listBible(bookId) {
  const db = getDb();
  return mapRows(
    db.prepare('SELECT * FROM bible WHERE book_id = ? ORDER BY id ASC').all(bookId),
  );
}

/**
 * 新增一条设定集条目。
 *
 * 别名落库前的序列化：数组 → JSON 数组字符串（如 '["小李子","阿李"]'），
 * 已是字符串则原样保存，null / 其它值 → null。
 * @param {unknown} value
 * @returns {string | null}
 */
function aliasesToColumn(value) {
  if (Array.isArray(value)) return JSON.stringify(value);
  if (typeof value === 'string') return value;
  return null;
}

/**
 * 新增一条设定集条目。
 *
 * 签名说明：采用**单个对象参数**（{ bookId, category, title, content, aliases }），
 * 与 createBook / createChapter / logLlm 保持一致，避免位置参数顺序出错。
 * aliases 传数组时先 JSON.stringify 再落库（读出不解析）。
 * @param {{ bookId: number, category?: string|null, title?: string|null,
 *   content?: string|null, aliases?: string[]|string|null }} input
 * @returns {Record<string, unknown>} 新增的 camelCase 行
 */
export function addBible({ bookId, category = null, title = null, content = null, aliases = null }) {
  const db = getDb();
  const info = db
    .prepare(
      'INSERT INTO bible (book_id, category, title, content, aliases) VALUES (?, ?, ?, ?, ?)',
    )
    .run(bookId, category, title, content, aliasesToColumn(aliases));
  return mapRow(db.prepare('SELECT * FROM bible WHERE id = ?').get(info.lastInsertRowid));
}

/**
 * 按 id 读取一条设定集条目。
 * @param {number} id
 * @returns {Record<string, unknown> | undefined} camelCase 行；不存在时为 undefined
 */
export function getBible(id) {
  const db = getDb();
  const row = db.prepare('SELECT * FROM bible WHERE id = ?').get(id);
  return row === undefined ? undefined : mapRow(row);
}

/**
 * 部分更新一条设定集条目：只更新传入（非 undefined）的字段。
 * aliases 传数组时先 JSON.stringify 再落库，传字符串则原样写入（读出不解析）。
 * @param {number} id
 * @param {{ category?: string, title?: string, content?: string,
 *   aliases?: string[] | string | null }} patch
 * @returns {Record<string, unknown> | null} 更新后的行；id 不存在时为 null
 */
export function updateBible(id, patch = {}) {
  const db = getDb();
  const assignments = [];
  const params = [];
  for (const field of ['category', 'title', 'content', 'aliases', 'foreshadowResolved']) {
    if (patch[field] !== undefined) {
      const column = FIELD_TO_COLUMN[field] ?? field;
      assignments.push(`${column} = ?`);
      if (field === 'aliases') {
        params.push(aliasesToColumn(patch[field]));
      } else if (field === 'foreshadowResolved') {
        params.push(patch[field] === true || patch[field] === 1 ? 1 : 0);
      } else {
        params.push(patch[field]);
      }
    }
  }
  if (assignments.length === 0) return null;
  params.push(id);
  db.prepare(`UPDATE bible SET ${assignments.join(', ')} WHERE id = ?`).run(...params);
  const row = db.prepare('SELECT * FROM bible WHERE id = ?').get(id);
  return row === undefined ? null : mapRow(row);
}

/**
 * 删除一条设定集条目。
 * @param {number} id
 * @returns {number} 被删除的行数（0 表示该 id 不存在）
 */
export function deleteBible(id) {
  const db = getDb();
  return db.prepare('DELETE FROM bible WHERE id = ?').run(id).changes;
}

/* ------------------------------------------------------------------ *
 * 人物卡（characters）
 * ------------------------------------------------------------------ */

/** 人物状态白名单（顺序即前端选项顺序）。 */
export const CHARACTER_STATUSES = ['active', 'archived'];

/** 默认人物状态。 */
export const DEFAULT_CHARACTER_STATUS = 'active';

/**
 * 校验并归一人物名称：必须是字符串且 trim 后非空，否则抛错（调用方无需再判空）。
 * 抛错信息可诊断，且抛错发生在任何 SQL 之前，因此不会写入脏行。
 * @param {unknown} value
 * @returns {string} trim 后的名称
 * @throws {Error} 非字符串 / 空白字符串时抛出
 */
function requireCharacterName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (name === '') {
    throw new Error('人物名称不能为空：name 必填，且 trim 后不能是空白字符串');
  }
  return name;
}

/**
 * 校验人物状态是否合法。
 * @param {unknown} value
 * @returns {string} 合法状态原样返回
 * @throws {Error} 不在白名单内时抛出
 */
function requireCharacterStatus(value) {
  if (typeof value !== 'string' || !CHARACTER_STATUSES.includes(value)) {
    throw new Error(
      `非法的人物状态：${String(value)}（仅允许 ${CHARACTER_STATUSES.join(' / ')}）`,
    );
  }
  return value;
}

/**
 * 可选文本归一：字符串 → trim 后为空则 null；非字符串一律 null。
 * aliases 为「逗号分隔文本」，落库前只做首尾空白清理，不改写内部分隔符。
 * @param {unknown} value
 * @returns {string | null}
 */
function optionalText(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * 列出某本书的全部人物卡（按 id 升序）。
 * @param {number} bookId
 * @returns {Array<Record<string, unknown>>} camelCase 行（id / bookId / name / aliases /
 *   role / description / status / createdAt / updatedAt）
 */
export function listCharacters(bookId) {
  const db = getDb();
  return mapRows(
    db.prepare('SELECT * FROM characters WHERE book_id = ? ORDER BY id ASC').all(bookId),
  );
}

/**
 * 按 id 取单个人物卡。
 * @param {number} id
 * @returns {Record<string, unknown> | undefined} 不存在时返回 undefined
 */
export function getCharacter(id) {
  const db = getDb();
  return mapRow(db.prepare('SELECT * FROM characters WHERE id = ?').get(id));
}

/**
 * 为某本书新建一个人物卡。
 *
 * name 必填（trim 后非空），否则抛错且不写库；
 * status 缺省为 'active'，传入非法值同样抛错；
 * aliases / role / description 为可空文本（字符串 trim 后为空即 null）。
 * created_at / updated_at 用 datetime('now')。
 *
 * @param {number} bookId 所属书籍 id
 * @param {{ name: string, aliases?: string|null, role?: string|null,
 *   description?: string|null, status?: string|null }} input
 * @returns {Record<string, unknown>} 新建的 camelCase 行
 * @throws {Error} name 空白 / status 非法时抛出（不写库）
 */
export function createCharacter(bookId, input) {
  const data = input !== null && typeof input === 'object' ? input : {};
  const name = requireCharacterName(/** @type {Record<string, unknown>} */ (data).name);
  const rawStatus = /** @type {Record<string, unknown>} */ (data).status;
  const status =
    rawStatus === undefined || rawStatus === null
      ? DEFAULT_CHARACTER_STATUS
      : requireCharacterStatus(rawStatus);
  const aliases = optionalText(/** @type {Record<string, unknown>} */ (data).aliases);
  const role = optionalText(/** @type {Record<string, unknown>} */ (data).role);
  const description = optionalText(/** @type {Record<string, unknown>} */ (data).description);

  const db = getDb();
  const info = db
    .prepare(
      `INSERT INTO characters
         (book_id, name, aliases, role, description, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
    )
    .run(bookId, name, aliases, role, description, status);
  return mapRow(db.prepare('SELECT * FROM characters WHERE id = ?').get(info.lastInsertRowid));
}

/**
 * 局部更新一个人物卡：只更新 patch 中出现的
 * name / aliases / role / description / status，并始终刷新 updated_at。
 *
 * name 传了就必须 trim 后非空（否则抛错且不落库）；status 传了必须合法。
 * 全部校验都在 SQL 之前完成，因此非法入参不会产生部分写入。
 *
 * @param {number} id 人物卡 id
 * @param {{ name?: string, aliases?: string|null, role?: string|null,
 *   description?: string|null, status?: string|null }} patch
 * @returns {Record<string, unknown> | undefined} 更新后的 camelCase 行；
 *   id 不存在时返回 undefined
 * @throws {Error} name 空白 / status 非法时抛出（不写库）
 */
export function updateCharacter(id, patch = {}) {
  const data = patch !== null && typeof patch === 'object' ? patch : {};
  const record = /** @type {Record<string, unknown>} */ (data);

  /** @type {Record<string, unknown>} */
  const normalized = {};
  if (record.name !== undefined) {
    normalized.name = requireCharacterName(record.name);
  }
  if (record.aliases !== undefined) {
    normalized.aliases = optionalText(record.aliases);
  }
  if (record.role !== undefined) {
    normalized.role = optionalText(record.role);
  }
  if (record.description !== undefined) {
    normalized.description = optionalText(record.description);
  }
  if (record.status !== undefined) {
    normalized.status = requireCharacterStatus(record.status);
  }

  const db = getDb();
  const { columns, values } = pickColumns(normalized, [
    'name',
    'aliases',
    'role',
    'description',
    'status',
  ]);
  if (columns.length === 0) {
    // 没有需要更新的字段：不刷新 updated_at，直接回读当前行（不存在则 undefined）。
    return mapRow(db.prepare('SELECT * FROM characters WHERE id = ?').get(id));
  }
  const assignments = columns.map((column) => `${column} = ?`);
  assignments.push("updated_at = datetime('now')");
  db.prepare(`UPDATE characters SET ${assignments.join(', ')} WHERE id = ?`).run(...values, id);
  return mapRow(db.prepare('SELECT * FROM characters WHERE id = ?').get(id));
}

/**
 * 删除一个人物卡。
 * @param {number} id
 * @returns {number} 被删除的行数（0 表示该 id 不存在）
 */
export function deleteCharacter(id) {
  const db = getDb();
  return db.prepare('DELETE FROM characters WHERE id = ?').run(id).changes;
}

/* ------------------------------------------------------------------ *
 * 人物关系（character_relations）
 * ------------------------------------------------------------------ */

/**
 * 校验并归一关系类型：必须是字符串且 trim 后非空，否则抛错。
 * 抛错发生在任何 SQL 之前，因此非法入参不会写入脏行。
 * @param {unknown} value
 * @returns {string} trim 后的关系类型
 * @throws {Error} 非字符串 / 空白字符串时抛出
 */
function requireRelationType(value) {
  const relationType = typeof value === 'string' ? value.trim() : '';
  if (relationType === '') {
    throw new Error('关系类型不能为空：relationType 必填，且 trim 后不能是空白字符串');
  }
  return relationType;
}

/**
 * 把人物 id 归一为正整数。
 * @param {unknown} value
 * @param {string} role 诊断用（'from' / 'to'）
 * @returns {number}
 * @throws {Error} 非整数 / 非正数时抛出
 */
function requireCharacterId(value, role) {
  const id = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(id) || !Number.isInteger(id) || id <= 0) {
    throw new Error(`${role} 端人物 id 非法：${String(value)}（必须是正整数）`);
  }
  return id;
}

/**
 * 校验人物存在且属于指定书，返回其 id。
 * @param {import('better-sqlite3').Database} db
 * @param {number} characterId
 * @param {number} bookId
 * @param {string} role 诊断用（'from' / 'to'）
 * @returns {number}
 * @throws {Error} 人物不存在 / 不属于该书时抛出
 */
function requireCharacterInBook(db, characterId, bookId, role) {
  const row = /** @type {{ book_id?: unknown } | undefined} */ (
    db.prepare('SELECT book_id FROM characters WHERE id = ?').get(characterId)
  );
  if (row === undefined) {
    throw new Error(`${role} 端人物不存在：id=${characterId}`);
  }
  if (Number(row.book_id) !== Number(bookId)) {
    throw new Error(
      `${role} 端人物不属于本书：id=${characterId} 的 book_id=${String(row.book_id)}，与 book_id=${bookId} 不一致`,
    );
  }
  return characterId;
}

/**
 * 列出某本书的全部人物关系（按 id 升序）。
 * @param {number} bookId
 * @returns {Array<Record<string, unknown>>} camelCase 行（id / bookId / fromCharacterId /
 *   toCharacterId / relationType / description / createdAt / updatedAt）
 */
export function listCharacterRelations(bookId) {
  const db = getDb();
  return mapRows(
    db
      .prepare('SELECT * FROM character_relations WHERE book_id = ? ORDER BY id ASC')
      .all(bookId),
  );
}

/**
 * 按 id 取单条人物关系。
 * @param {number} id
 * @returns {Record<string, unknown> | undefined} 不存在时返回 undefined
 */
export function getCharacterRelation(id) {
  const db = getDb();
  return mapRow(db.prepare('SELECT * FROM character_relations WHERE id = ?').get(id));
}

/**
 * 为某本书新建一条人物关系（有向边 from → to）。
 *
 * 校验（全部在 SQL 之前完成，任一失败都不写库）：
 *   - relation_type 必填，trim 后非空；
 *   - from / to 必须是正整数 id，且都存在于 characters 表、都属于 bookId 这本书；
 *   - from 不能等于 to（自指关系非法）。
 *
 * @param {number} bookId 所属书籍 id
 * @param {{ fromCharacterId: number, toCharacterId: number, relationType: string,
 *   description?: string|null }} input
 * @returns {Record<string, unknown>} 新建的 camelCase 行
 * @throws {Error} 校验失败时抛出（不写库）
 */
export function createCharacterRelation(bookId, input) {
  const data = /** @type {Record<string, unknown>} */ (
    input !== null && typeof input === 'object' ? input : {}
  );
  const relationType = requireRelationType(data.relationType);
  const fromCharacterId = requireCharacterId(data.fromCharacterId, 'from');
  const toCharacterId = requireCharacterId(data.toCharacterId, 'to');

  const db = getDb();
  if (db.prepare('SELECT id FROM books WHERE id = ?').get(bookId) === undefined) {
    throw new Error(`书籍不存在：id=${String(bookId)}`);
  }
  requireCharacterInBook(db, fromCharacterId, bookId, 'from');
  requireCharacterInBook(db, toCharacterId, bookId, 'to');
  if (fromCharacterId === toCharacterId) {
    throw new Error('人物关系的两端不能是同一个人物：from 与 to 不能相同');
  }

  const description = optionalText(data.description);
  const info = db
    .prepare(
      `INSERT INTO character_relations
         (book_id, from_character_id, to_character_id, relation_type, description,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
    )
    .run(bookId, fromCharacterId, toCharacterId, relationType, description);
  return mapRow(
    db.prepare('SELECT * FROM character_relations WHERE id = ?').get(info.lastInsertRowid),
  );
}

/**
 * 局部更新一条人物关系：**只**更新 patch 中出现的 relationType / description，
 * 并始终刷新 updated_at。
 *
 * relationType 传了就必须 trim 后非空（否则抛错且不落库）；
 * description 传空串 / null 表示清空（落库为 null）；
 * 两端人物（from / to）与 bookId 不可通过 PATCH 修改，其它字段一律忽略。
 *
 * @param {number} id 人物关系 id
 * @param {{ relationType?: string, description?: string|null }} patch
 * @returns {Record<string, unknown> | undefined} 更新后的 camelCase 行；
 *   id 不存在时返回 undefined
 * @throws {Error} relationType 空白时抛出（不写库）
 */
export function updateCharacterRelation(id, patch = {}) {
  const data = /** @type {Record<string, unknown>} */ (
    patch !== null && typeof patch === 'object' ? patch : {}
  );

  /** @type {Record<string, unknown>} */
  const normalized = {};
  if (data.relationType !== undefined) {
    normalized.relationType = requireRelationType(data.relationType);
  }
  if (data.description !== undefined) {
    normalized.description = optionalText(data.description);
  }

  const db = getDb();
  const { columns, values } = pickColumns(normalized, ['relationType', 'description']);
  if (columns.length === 0) {
    return mapRow(db.prepare('SELECT * FROM character_relations WHERE id = ?').get(id));
  }
  const assignments = columns.map((column) => `${column} = ?`);
  assignments.push("updated_at = datetime('now')");
  db.prepare(`UPDATE character_relations SET ${assignments.join(', ')} WHERE id = ?`).run(
    ...values,
    id,
  );
  return mapRow(db.prepare('SELECT * FROM character_relations WHERE id = ?').get(id));
}

/**
 * 删除一条人物关系。
 * @param {number} id
 * @returns {number} 被删除的行数（0 表示该 id 不存在）
 */
export function deleteCharacterRelation(id) {
  const db = getDb();
  return db.prepare('DELETE FROM character_relations WHERE id = ?').run(id).changes;
}

/**
/* ------------------------------------------------------------------ *
 * 时间线事件（timeline_events）
 * ------------------------------------------------------------------ */

/**
 * 校验并归一事件标题：必须是字符串且 trim 后非空，否则抛错。
 * 抛错发生在任何 SQL 之前，因此非法入参不会写入脏行。
 * @param {unknown} value
 * @returns {string} trim 后的标题
 * @throws {Error} 非字符串 / 空白字符串时抛出
 */
function requireTimelineTitle(value) {
  const title = typeof value === 'string' ? value.trim() : '';
  if (title === '') {
    throw new Error('时间线标题不能为空：title 必填，且 trim 后不能是空白字符串');
  }
  return title;
}

/**
 * 归一排序位：缺省（undefined / null）视为 0；数字整数或整数形态字符串按整数落库。
 * @param {unknown} value
 * @returns {number}
 * @throws {Error} 非整数（小数 / NaN / 布尔 / 非法字符串）时抛出
 */
function requireSortOrder(value) {
  if (value === undefined || value === null) return 0;
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return Number(value.trim());
  throw new Error(`排序值非法：sortOrder 必须是整数，收到 ${String(value)}`);
}

/**
 * 归一并校验章节关联：null / 空串表示解除关联（返回 null）；
 * 其它值必须是正整数 id，且该章节存在于 chapters 表、属于同一本书。
 * 校验失败一律抛错且不写库。
 * @param {import('better-sqlite3').Database} db
 * @param {unknown} value
 * @param {number} bookId
 * @returns {number | null} 合法章节 id 或 null（解除关联）
 * @throws {Error} 非法 id / 章节不存在 / 章节不属于本书时抛出
 */
function requireChapterInBook(db, value, bookId) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw new Error(`chapterId 非法：${String(value)}（必须是正整数，或 null 表示解除关联）`);
  }
  const chapterId = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(chapterId) || !Number.isInteger(chapterId) || chapterId <= 0) {
    throw new Error(`chapterId 非法：${String(value)}（必须是正整数，或 null 表示解除关联）`);
  }
  const row = /** @type {{ book_id?: unknown } | undefined} */ (
    db.prepare('SELECT book_id FROM chapters WHERE id = ?').get(chapterId)
  );
  if (row === undefined) {
    throw new Error(`chapterId 指向的章节不存在：id=${chapterId}`);
  }
  if (Number(row.book_id) !== Number(bookId)) {
    throw new Error(
      `chapterId 指向的章节不属于本书：id=${chapterId} 的 book_id=${String(row.book_id)}，与 book_id=${bookId} 不一致`,
    );
  }
  return chapterId;
}

/**
 * 列出某本书的全部时间线事件：sort_order 升序，同值再按 id 升序。
 * @param {number} bookId
 * @returns {Array<Record<string, unknown>>} camelCase 行（id / bookId / title / timeLabel /
 *   description / sortOrder / chapterId / createdAt / updatedAt）
 */
export function listTimelineEvents(bookId) {
  const db = getDb();
  return mapRows(
    db
      .prepare('SELECT * FROM timeline_events WHERE book_id = ? ORDER BY sort_order ASC, id ASC')
      .all(bookId),
  );
}

/**
 * 按 id 取单条时间线事件。
 * @param {number} id
 * @returns {Record<string, unknown> | undefined} 不存在时返回 undefined
 */
export function getTimelineEvent(id) {
  const db = getDb();
  return mapRow(db.prepare('SELECT * FROM timeline_events WHERE id = ?').get(id));
}

/**
 * 为某本书新建一条时间线事件。
 *
 * 校验（全部在 SQL 之前完成，任一失败都不写库）：
 *   - title 必填，trim 后非空；
 *   - sortOrder 必须是整数，缺省 0；
 *   - chapterId 传了就必须是正整数、存在且属于同一本书；传 null / 空串表示不关联章节。
 *
 * @param {number} bookId 所属书籍 id
 * @param {{ title: string, timeLabel?: string|null, description?: string|null,
 *   sortOrder?: number, chapterId?: number|null }} input
 * @returns {Record<string, unknown>} 新建的 camelCase 行
 * @throws {Error} 校验失败 / 书不存在时抛出（不写库）
 */
export function createTimelineEvent(bookId, input) {
  const data = /** @type {Record<string, unknown>} */ (
    input !== null && typeof input === 'object' ? input : {}
  );
  const title = requireTimelineTitle(data.title);
  const sortOrder = requireSortOrder(data.sortOrder);
  const timeLabel = optionalText(data.timeLabel);
  const description = optionalText(data.description);

  const db = getDb();
  if (db.prepare('SELECT id FROM books WHERE id = ?').get(bookId) === undefined) {
    throw new Error(`书籍不存在：id=${String(bookId)}`);
  }
  const chapterId = requireChapterInBook(db, data.chapterId, bookId);

  const info = db
    .prepare(
      `INSERT INTO timeline_events
         (book_id, title, time_label, description, sort_order, chapter_id,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
    )
    .run(bookId, title, timeLabel, description, sortOrder, chapterId);
  return mapRow(
    db.prepare('SELECT * FROM timeline_events WHERE id = ?').get(info.lastInsertRowid),
  );
}

/**
 * 局部更新一条时间线事件：**只**更新 patch 中出现的
 * title / timeLabel / description / sortOrder / chapterId，并始终刷新 updated_at。
 *
 * title 传了就必须 trim 后非空；sortOrder 传了就必须是整数；
 * chapterId 传 null 表示解除章节关联，传其它值必须是本书的章节；
 * bookId 不可通过 PATCH 修改，其它字段一律忽略。
 *
 * @param {number} id 事件 id
 * @param {{ title?: string, timeLabel?: string|null, description?: string|null,
 *   sortOrder?: number, chapterId?: number|null }} patch
 * @returns {Record<string, unknown> | undefined} 更新后的 camelCase 行；
 *   id 不存在时返回 undefined
 * @throws {Error} 入参非法（title 空白 / sortOrder 非整数 / 章节不存在或跨书）时抛出（不写库）
 */
export function updateTimelineEvent(id, patch = {}) {
  const data = /** @type {Record<string, unknown>} */ (
    patch !== null && typeof patch === 'object' ? patch : {}
  );
  const db = getDb();
  const current = /** @type {{ book_id?: unknown } | undefined} */ (
    db.prepare('SELECT book_id FROM timeline_events WHERE id = ?').get(id)
  );
  if (current === undefined) return undefined;
  const bookId = Number(current.book_id);

  /** @type {Record<string, unknown>} */
  const normalized = {};
  if (data.title !== undefined) normalized.title = requireTimelineTitle(data.title);
  if (data.timeLabel !== undefined) normalized.timeLabel = optionalText(data.timeLabel);
  if (data.description !== undefined) normalized.description = optionalText(data.description);
  if (data.sortOrder !== undefined) normalized.sortOrder = requireSortOrder(data.sortOrder);
  if (data.chapterId !== undefined) {
    normalized.chapterId = requireChapterInBook(db, data.chapterId, bookId);
  }

  const { columns, values } = pickColumns(normalized, [
    'title',
    'timeLabel',
    'description',
    'sortOrder',
    'chapterId',
  ]);
  if (columns.length === 0) {
    return mapRow(db.prepare('SELECT * FROM timeline_events WHERE id = ?').get(id));
  }
  const assignments = columns.map((column) => `${column} = ?`);
  assignments.push("updated_at = datetime('now')");
  db.prepare(`UPDATE timeline_events SET ${assignments.join(', ')} WHERE id = ?`).run(
    ...values,
    id,
  );
  return mapRow(db.prepare('SELECT * FROM timeline_events WHERE id = ?').get(id));
}

/**
 * 删除一条时间线事件。
 * @param {number} id
 * @returns {number} 被删除的行数（0 表示该 id 不存在）
 */
export function deleteTimelineEvent(id) {
  const db = getDb();
  return db.prepare('DELETE FROM timeline_events WHERE id = ?').run(id).changes;
}

/**
 * 整体替换某本书的大纲（覆盖语义 + 保留已有行 id，避免 chapters.outline_id 悬空）。
 *
 * 逐条处理入参，命中已有行则 UPDATE、否则 INSERT：
 *   - 入参 item.id 是正整数、且该 id 确实属于当前 bookId（存在于 outlines 表）→
 *     UPDATE 该行的 seq / title / summary；status 仅在入参**显式提供**
 *     （item.status !== undefined）时才更新，未提供则保留数据库里的旧值。
 *   - 其余情况（无 id、id 非正整数、id 不存在、id 属于别的书）一律 INSERT 新行，
 *     **绝不会**改到其它书的行；新增行 status 缺省为 null。
 *   - 覆盖语义保持：本次入参未出现的本书 outlines 记录会被 DELETE。
 * 全部操作在同一个 db.transaction 内完成，任何异常整体回滚。
 * SQL 中出现的值一律用 ? 绑定（含 DELETE ... IN (...) 的占位符）。
 *
 * @param {number} bookId
 * @param {Array<{ id?: number|null, seq?: number|null, title?: string|null,
 *   summary?: string|null, status?: string|null }>} outlines
 * @param {{ syncChapterTitles?: boolean, syncedChapters?: number }} [options]
 *   syncChapterTitles 默认 false；为 true 时，本次「按 id 原地更新」且标题确实变化的条目
 *   会同步把 chapters 表里 (book_id, outline_id) 匹配的章节标题改成新标题（同一事务内）。
 *   受影响章节行数会写回 options.syncedChapters 供调用方读取。
 * @returns {Array<Record<string, unknown>>} 落库后的该书大纲（seq ASC, id ASC，id 为真实 id）
 * @throws {Error} 事务体内部异常时抛出，且不会留下部分写入
 */
export function replaceOutlines(bookId, outlines = [], options = {}) {
  const db = getDb();
  const list = Array.isArray(outlines) ? outlines : [];
  // 只有严格布尔 true 才同步；缺省 / false / 字符串等一律不同步（向后兼容）。
  const opts = options !== null && typeof options === 'object' ? options : {};
  const syncChapterTitles = opts.syncChapterTitles === true;

  const insert = db.prepare(
    'INSERT INTO outlines (book_id, seq, title, summary, status) VALUES (?, ?, ?, ?, ?)',
  );
  const updateKeepStatus = db.prepare(
    'UPDATE outlines SET seq = ?, title = ?, summary = ? WHERE id = ? AND book_id = ?',
  );
  const updateWithStatus = db.prepare(
    'UPDATE outlines SET seq = ?, title = ?, summary = ?, status = ? WHERE id = ? AND book_id = ?',
  );
  // 关联章节标题同步：book_id + outline_id 双条件，绝不跨书误改；只改 title 一列，
  // 同时 version +1（标题变了，客户端持有的版本号应失效）。
  const syncChapterTitle = db.prepare(
    'UPDATE chapters SET title = ?, version = COALESCE(version, 0) + 1 WHERE book_id = ? AND outline_id = ?',
  );
  // 删除大纲前先解除章关联：book_id + outline_id IN (...) 双条件，绝不跨书；
  // 只把 outline_id 置 NULL，不动 title / content / word_count / updated_at。
  const detachChapters = (doomed) => {
    const placeholders = doomed.map(() => '?').join(', ');
    return db
      .prepare(`UPDATE chapters SET outline_id = NULL WHERE book_id = ? AND outline_id IN (${placeholders})`)
      .run(bookId, ...doomed).changes;
  };

  const replace = db.transaction((items) => {
    // 先取本书现有的 outline id → 旧 title，用于校验归属、计算覆盖删除集合、
    // 以及判断本次更新是否真的改了标题（只改序号/摘要不触发章节同步）。
    const owned = new Map(
      /** @type {Array<{ id: unknown, title: unknown }>} */ (
        db.prepare('SELECT id, title FROM outlines WHERE book_id = ?').all(bookId)
      ).map((row) => [Number(row.id), row.title]),
    );
    /** 本次被复用（UPDATE）的本书 id，剩下的 owned 即需要删除的。 */
    const reused = new Set();
    /** 本事务内被同步更新标题的 chapters 行数。 */
    let syncedChapters = 0;

    for (const item of items) {
      const record = item !== null && typeof item === 'object' ? item : {};
      const rawId = /** @type {Record<string, unknown>} */ (record).id;
      const candidate =
        typeof rawId === 'number' && Number.isInteger(rawId) && rawId > 0 ? rawId : null;
      const targetId = candidate !== null && owned.has(candidate) ? candidate : null;
      const seq = record.seq ?? null;
      const title = record.title ?? null;
      const summary = record.summary ?? null;

      if (targetId !== null) {
        const previousTitle = owned.get(targetId);
        if (record.status !== undefined) {
          updateWithStatus.run(seq, title, summary, record.status ?? null, targetId, bookId);
        } else {
          updateKeepStatus.run(seq, title, summary, targetId, bookId);
        }
        reused.add(targetId);
        // 仅「按 id 原地更新」且标题确实变化的条目联动章节；新增条目不参与同步。
        if (syncChapterTitles && previousTitle !== title) {
          syncedChapters += syncChapterTitle.run(title, bookId, targetId).changes;
        }
      } else {
        insert.run(bookId, seq, title, summary, record.status ?? null);
      }
    }

    const doomed = [...owned.keys()].filter((id) => !reused.has(id));
    /** 本事务内因大纲被删除而解除关联的 chapters 行数。 */
    let detachedChapters = 0;
    if (doomed.length > 0) {
      const placeholders = doomed.map(() => '?').join(', ');
      db.prepare(`DELETE FROM outlines WHERE book_id = ? AND id IN (${placeholders})`).run(
        bookId,
        ...doomed,
      );
      // 大纲行已删除，避免 chapters.outline_id 悬空：同事务内解除本书内的关联。
      detachedChapters = detachChapters(doomed);
    }
    return { syncedChapters, detachedChapters };
  });

  const stats = replace(list);
  const rows = listOutlines(bookId);
  // 统计回传：不改变原有数组返回值，只把计数写进调用方传入的 options 对象。
  opts.syncedChapters = stats.syncedChapters;
  opts.detachedChapters = stats.detachedChapters;
  return rows;
}

/**
 * 列出某本书的大纲，按 seq 升序。
 * @param {number} bookId
 * @returns {Array<Record<string, unknown>>}
 */
export function listOutlines(bookId) {
  const db = getDb();
  return mapRows(
    db.prepare('SELECT * FROM outlines WHERE book_id = ? ORDER BY seq ASC, id ASC').all(bookId),
  );
}

/**
 * 新建一个章节。word_count 默认 0（与表定义一致，调用方也可显式传入）；
 * created_at / updated_at 用 datetime('now')。
 * @param {{ bookId: number, outlineId?: number|null, seq?: number|null, title?: string|null,
 *   content?: string|null, summary?: string|null, status?: string|null,
 *   volume?: string|null, wordCount?: number|null }} input
 * @returns {Record<string, unknown>} 新建的 camelCase 行
 */
export function createChapter({
  bookId,
  outlineId = null,
  seq = null,
  title = null,
  content = null,
  summary = null,
  status = null,
  volume = null,
  wordCount = null,
}) {
  const db = getDb();
  const words = typeof wordCount === 'number' && Number.isFinite(wordCount) ? wordCount : 0;
  const info = db
    .prepare(
      `INSERT INTO chapters
         (book_id, outline_id, seq, title, content, summary, status, volume, word_count,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
    )
    .run(bookId, outlineId, seq, title, content, summary, status, toVolumeValue(volume), words);
  const row = mapRow(db.prepare('SELECT * FROM chapters WHERE id = ?').get(info.lastInsertRowid));
  syncVolumeEntitiesForBook(bookId);
  return row;
}

/**
 * 单事务新建「一本书 + 它的全部章节」（Markdown 导入 / 批量建章复用）。
 *
 * 事务体只调用现有的 createBook + createChapter，不写裸 SQL：
 *   - 章节 seq 按数组顺序 1..N，title/content 原样写入；
 *   - word_count 随 content 一起按 countWords(content) 落库，与统计页 / 导出同口径；
 *   - 任一步失败整笔回滚（不会留下半本书）。
 *
 * @param {{ title: string, genre?: string|null, summary?: string|null, style?: string|null,
 *   chapters?: Array<{ title?: string|null, content?: string|null, summary?: string|null,
 *   status?: string|null }> }} input
 * @returns {{ book: Record<string, unknown>, chapters: Array<Record<string, unknown>> }}
 *   章节按 seq 升序
 */
export function createBookWithChapters({
  title,
  genre = null,
  summary = null,
  style = null,
  chapters = [],
}) {
  const db = getDb();
  const list = Array.isArray(chapters) ? chapters : [];
  const run = db.transaction(() => {
    const book = createBook({ title, genre, summary, style });
    const bookId = Number(book.id);
    /** @type {Array<Record<string, unknown>>} */
    const created = [];
    list.forEach((item, index) => {
      const row = item !== null && typeof item === 'object' ? item : {};
      const content = typeof row.content === 'string' ? row.content : '';
      created.push(
        createChapter({
          bookId,
          seq: index + 1,
          title: typeof row.title === 'string' ? row.title : null,
          content,
          summary: typeof row.summary === 'string' ? row.summary : null,
          status: typeof row.status === 'string' ? row.status : null,
          wordCount: countWords(content),
        }),
      );
    });
    return { book, chapters: created };
  });

  const result = run();
  syncVolumeEntitiesForBook(Number(result.book.id));
  const sorted = [...result.chapters].sort(
    (a, b) => Number(a.seq ?? 0) - Number(b.seq ?? 0) || Number(a.id ?? 0) - Number(b.id ?? 0),
  );
  return { book: result.book, chapters: sorted };
}

/**
 * 列出某本书的章节，按 seq 升序。
 * @param {number} bookId
 * @returns {Array<Record<string, unknown>>}
 */
export function listChapters(bookId) {
  const db = getDb();
  return mapRows(
    db.prepare('SELECT * FROM chapters WHERE book_id = ? ORDER BY seq ASC, id ASC').all(bookId),
  );
}

/**
 * 按 id 取单个章节。
 * @param {number} id
 * @returns {Record<string, unknown> | undefined} 不存在时返回 undefined
 */
export function getChapter(id) {
  const db = getDb();
  return mapRow(db.prepare('SELECT * FROM chapters WHERE id = ?').get(id));
}

/**
 * 局部更新章节：只更新 patch 中出现的
 * outlineId / seq / title / content / summary / status / volume / wordCount，
 * 并始终刷新 updated_at = datetime('now')。
 * 同时 version = COALESCE(version, 0) + 1（乐观锁版本号，返回行里即最新值）。
 * @param {number} id
 * @param {{ outlineId?: number|null, seq?: number|null, title?: string|null,
 *   content?: string|null, summary?: string|null, status?: string|null,
 *   volume?: string|null, wordCount?: number|null }} patch
 * @returns {Record<string, unknown> | undefined} 更新后的 camelCase 行
 */
export function updateChapter(id, patch) {
  const db = getDb();
  const { columns, values } = pickColumns(patch ?? {}, [
    'outlineId',
    'seq',
    'title',
    'content',
    'summary',
    'status',
    'volume',
    'wordCount',
  ]);
  const assignments = columns.map((column) => `${column} = ?`);
  assignments.push("updated_at = datetime('now')");
  // 乐观锁版本号：每次写入 +1（含只改 seq / volume 等元数据的写入）。
  assignments.push('version = COALESCE(version, 0) + 1');
  db.prepare(`UPDATE chapters SET ${assignments.join(', ')} WHERE id = ?`).run(...values, id);
  const row = mapRow(db.prepare('SELECT * FROM chapters WHERE id = ?').get(id));
  if (columns.includes('volume') && row !== undefined && typeof row.bookId === 'number') {
    syncVolumeEntitiesForBook(row.bookId);
    return mapRow(db.prepare('SELECT * FROM chapters WHERE id = ?').get(id));
  }
  return row;
}

/**
 * 带版本号条件的局部更新（乐观锁原子写入）：只有当前 version 等于 expectedVersion 才更新。
 * 用单条 `UPDATE ... WHERE id = ? AND version = ?` 判定，避免「读旧行 → await 解析请求 → 无条件写」
 * 期间被其他页面并发更新后静默覆盖；changes = 0 时回读最新行供调用方返回 409 冲突。
 * @param {number} id
 * @param {{ outlineId?: number|null, seq?: number|null, title?: string|null,
 *   content?: string|null, summary?: string|null, status?: string|null,
 *   volume?: string|null, wordCount?: number|null }} patch
 * @param {number} expectedVersion
 * @returns {{ ok: true, chapter: Record<string, unknown> }
 *   | { ok: false, reason: 'not_found' }
 *   | { ok: false, reason: 'conflict', chapter: Record<string, unknown> }}
 */
export function updateChapterIfVersion(id, patch, expectedVersion) {
  const db = getDb();
  const { columns, values } = pickColumns(patch ?? {}, [
    'outlineId',
    'seq',
    'title',
    'content',
    'summary',
    'status',
    'volume',
    'wordCount',
  ]);
  const assignments = columns.map((column) => `${column} = ?`);
  assignments.push("updated_at = datetime('now')");
  assignments.push('version = COALESCE(version, 0) + 1');
  const result = db
    .prepare(`UPDATE chapters SET ${assignments.join(', ')} WHERE id = ? AND version = ?`)
    .run(...values, id, expectedVersion);
  const row = mapRow(db.prepare('SELECT * FROM chapters WHERE id = ?').get(id));
  if (row === undefined) return { ok: false, reason: 'not_found' };
  if (result.changes === 0) return { ok: false, reason: 'conflict', chapter: row };
  if (columns.includes('volume') && typeof row.bookId === 'number') {
    syncVolumeEntitiesForBook(row.bookId);
    const fresh = mapRow(db.prepare('SELECT * FROM chapters WHERE id = ?').get(id));
    return { ok: true, chapter: fresh ?? row };
  }
  return { ok: true, chapter: row };
}

/**
 * 列出本书的卷实体（与 chapters.volume 双写同步后返回）。
 * @param {number} bookId
 */
export function listVolumes(bookId) {
  return listVolumeEntities(bookId);
}

/**
 * 整书卷重命名：把某本书里「规范化后等于 from」的所有章节改成 to（改名 / 合并 / 清除共用）。
 * 旧卷名比较先走 volume-match 的规范化（剥首尾不可见空白，含全角空格 U+3000、
 * 不间断空格 U+00A0 等），因此库里带首尾空白的历史卷名也能命中；
 * 匹配在 JS 侧做（SQL 的 `volume = ?` 是严格等值，会漏掉这些行），不改动任何未命中的行。
 * 卷归属变更算一次编辑，因此同时刷新 updated_at（沿用 datetime('now') 口径）。
 * @param {number} bookId 书籍 id
 * @param {string} from 原卷名（非字符串或规范化后为空 → 直接返回 0，不改任何行）
 * @param {string|null} to 新卷名（规范化后落库；空串 / 非字符串一律按 null = 清除卷）
 * @returns {number} 被更新的行数（changes）
 */
export function renameVolume(bookId, from, to) {
  const source = volumeMatchKey(from);
  if (source === '') return 0;
  const target = toVolumeValue(to);
  const db = getDb();
  const rows = db
    .prepare('SELECT id, volume FROM chapters WHERE book_id = ? AND volume IS NOT NULL')
    .all(bookId);
  const ids = [];
  for (const row of rows) {
    if (isSameVolumeName(row.volume, source)) ids.push(Number(row.id));
  }
  if (ids.length === 0) return 0;
  const statement = db.prepare(
    "UPDATE chapters SET volume = ?, updated_at = datetime('now'), version = COALESCE(version, 0) + 1 WHERE id = ? AND book_id = ?",
  );
  const updateAll = db.transaction((chapterIds) => {
    let changes = 0;
    for (const chapterId of chapterIds) {
      changes += statement.run(target, chapterId, bookId).changes;
    }
    return changes;
  });
  const changes = updateAll(ids);
  if (changes > 0) syncVolumeEntitiesForBook(bookId);
  return changes;
}

/**
 * 批量设置若干章节的卷归属：逐条 UPDATE，只统计真正被改到的行数。
 * 不属于 bookId 的 id、以及不存在的 id 会被 SQL 的 WHERE 条件自然跳过（不报错）。
 * 卷归属变更算一次编辑，因此同时刷新 updated_at（沿用 datetime('now') 口径）。
 * @param {number} bookId 书籍 id
 * @param {Array<number>} chapterIds 章节 id 列表（非数组或空数组 → 直接返回 0）
 * @param {string|null} volume 目标卷名（走 volume-match 规范化；空串 / 非字符串一律按 null = 清除卷）
 * @returns {number} 实际更新的条数（changes > 0 的条目数）
 */
export function setChaptersVolume(bookId, chapterIds, volume) {
  if (!Array.isArray(chapterIds)) return 0;
  if (chapterIds.length === 0) return 0;
  const target = toVolumeValue(volume);
  const db = getDb();
  const statement = db.prepare(
    "UPDATE chapters SET volume = ?, updated_at = datetime('now'), version = COALESCE(version, 0) + 1 WHERE id = ? AND book_id = ?",
  );
  const updateOne = db.transaction((chapterId) => statement.run(target, chapterId, bookId).changes > 0);
  let updated = 0;
  for (const chapterId of chapterIds) {
    if (updateOne(chapterId)) updated += 1;
  }
  if (updated > 0) syncVolumeEntitiesForBook(bookId);
  return updated;
}

/* ------------------------------------------------------------------ *
 * 写作日历 / 每日目标（writing_sessions + app_settings）
 * ------------------------------------------------------------------ */

/** 默认每日目标字数。 */
export const DEFAULT_DAILY_GOAL = 1000;
/** 每日目标允许范围。 */
export const DAILY_GOAL_MIN = 1;
export const DAILY_GOAL_MAX = 20000;

/**
 * 记录一次正文字数净增量（写作日历数据源）。
 * deltaWords 必须是有限整数且非 0，否则直接忽略、不写库。
 * @param {{ bookId?: number|null, chapterId?: number|null, deltaWords?: number }} input
 * @returns {{ id: number | null }} 插入行 id；被忽略时 id 为 null
 */
export function recordWritingDelta({ bookId = null, chapterId = null, deltaWords = 0 } = {}) {
  const delta = Number(deltaWords);
  if (!Number.isInteger(delta) || delta === 0) return { id: null };
  const db = getDb();
  const info = db
    .prepare(
      `INSERT INTO writing_sessions (book_id, chapter_id, delta_words, created_at)
       VALUES (?, ?, ?, datetime('now'))`,
    )
    .run(bookId, chapterId, delta);
  return { id: Number(info.lastInsertRowid) };
}

/**
 * 把 Date 格式化为本地日期字符串 YYYY-MM-DD。
 * @param {Date} date
 * @returns {string}
 */
function formatLocalDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * 按本地日期聚合最近 days 天的写作字数，缺数据的日期补 0。
 * 返回值按日期升序，最后一项是今天。
 * @param {number} [days] 天数，非 1..365 的整数时按 14 处理
 * @returns {Array<{ date: string, words: number }>}
 */
export function dailyWordCounts(days = 14) {
  const span = Number.isInteger(days) && days > 0 && days <= 365 ? days : 14;
  const db = getDb();

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const start = new Date(today);
  start.setDate(start.getDate() - (span - 1));

  const rows = db
    .prepare(
      `SELECT date(created_at, 'localtime') AS day, COALESCE(SUM(delta_words), 0) AS words
         FROM writing_sessions
        WHERE date(created_at, 'localtime') >= ?
        GROUP BY day`,
    )
    .all(formatLocalDate(start));

  /** @type {Map<string, number>} */
  const byDate = new Map();
  for (const row of rows) {
    const key = row && typeof row.day === 'string' ? row.day : '';
    if (key === '') continue;
    const words = Number(row.words);
    // 展示口径：表里保留负值（净删字数），聚合输出只呈现不小于 0 的值。
    byDate.set(key, Number.isFinite(words) ? Math.max(0, words) : 0);
  }

  const result = [];
  for (let i = 0; i < span; i += 1) {
    const cursor = new Date(start);
    cursor.setDate(cursor.getDate() + i);
    const key = formatLocalDate(cursor);
    result.push({ date: key, words: byDate.get(key) ?? 0 });
  }
  return result;
}

/**
 * 按自然月聚合写作字数：覆盖该月每一天，无记录或净删（负值）的日期按 0 处理。
 * @param {string} month 形如 YYYY-MM 的月份字符串（调用方需先校验）
 * @returns {{ month: string, days: Array<{ date: string, words: number }>, total: number,
 *   activeDays: number, bestDay: { date: string, words: number } | null }}
 */
export function monthlyWordCounts(month) {
  const [yearText, monthText] = String(month).split('-');
  const year = Number(yearText);
  const monthIndex = Number(monthText) - 1; // 0-based
  const db = getDb();

  // 用本地时间构造月首与月末，避免时区偏移导致跨月。
  const monthStart = new Date(year, monthIndex, 1);
  const monthEnd = new Date(year, monthIndex + 1, 0);
  const dayCount = monthEnd.getDate();

  const rows = db
    .prepare(
      `SELECT date(created_at, 'localtime') AS day, COALESCE(SUM(delta_words), 0) AS words
         FROM writing_sessions
        WHERE date(created_at, 'localtime') >= ?
          AND date(created_at, 'localtime') <= ?
        GROUP BY day`,
    )
    .all(formatLocalDate(monthStart), formatLocalDate(monthEnd));

  /** @type {Map<string, number>} */
  const byDate = new Map();
  for (const row of rows) {
    const key = row && typeof row.day === 'string' ? row.day : '';
    if (key === '') continue;
    const words = Number(row.words);
    // 展示口径：负数（净删字）按 0 处理，与 dailyWordCounts 保持一致。
    byDate.set(key, Number.isFinite(words) ? Math.max(0, words) : 0);
  }

  const days = [];
  let total = 0;
  let activeDays = 0;
  /** @type {{ date: string, words: number } | null} */
  let bestDay = null;
  for (let i = 1; i <= dayCount; i += 1) {
    const key = formatLocalDate(new Date(year, monthIndex, i));
    const words = byDate.get(key) ?? 0;
    days.push({ date: key, words });
    total += words;
    if (words > 0) {
      activeDays += 1;
      if (bestDay === null || words > bestDay.words) bestDay = { date: key, words };
    }
  }

  return { month: `${yearText}-${monthText}`, days, total, activeDays, bestDay };
}

/**
 * 读取每日目标字数；未设置或存的脏值时回落到默认 1000。
 * @returns {number}
 */
export function getDailyGoal() {
  const db = getDb();
  const row = db.prepare("SELECT value FROM app_settings WHERE key = 'daily_goal'").get();
  const raw = row && typeof row.value === 'string' ? Number(row.value) : NaN;
  if (!Number.isInteger(raw) || raw < DAILY_GOAL_MIN || raw > DAILY_GOAL_MAX) {
    return DEFAULT_DAILY_GOAL;
  }
  return raw;
}

/**
 * 写入每日目标字数（upsert）。
 * @param {number} n 必须是 1..20000 的整数
 * @returns {number} 实际写入的目标值
 * @throws {RangeError} n 非法时抛出
 */
export function setDailyGoal(n) {
  const goal = Number(n);
  if (!Number.isInteger(goal) || goal < DAILY_GOAL_MIN || goal > DAILY_GOAL_MAX) {
    throw new RangeError(`每日目标必须是 ${DAILY_GOAL_MIN}..${DAILY_GOAL_MAX} 之间的整数`);
  }
  getDb()
    .prepare(
      `INSERT INTO app_settings (key, value) VALUES ('daily_goal', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .run(String(goal));
  return goal;
}

/**
 * 记录一次大模型调用日志。created_at 用 datetime('now')。
 * @param {{ bookId?: number|null, kind?: string|null, prompt?: string|null,
 *   response?: string|null, elapsedMs?: number|null }} input
 * @returns {{ id: number }} 插入行的 id（需要整行时用 getLlmLog 语义自行查询）
 */
export function logLlm({ bookId = null, kind = null, prompt = null, response = null, elapsedMs = null }) {
  const db = getDb();
  const info = db
    .prepare(
      `INSERT INTO llm_logs (book_id, kind, prompt, response, elapsed_ms, created_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))`,
    )
    .run(bookId, kind, prompt, response, elapsedMs);
  return { id: Number(info.lastInsertRowid) };
}

/* ------------------------------------------------------------------ *
 * 章节版本快照（chapter_revisions）
 * ------------------------------------------------------------------ */

/** 版本来源白名单。 */
export const CHAPTER_REVISION_SOURCES = ['manual', 'generate', 'restore', 'pre-restore'];

/** 列表预览长度（字符）。 */
const PREVIEW_LENGTH = 80;

/** 版本备注最大长度（字符），超限按截断处理。 */
export const REVISION_NOTE_MAX_CHARS = 50;

/**
 * 归一化版本备注：非字符串一律视为「无备注」（null）；trim 后为空也视为 null；
 * 长度上限 50 字，超出部分直接截断（不抛错，避免丢用户输入）。
 * @param {unknown} note
 * @returns {string|null}
 */
function normalizeRevisionNote(note) {
  if (typeof note !== 'string') return null;
  const trimmed = note.trim();
  if (trimmed === '') return null;
  return trimmed.length > REVISION_NOTE_MAX_CHARS
    ? trimmed.slice(0, REVISION_NOTE_MAX_CHARS)
    : trimmed;
}

/**
 * 校验版本来源，非法值直接抛错（避免脏数据入库）。
 * @param {unknown} source
 * @returns {string}
 */
function assertRevisionSource(source) {
  if (typeof source !== 'string' || !CHAPTER_REVISION_SOURCES.includes(source)) {
    throw new Error(
      `非法的版本来源：${String(source)}（仅允许 ${CHAPTER_REVISION_SOURCES.join(' / ')}）`,
    );
  }
  return source;
}

/**
 * 生成正文预览：先压缩空白（含换行）为单个空格，再取前 80 字。
 * @param {string} content
 * @returns {string}
 */
function buildPreview(content) {
  return content.replace(/\s+/g, ' ').trim().slice(0, PREVIEW_LENGTH);
}

/**
 * 新增一条章节版本快照。
 * word_count 由正文自动计算；created_at 用 datetime('now')；id 用 UUID。
 * note 可选：trim 后为空视为无备注（存 NULL），超过 50 字按截断处理。
 * @param {{ chapterId: number|string, content: string, source: string, note?: string|null }} input
 * @returns {Record<string, unknown>} 新建的 camelCase 行（含全文 content 与 note）
 */
export function createChapterRevision({ chapterId, content, source, note = null }) {
  const safeSource = assertRevisionSource(source);
  const text = typeof content === 'string' ? content : '';
  const safeNote = normalizeRevisionNote(note);
  const db = getDb();
  const id = randomUUID();
  db.prepare(
    `INSERT INTO chapter_revisions (id, chapter_id, content, word_count, source, created_at, note)
     VALUES (?, ?, ?, ?, ?, datetime('now'), ?)`,
  ).run(id, chapterId, text, countWords(text), safeSource, safeNote);
  return mapRow(db.prepare('SELECT * FROM chapter_revisions WHERE id = ?').get(id));
}

/**
 * 列出某章节的版本快照（按时间倒序，最新在前）。
 * 只返回 id / source / wordCount / createdAt / preview / note，不带全文。
 * @param {number|string} chapterId
 * @returns {Array<{ id: string, source: string, wordCount: number, createdAt: string,
 *   preview: string, note: string|null }>}
 */
export function listChapterRevisions(chapterId) {
  const db = getDb();
  const rows = /** @type {Array<Record<string, unknown>>} */ (
    db
      .prepare(
        `SELECT id, source, word_count, created_at, content, note
           FROM chapter_revisions
          WHERE chapter_id = ?
          ORDER BY created_at DESC, rowid DESC`,
      )
      .all(chapterId)
  );
  return rows.map((row) => {
    const content = typeof row.content === 'string' ? row.content : '';
    return {
      id: String(row.id),
      source: String(row.source),
      wordCount: Number(row.word_count ?? 0),
      createdAt: String(row.created_at ?? ''),
      preview: buildPreview(content),
      note: typeof row.note === 'string' && row.note !== '' ? row.note : null,
    };
  });
}

/**
 * 更新某条版本快照的备注：trim + 50 字截断，空串/null 视为清空备注（存 NULL）。
 * 归属校验：快照必须存在且属于该章节，否则返回 undefined（调用方回 404）。
 * @param {number|string} chapterId
 * @param {string} revisionId
 * @param {unknown} note
 * @returns {Record<string, unknown> | undefined} 更新后的 camelCase 版本行；
 *   快照不存在或不属于该章节时返回 undefined
 */
export function updateChapterRevisionNote(chapterId, revisionId, note) {
  const db = getDb();
  const existing = /** @type {Record<string, unknown> | undefined} */ (
    db.prepare('SELECT * FROM chapter_revisions WHERE id = ?').get(revisionId)
  );
  if (existing === undefined) return undefined;
  if (Number(existing.chapter_id) !== Number(chapterId)) return undefined;
  const safeNote = normalizeRevisionNote(note);
  db.prepare('UPDATE chapter_revisions SET note = ? WHERE id = ?').run(safeNote, revisionId);
  return mapRow(db.prepare('SELECT * FROM chapter_revisions WHERE id = ?').get(revisionId));
}

/**
 * 按 id 取单条版本快照（含全文）。
 * @param {string} id
 * @returns {Record<string, unknown> | undefined} 不存在时返回 undefined
 */
export function getChapterRevision(id) {
  const db = getDb();
  return mapRow(db.prepare('SELECT * FROM chapter_revisions WHERE id = ?').get(id));
}

/**
 * 把某个历史版本写回章节正文。
 * 注意：调用方应在此前先存一条 source='pre-restore' 的快照（本函数不做该步骤）。
 * @param {string} id 版本快照 id
 * @returns {Record<string, unknown> | undefined} 恢复后的 camelCase chapter 行；
 *   版本不存在时返回 undefined
 */
export function restoreChapterRevision(id) {
  const revision = getChapterRevision(id);
  if (revision === undefined) return undefined;
  const chapterId = revision.chapterId;
  if (chapterId === undefined || chapterId === null) return undefined;
  const content = typeof revision.content === 'string' ? revision.content : '';
  const wordCount =
    typeof revision.wordCount === 'number' ? revision.wordCount : countWords(content);
  const db = getDb();
  db.prepare(
    `UPDATE chapters SET content = ?, word_count = ?, updated_at = datetime('now'),
       version = COALESCE(version, 0) + 1
     WHERE id = ?`,
  ).run(content, wordCount, chapterId);
  return mapRow(db.prepare('SELECT * FROM chapters WHERE id = ?').get(chapterId));
}

/**
 * 裁剪某章节的版本快照：按时间倒序只保留最近 keep 条，其余删除。
 * @param {number|string} chapterId
 * @param {number} [keep] 保留条数，默认 20（小于 1 时按 1 处理）
 * @returns {number} 被删除的条数
 */
export function pruneChapterRevisions(chapterId, keep = 20) {
  const limit = Number.isFinite(keep) ? Math.max(1, Math.floor(keep)) : 20;
  const db = getDb();
  const info = db
    .prepare(
      `DELETE FROM chapter_revisions
        WHERE chapter_id = ?
          AND id NOT IN (
            SELECT id FROM chapter_revisions
             WHERE chapter_id = ?
             ORDER BY created_at DESC, rowid DESC
             LIMIT ?
          )`,
    )
    .run(chapterId, chapterId, limit);
  return info.changes;
}

/** 删除版本快照时的错误码：章节不存在。 */
export const REVISION_DELETE_CHAPTER_NOT_FOUND = 'CHAPTER_NOT_FOUND';
/** 删除版本快照时的错误码：快照不存在（或不属于该章节）。 */
export const REVISION_DELETE_NOT_FOUND = 'REVISION_NOT_FOUND';
/** 删除版本快照时的错误码：该章节只剩最后一条快照，不允许删除。 */
export const REVISION_DELETE_LAST_ONE = 'LAST_REVISION';

/**
 * 构造带 code 的错误，便于路由层按 code 映射 HTTP 状态码。
 * @param {string} code
 * @param {string} message
 * @returns {Error & { code: string }}
 */
function revisionDeleteError(code, message) {
  const error = /** @type {Error & { code: string }} */ (new Error(message));
  error.code = code;
  return error;
}

/**
 * 删除某章节的一条历史版本快照。
 *
 * 约定：
 *   1. 章节不存在 → 抛 code='CHAPTER_NOT_FOUND'；
 *   2. 快照不存在，或快照不属于该章节 → 抛 code='REVISION_NOT_FOUND'；
 *   3. 该章节只剩这 1 条快照 → 抛 code='LAST_REVISION'（保证至少保留一条历史）。
 *
 * @param {number|string} chapterId 章节 id
 * @param {string} revisionId 版本快照 id
 * @returns {{ id: string }} 被删除的快照 id
 */
export function deleteChapterRevision(chapterId, revisionId) {
  const db = getDb();
  const chapter = db.prepare('SELECT id FROM chapters WHERE id = ?').get(chapterId);
  if (chapter === undefined) {
    throw revisionDeleteError(REVISION_DELETE_CHAPTER_NOT_FOUND, '章节不存在');
  }
  const revision = /** @type {Record<string, unknown> | undefined} */ (
    db.prepare('SELECT id, chapter_id FROM chapter_revisions WHERE id = ?').get(revisionId)
  );
  if (revision === undefined || Number(revision.chapter_id) !== Number(chapterId)) {
    throw revisionDeleteError(REVISION_DELETE_NOT_FOUND, '版本快照不存在');
  }
  const total = /** @type {{ total: number }} */ (
    db
      .prepare('SELECT COUNT(*) AS total FROM chapter_revisions WHERE chapter_id = ?')
      .get(chapterId)
  ).total;
  if (total <= 1) {
    throw revisionDeleteError(REVISION_DELETE_LAST_ONE, '至少需要保留一条历史版本');
  }
  db.prepare('DELETE FROM chapter_revisions WHERE id = ? AND chapter_id = ?').run(
    revisionId,
    chapterId,
  );
  return { id: String(revisionId) };
}
