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
  word_count: 'wordCount',
  elapsed_ms: 'elapsedMs',
  created_at: 'createdAt',
  updated_at: 'updatedAt',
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
    out[COLUMN_TO_FIELD[key] ?? key] = value;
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
 * @param {{ title: string, genre?: string|null, summary?: string|null, style?: string|null }} input
 * @returns {Record<string, unknown>} 新建的 camelCase book 行
 */
export function createBook({ title, genre = null, summary = null, style = null }) {
  const db = getDb();
  const info = db
    .prepare(
      `INSERT INTO books (title, genre, summary, style, created_at, updated_at)
       VALUES (?, ?, ?, ?, datetime('now'), datetime('now'))`,
    )
    .run(title, genre, summary, style);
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
 * @returns {{ book: Record<string, unknown>, chapters: Array<Record<string, unknown>>,
 *   chapterCount: number, wordCount: number,
 *   outlines: Array<Record<string, unknown>>, bible: Array<Record<string, unknown>> } | undefined}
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
  };
}

/**
 * 局部更新一本书：只更新 patch 中出现的 title/genre/summary/style，
 * 并始终刷新 updated_at = datetime('now')。
 * @param {number} id
 * @param {{ title?: string, genre?: string|null, summary?: string|null, style?: string|null }} patch
 * @returns {Record<string, unknown> | undefined} 更新后的 camelCase 行
 */
export function updateBook(id, patch) {
  const db = getDb();
  const { columns, values } = pickColumns(patch ?? {}, ['title', 'genre', 'summary', 'style']);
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
  for (const field of ['category', 'title', 'content', 'aliases']) {
    if (patch[field] !== undefined) {
      assignments.push(`${field} = ?`);
      params.push(field === 'aliases' ? aliasesToColumn(patch[field]) : patch[field]);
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
  // 关联章节标题同步：book_id + outline_id 双条件，绝不跨书误改；只改 title 一列。
  const syncChapterTitle = db.prepare(
    'UPDATE chapters SET title = ? WHERE book_id = ? AND outline_id = ?',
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
    .run(bookId, outlineId, seq, title, content, summary, status, volume, words);
  return mapRow(db.prepare('SELECT * FROM chapters WHERE id = ?').get(info.lastInsertRowid));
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
  db.prepare(`UPDATE chapters SET ${assignments.join(', ')} WHERE id = ?`).run(...values, id);
  return mapRow(db.prepare('SELECT * FROM chapters WHERE id = ?').get(id));
}

/**
 * 卷名归一（与路由层 normalizeVolume 同口径）：字符串去首尾空白；
 * 空串 / 非字符串（含 null/undefined）一律视为「无卷」= null。
 * @param {unknown} value
 * @returns {string | null}
 */
function toVolumeName(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * 整书卷重命名：把某本书里 volume 等于 from 的所有章节改成 to。
 * 卷归属变更算一次编辑，因此同时刷新 updated_at（沿用 datetime('now') 口径）。
 * @param {number} bookId 书籍 id
 * @param {string} from 原卷名（非字符串或 trim 后为空 → 直接返回 0，不改任何行）
 * @param {string|null} to 新卷名（字符串 trim；空串 / 非字符串一律按 null = 清除卷）
 * @returns {number} 被更新的行数（changes）
 */
export function renameVolume(bookId, from, to) {
  if (typeof from !== 'string') return 0;
  const source = from.trim();
  if (source === '') return 0;
  const target = toVolumeName(to);
  const db = getDb();
  const info = db
    .prepare("UPDATE chapters SET volume = ?, updated_at = datetime('now') WHERE book_id = ? AND volume = ?")
    .run(target, bookId, source);
  return info.changes;
}

/**
 * 批量设置若干章节的卷归属：逐条 UPDATE，只统计真正被改到的行数。
 * 不属于 bookId 的 id、以及不存在的 id 会被 SQL 的 WHERE 条件自然跳过（不报错）。
 * 卷归属变更算一次编辑，因此同时刷新 updated_at（沿用 datetime('now') 口径）。
 * @param {number} bookId 书籍 id
 * @param {Array<number>} chapterIds 章节 id 列表（非数组或空数组 → 直接返回 0）
 * @param {string|null} volume 目标卷名（字符串 trim；空串 / 非字符串一律按 null = 清除卷）
 * @returns {number} 实际更新的条数（changes > 0 的条目数）
 */
export function setChaptersVolume(bookId, chapterIds, volume) {
  if (!Array.isArray(chapterIds)) return 0;
  if (chapterIds.length === 0) return 0;
  const target = toVolumeName(volume);
  const db = getDb();
  const statement = db.prepare(
    "UPDATE chapters SET volume = ?, updated_at = datetime('now') WHERE id = ? AND book_id = ?",
  );
  const updateOne = db.transaction((chapterId) => statement.run(target, chapterId, bookId).changes > 0);
  let updated = 0;
  for (const chapterId of chapterIds) {
    if (updateOne(chapterId)) updated += 1;
  }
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
 * @param {{ chapterId: number|string, content: string, source: string }} input
 * @returns {Record<string, unknown>} 新建的 camelCase 行（含全文 content）
 */
export function createChapterRevision({ chapterId, content, source }) {
  const safeSource = assertRevisionSource(source);
  const text = typeof content === 'string' ? content : '';
  const db = getDb();
  const id = randomUUID();
  db.prepare(
    `INSERT INTO chapter_revisions (id, chapter_id, content, word_count, source, created_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))`,
  ).run(id, chapterId, text, countWords(text), safeSource);
  return mapRow(db.prepare('SELECT * FROM chapter_revisions WHERE id = ?').get(id));
}

/**
 * 列出某章节的版本快照（按时间倒序，最新在前）。
 * 只返回 id / source / wordCount / createdAt / preview，不带全文。
 * @param {number|string} chapterId
 * @returns {Array<{ id: string, source: string, wordCount: number, createdAt: string, preview: string }>}
 */
export function listChapterRevisions(chapterId) {
  const db = getDb();
  const rows = /** @type {Array<Record<string, unknown>>} */ (
    db
      .prepare(
        `SELECT id, source, word_count, created_at, content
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
    };
  });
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
    `UPDATE chapters SET content = ?, word_count = ?, updated_at = datetime('now') WHERE id = ?`,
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
