import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import BetterSqlite3 from 'better-sqlite3';

import { closeDb, getDb, initDb } from '../src/lib/db.js';
import {
  createBook,
  createChapter,
  createTimelineEvent,
  deleteTimelineEvent,
  getTimelineEvent,
  listTimelineEvents,
  updateTimelineEvent,
} from '../src/lib/repo.js';

/**
 * 时间线事件（timeline_events）测试：全部使用临时目录下的独立 .db 文件，
 * 绝不触碰仓库里的 data/lingwen.db（book1 / book2 不存在于测试库中）。
 *
 * @param {import('node:test').TestContext} t
 * @returns {{ db: import('better-sqlite3').Database, file: string }}
 */
function tempDb(t) {
  closeDb();
  const dir = mkdtempSync(join(tmpdir(), 'lingwen-timeline-events-'));
  const file = join(dir, 'timeline-events.db');
  t.after(() => {
    closeDb();
    rmSync(dir, { recursive: true, force: true });
  });
  const db = initDb(file);
  return { db, file };
}

/** 取某表的列名数组。 */
function columnsOf(db, table) {
  return db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .map((row) => row.name);
}

/** 建一本临时书，返回 bookId。 */
function seedBook(title = '时间线测试书') {
  return Number(createBook({ title }).id);
}

/** 在指定书里建一个章节，返回 chapterId。 */
function seedChapter(bookId, title = '第一章') {
  return Number(createChapter({ bookId, title }).id);
}

/** 统计 timeline_events 行数。 */
function eventCount(db) {
  return Number(db.prepare('SELECT COUNT(*) AS c FROM timeline_events').get().c);
}

test('迁移幂等：timeline_events 表存在且列/索引齐全，重复 initDb 无副作用', (t) => {
  const { db, file } = tempDb(t);

  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((row) => row.name);
  assert.ok(
    tables.includes('timeline_events'),
    `缺少 timeline_events 表，实际表：${tables.join(', ')}`,
  );

  const columns = columnsOf(db, 'timeline_events');
  for (const name of [
    'id',
    'book_id',
    'title',
    'time_label',
    'description',
    'sort_order',
    'chapter_id',
    'created_at',
    'updated_at',
  ]) {
    assert.ok(
      columns.includes(name),
      `timeline_events 缺少列 ${name}，实际：${columns.join(', ')}`,
    );
  }

  const indexes = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'timeline_events'")
    .all()
    .map((row) => row.name);
  for (const name of ['idx_timeline_events_book', 'idx_timeline_events_sort']) {
    assert.ok(indexes.includes(name), `缺少索引 ${name}，实际：${indexes.join(', ')}`);
  }

  // 同一路径重复 initDb（migrate 会再跑一遍）：不抛错、表仍唯一、列数不变。
  const again = initDb(file);
  assert.equal(again, db, '相同路径应复用同一连接');
  initDb(file);
  assert.deepEqual(columnsOf(again, 'timeline_events'), columns, '重复迁移不应新增/丢失列');
  assert.equal(
    Number(
      again
        .prepare(
          "SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table' AND name = 'timeline_events'",
        )
        .get().c,
    ),
    1,
    '重复迁移不应重复建表',
  );
});

test('老库启动自动补出 timeline_events 表（既有 books / chapters 表的库）', (t) => {
  closeDb();
  const dir = mkdtempSync(join(tmpdir(), 'lingwen-timeline-legacy-'));
  const file = join(dir, 'legacy.db');
  t.after(() => {
    closeDb();
    rmSync(dir, { recursive: true, force: true });
  });

  const legacy = new BetterSqlite3(file);
  legacy.exec(`CREATE TABLE books (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    genre TEXT,
    summary TEXT,
    style TEXT,
    created_at TEXT,
    updated_at TEXT
  )`);
  legacy.exec(`CREATE TABLE chapters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    outline_id INTEGER,
    seq INTEGER,
    title TEXT,
    content TEXT,
    word_count INTEGER DEFAULT 0,
    summary TEXT,
    status TEXT,
    created_at TEXT,
    updated_at TEXT
  )`);
  legacy.prepare('INSERT INTO books (title) VALUES (?)').run('老库里的书');
  legacy.prepare('INSERT INTO chapters (book_id, title) VALUES (?, ?)').run(1, '老库章节');
  const before = legacy
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((row) => row.name);
  assert.ok(!before.includes('timeline_events'), '前置条件：老库应没有 timeline_events 表');
  legacy.close();

  const db = initDb(file);
  const after = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((row) => row.name);
  assert.ok(after.includes('timeline_events'), 'initDb 后应自动补出 timeline_events 表');
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM books').get().c), 1);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM chapters').get().c), 1);

  // 补表后即可正常写入事件，并保留既有数据。
  const created = createTimelineEvent(1, {
    title: '旧库第一日',
    timeLabel: '第一日',
    chapterId: 1,
  });
  assert.equal(created.bookId, 1);
  assert.equal(created.chapterId, 1);
  assert.equal(listTimelineEvents(1).length, 1);
});

test('CRUD：create / get / list / update / delete，字段为 camelCase', (t) => {
  const { db } = tempDb(t);
  const bookId = seedBook();
  const chapterId = seedChapter(bookId);

  const created = createTimelineEvent(bookId, {
    title: '  林砚入城  ',
    timeLabel: '  第一日  ',
    description: '  黄昏时分抵达城门。  ',
    sortOrder: 5,
    chapterId,
  });
  const id = Number(created.id);
  assert.equal(created.bookId, bookId);
  assert.equal(created.title, '林砚入城', 'title 应 trim 后落库');
  assert.equal(created.timeLabel, '第一日', 'timeLabel 应 trim 后落库');
  assert.equal(created.description, '黄昏时分抵达城门。', 'description 应 trim 后落库');
  assert.equal(created.sortOrder, 5);
  assert.equal(created.chapterId, chapterId);
  assert.equal(typeof created.createdAt, 'string');
  assert.equal(typeof created.updatedAt, 'string');

  // 可空字段：timeLabel / description / chapterId 缺省为 null，sortOrder 缺省 0。
  const bare = createTimelineEvent(bookId, { title: '无标签节点' });
  assert.equal(bare.timeLabel, null);
  assert.equal(bare.description, null);
  assert.equal(bare.chapterId, null);
  assert.equal(bare.sortOrder, 0, 'sortOrder 缺省应为 0');

  const fetched = getTimelineEvent(id);
  assert.equal(fetched.title, '林砚入城');
  assert.equal(fetched.chapterId, chapterId);
  assert.equal(getTimelineEvent(999999), undefined);

  // 别的书看不到本书事件。
  const otherBookId = seedBook('另一本书');
  assert.deepEqual(listTimelineEvents(otherBookId), []);

  // PATCH 只改传入字段。
  const updated = updateTimelineEvent(id, {
    title: ' 林砚入城（改） ',
    sortOrder: 1,
    // 故意传非法字段：应被忽略
    bookId: 999,
  });
  assert.equal(updated.title, '林砚入城（改）');
  assert.equal(updated.sortOrder, 1);
  assert.equal(updated.timeLabel, '第一日', '未传 timeLabel 应保持不变');
  assert.equal(updated.description, '黄昏时分抵达城门。', '未传 description 应保持不变');
  assert.equal(updated.chapterId, chapterId, '未传 chapterId 应保持不变');
  assert.equal(updated.bookId, bookId, 'bookId 不可通过 update 改动');

  // chapterId 传 null 表示解除关联；description 传空串表示清空。
  const detached = updateTimelineEvent(id, { chapterId: null, description: '' });
  assert.equal(detached.chapterId, null, 'chapterId 传 null 应解除章节关联');
  assert.equal(detached.description, null, 'description 传空串应清成 null');

  // 空 patch 不改动、也不丢行。
  const untouched = updateTimelineEvent(id, {});
  assert.equal(untouched.title, '林砚入城（改）');

  assert.equal(deleteTimelineEvent(id), 1);
  assert.equal(deleteTimelineEvent(id), 0, '重复删除应返回 0 行');
  assert.equal(getTimelineEvent(id), undefined);
  assert.equal(eventCount(db), 1);
});

test('排序：sort_order 升序优先，同值按 id 升序', (t) => {
  tempDb(t);
  const bookId = seedBook();

  const late = Number(createTimelineEvent(bookId, { title: '第三', sortOrder: 20 }).id);
  const tieA = Number(createTimelineEvent(bookId, { title: '并列甲', sortOrder: 10 }).id);
  const tieB = Number(createTimelineEvent(bookId, { title: '并列乙', sortOrder: 10 }).id);
  const zero = Number(createTimelineEvent(bookId, { title: '缺省零', sortOrder: 0 }).id);
  const neg = Number(createTimelineEvent(bookId, { title: '负值', sortOrder: -3 }).id);

  const list = listTimelineEvents(bookId);
  assert.deepEqual(
    list.map((row) => Number(row.id)),
    [neg, zero, tieA, tieB, late],
    '应按 sort_order 升序、同值按 id 升序',
  );
  assert.deepEqual(
    list.map((row) => row.sortOrder),
    [-3, 0, 10, 10, 20],
  );

  // 改排序位后列表顺序随之变化。
  updateTimelineEvent(late, { sortOrder: -10 });
  assert.deepEqual(
    listTimelineEvents(bookId).map((row) => Number(row.id)),
    [late, neg, zero, tieA, tieB],
  );
});

test('title 空白或非字符串被拒绝且不写库（create / update 均如此）', (t) => {
  const { db } = tempDb(t);
  const bookId = seedBook();

  for (const bad of ['', '   ', '\t\n', undefined, null, 123]) {
    assert.throws(
      () => createTimelineEvent(bookId, { title: bad }),
      /时间线标题不能为空/,
      `title=${JSON.stringify(bad)} 应被拒绝`,
    );
  }
  assert.equal(eventCount(db), 0, '非法 title 不应写入任何行');

  const id = Number(createTimelineEvent(bookId, { title: '合法事件' }).id);
  for (const bad of ['', '  ', null, 42]) {
    assert.throws(
      () => updateTimelineEvent(id, { title: bad }),
      /时间线标题不能为空/,
      `update title=${JSON.stringify(bad)} 应被拒绝`,
    );
  }
  assert.equal(getTimelineEvent(id).title, '合法事件', '被拒绝的 update 不应改动数据库');
});

test('sortOrder 非整数被拒绝且不写库（create / update 均如此）', (t) => {
  const { db } = tempDb(t);
  const bookId = seedBook();

  for (const bad of [1.5, 'abc', '1.5', true, {}, NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => createTimelineEvent(bookId, { title: '非法排序', sortOrder: bad }),
      /排序值非法/,
      `sortOrder=${String(bad)} 应被拒绝`,
    );
  }
  assert.equal(eventCount(db), 0, '非法 sortOrder 不应写入任何行');

  const id = Number(createTimelineEvent(bookId, { title: '合法事件', sortOrder: 3 }).id);
  for (const bad of [0.5, 'x', false, NaN]) {
    assert.throws(
      () => updateTimelineEvent(id, { sortOrder: bad }),
      /排序值非法/,
      `update sortOrder=${String(bad)} 应被拒绝`,
    );
  }
  assert.equal(getTimelineEvent(id).sortOrder, 3, '被拒绝的 update 不应改动数据库');
});

test('chapterId 非法 / 不存在 / 跨书均被拒绝且不写库', (t) => {
  const { db } = tempDb(t);
  const bookId = seedBook('本书');
  const chapterId = seedChapter(bookId);
  const otherBookId = seedBook('另一本书');
  const otherChapterId = seedChapter(otherBookId, '别书章节');

  // 跨书写入。
  assert.throws(
    () => createTimelineEvent(bookId, { title: '跨书节点', chapterId: otherChapterId }),
    /不属于本书/,
    '章节属于别的书时应拒绝',
  );
  // 章节不存在。
  assert.throws(
    () => createTimelineEvent(bookId, { title: '悬空节点', chapterId: 999999 }),
    /章节不存在/,
  );
  // 非法 chapterId。
  for (const bad of [0, -1, 2.5, 'abc', true]) {
    assert.throws(
      () => createTimelineEvent(bookId, { title: '非法章节', chapterId: bad }),
      /chapterId 非法/,
      `chapterId=${String(bad)} 应被拒绝`,
    );
  }
  assert.equal(eventCount(db), 0, '非法 chapterId 不应写入任何行');

  const id = Number(
    createTimelineEvent(bookId, { title: '合法节点', chapterId }).id,
  );
  // update 同样拒绝跨书 / 不存在的章节。
  assert.throws(() => updateTimelineEvent(id, { chapterId: otherChapterId }), /不属于本书/);
  assert.throws(() => updateTimelineEvent(id, { chapterId: 999999 }), /章节不存在/);
  assert.throws(() => updateTimelineEvent(id, { chapterId: 0 }), /chapterId 非法/);
  assert.equal(getTimelineEvent(id).chapterId, chapterId, '被拒绝的 update 不应改动数据库');
});

test('删除章节后事件保留且 chapterId 变为 null（不级联删事件）', (t) => {
  const { db } = tempDb(t);
  assert.equal(db.pragma('foreign_keys', { simple: true }), 1, 'foreign_keys 未开启则 SET NULL 不会生效');
  const bookId = seedBook();
  const chapterId = seedChapter(bookId);

  const linked = Number(createTimelineEvent(bookId, { title: '挂章节的节点', chapterId }).id);
  const loose = Number(createTimelineEvent(bookId, { title: '不挂章节的节点' }).id);

  assert.equal(db.prepare('DELETE FROM chapters WHERE id = ?').run(chapterId).changes, 1);

  const survivors = listTimelineEvents(bookId);
  assert.deepEqual(
    survivors.map((row) => Number(row.id)),
    [linked, loose],
    '删除章节不应删除时间线事件',
  );
  assert.equal(getTimelineEvent(linked).chapterId, null, '章节删除后 chapterId 应置 NULL');
  assert.equal(getTimelineEvent(linked).title, '挂章节的节点', '事件其它字段应保留');
  assert.equal(eventCount(db), 2);
});

test('删除书籍会级联清理时间线事件，且不波及其它书', (t) => {
  const { db } = tempDb(t);
  assert.equal(db.pragma('foreign_keys', { simple: true }), 1);

  const keep = seedBook('保留书');
  const keepId = Number(createTimelineEvent(keep, { title: '保留节点' }).id);
  const doomed = seedBook('待删书');
  createTimelineEvent(doomed, { title: '待删节点甲' });
  createTimelineEvent(doomed, { title: '待删节点乙' });
  assert.equal(eventCount(db), 3);

  assert.equal(getDb().prepare('DELETE FROM books WHERE id = ?').run(doomed).changes, 1);

  assert.deepEqual(listTimelineEvents(doomed), [], '书删除后其时间线事件应被级联清理');
  assert.equal(
    Number(
      db.prepare('SELECT COUNT(*) AS c FROM timeline_events WHERE book_id = ?').get(doomed).c,
    ),
    0,
  );
  assert.equal(getTimelineEvent(keepId).title, '保留节点', '级联不应波及其它书的事件');
  assert.equal(eventCount(db), 1);
});
