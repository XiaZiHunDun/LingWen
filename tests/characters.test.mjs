import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import BetterSqlite3 from 'better-sqlite3';

import { closeDb, getDb, initDb } from '../src/lib/db.js';
import {
  createBook,
  createCharacter,
  deleteCharacter,
  getCharacter,
  listCharacters,
  updateCharacter,
} from '../src/lib/repo.js';

/**
 * 人物卡（characters）测试：全部使用临时目录下的独立 .db 文件，
 * 不触碰 data/lingwen.db，也不会读到 book1 / book2 等任何既有数据。
 *
 * @param {import('node:test').TestContext} t
 * @returns {{ db: import('better-sqlite3').Database, file: string }}
 */
function tempDb(t) {
  closeDb();
  const dir = mkdtempSync(join(tmpdir(), 'lingwen-characters-'));
  const file = join(dir, 'characters.db');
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
function seedBook(title = '人物卡测试书') {
  const book = createBook({ title });
  return Number(book.id);
}

test('迁移幂等：characters 表存在且列齐全，重复 initDb 无副作用', (t) => {
  const { db, file } = tempDb(t);

  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((row) => row.name);
  assert.ok(tables.includes('characters'), `缺少 characters 表，实际表：${tables.join(', ')}`);

  const columns = columnsOf(db, 'characters');
  for (const name of [
    'id',
    'book_id',
    'name',
    'aliases',
    'role',
    'description',
    'status',
    'created_at',
    'updated_at',
  ]) {
    assert.ok(columns.includes(name), `characters 缺少列 ${name}，实际：${columns.join(', ')}`);
  }

  // 同一路径重复 initDb（migrate 会再跑一遍）：不抛错、表仍唯一、列数不变。
  const again = initDb(file);
  assert.equal(again, db, '相同路径应复用同一连接');
  initDb(file);
  const after = columnsOf(again, 'characters');
  assert.deepEqual(after, columns, '重复迁移不应新增/丢失列');
  const count = again
    .prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table' AND name = 'characters'")
    .get();
  assert.equal(Number(count.c), 1);
});

test('老库启动自动补出 characters 表（books 旧库无该表）', (t) => {
  closeDb();
  const dir = mkdtempSync(join(tmpdir(), 'lingwen-characters-legacy-'));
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
  legacy.prepare('INSERT INTO books (title) VALUES (?)').run('老库里的书');
  const legacyTables = legacy
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((row) => row.name);
  assert.ok(!legacyTables.includes('characters'), '前置条件：老库应没有 characters 表');
  legacy.close();

  const db = initDb(file);
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((row) => row.name);
  assert.ok(tables.includes('characters'), 'initDb 后应自动补出 characters 表');
  // 老数据不受影响。
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM books').get().c), 1);
});

test('createCharacter / getCharacter / listCharacters：默认 status=active 且字段可空', (t) => {
  tempDb(t);
  const bookId = seedBook();

  const created = createCharacter(bookId, { name: '  林砚  ' });
  assert.equal(created.name, '林砚', 'name 应 trim 后落库');
  assert.equal(created.bookId, bookId);
  assert.equal(created.status, 'active', 'status 缺省应为 active');
  assert.equal(created.aliases, null);
  assert.equal(created.role, null);
  assert.equal(created.description, null);
  assert.equal(typeof created.createdAt, 'string');
  assert.equal(typeof created.updatedAt, 'string');

  const full = createCharacter(bookId, {
    name: '苏晚',
    aliases: ' 小晚,晚娘 ',
    role: '掌柜',
    description: '青灯城药铺掌柜。',
    status: 'archived',
  });
  assert.equal(full.aliases, '小晚,晚娘', 'aliases 为逗号分隔文本，trim 后落库');
  assert.equal(full.role, '掌柜');
  assert.equal(full.description, '青灯城药铺掌柜。');
  assert.equal(full.status, 'archived');

  const fetched = getCharacter(Number(full.id));
  assert.equal(fetched.name, '苏晚');
  assert.equal(fetched.aliases, '小晚,晚娘');

  const list = listCharacters(bookId);
  assert.deepEqual(
    list.map((row) => row.name),
    ['林砚', '苏晚'],
    'listCharacters 应按 id 升序返回本书人物',
  );

  // 别的书看不到本书人物。
  const otherBookId = seedBook('另一本书');
  assert.deepEqual(listCharacters(otherBookId), []);
  assert.equal(getCharacter(999999), undefined);
});

test('updateCharacter：只改传入字段，deleteCharacter 返回删除行数', (t) => {
  tempDb(t);
  const bookId = seedBook();
  const created = createCharacter(bookId, {
    name: '林砚',
    aliases: '阿砚',
    role: '持灯人',
    description: '少年持灯夜行。',
  });
  const id = Number(created.id);

  const updated = updateCharacter(id, { role: '夜行灯主' });
  assert.equal(updated.role, '夜行灯主');
  assert.equal(updated.name, '林砚', '未传的 name 不应被改动');
  assert.equal(updated.aliases, '阿砚', '未传的 aliases 不应被改动');
  assert.equal(updated.description, '少年持灯夜行。', '未传的 description 不应被改动');
  assert.equal(updated.status, 'active', '未传的 status 不应被改动');

  const cleared = updateCharacter(id, { aliases: '   ', description: '' });
  assert.equal(cleared.aliases, null, 'aliases 传空白应清成 null');
  assert.equal(cleared.description, null, 'description 传空串应清成 null');
  assert.equal(cleared.role, '夜行灯主');

  assert.equal(deleteCharacter(id), 1);
  assert.equal(deleteCharacter(id), 0, '重复删除应返回 0 行');
  assert.equal(getCharacter(id), undefined);
  assert.deepEqual(listCharacters(bookId), []);
});

test('name 空白被拒绝且不写库（create / update 均如此）', (t) => {
  const { db } = tempDb(t);
  const bookId = seedBook();

  for (const bad of ['', '   ', '\t\n', undefined, null, 123]) {
    assert.throws(
      () => createCharacter(bookId, { name: bad }),
      /名称不能为空/,
      `name=${JSON.stringify(bad)} 应被拒绝`,
    );
  }
  assert.equal(
    Number(db.prepare('SELECT COUNT(*) AS c FROM characters').get().c),
    0,
    '非法 name 不应写入任何行',
  );

  const created = createCharacter(bookId, { name: '林砚' });
  const id = Number(created.id);
  for (const bad of ['', '   ', null, 42]) {
    assert.throws(
      () => updateCharacter(id, { name: bad }),
      /名称不能为空/,
      `update name=${JSON.stringify(bad)} 应被拒绝`,
    );
  }
  assert.equal(getCharacter(id).name, '林砚', '被拒绝的 update 不应改动数据库');
});

test('非法 status 被拒绝且不写库（create / update 均如此）', (t) => {
  const { db } = tempDb(t);
  const bookId = seedBook();

  for (const bad of ['deleted', 'Active', '', 'undefined', 1]) {
    assert.throws(
      () => createCharacter(bookId, { name: '林砚', status: bad }),
      /状态/,
      `status=${JSON.stringify(bad)} 应被拒绝`,
    );
  }
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM characters').get().c), 0);

  const created = createCharacter(bookId, { name: '林砚' });
  const id = Number(created.id);
  assert.throws(() => updateCharacter(id, { status: 'removed' }), /状态/);
  assert.equal(getCharacter(id).status, 'active', '被拒绝的 status 不应改动数据库');

  // 合法值仍然可用。
  assert.equal(updateCharacter(id, { status: 'archived' }).status, 'archived');
});

test('删除书籍会级联删除其人物卡', (t) => {
  const { db } = tempDb(t);
  assert.equal(db.pragma('foreign_keys', { simple: true }), 1, 'foreign_keys 未开启则级联不会生效');

  const bookId = seedBook('级联书');
  const keepBookId = seedBook('保留书');
  createCharacter(bookId, { name: '林砚' });
  createCharacter(bookId, { name: '苏晚' });
  createCharacter(keepBookId, { name: '青灯城主' });
  assert.equal(listCharacters(bookId).length, 2);

  assert.equal(getDb().prepare('DELETE FROM books WHERE id = ?').run(bookId).changes, 1);

  assert.deepEqual(listCharacters(bookId), [], '书删除后其人物卡应被级联清理');
  assert.equal(
    Number(db.prepare('SELECT COUNT(*) AS c FROM characters WHERE book_id = ?').get(bookId).c),
    0,
  );
  assert.equal(
    Number(db.prepare('SELECT COUNT(*) AS c FROM characters WHERE book_id = ?').get(keepBookId).c),
    1,
    '级联不应波及其它书的人物',
  );
});
