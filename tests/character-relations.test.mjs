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
  createCharacterRelation,
  deleteCharacter,
  deleteCharacterRelation,
  getCharacterRelation,
  listCharacterRelations,
  updateCharacterRelation,
} from '../src/lib/repo.js';

/**
 * 人物关系（character_relations）测试：全部使用临时目录下的独立 .db 文件，
 * 不触碰 data/lingwen.db。
 *
 * @param {import('node:test').TestContext} t
 * @returns {{ db: import('better-sqlite3').Database, file: string }}
 */
function tempDb(t) {
  closeDb();
  const dir = mkdtempSync(join(tmpdir(), 'lingwen-character-relations-'));
  const file = join(dir, 'character-relations.db');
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
function seedBook(title = '人物关系测试书') {
  return Number(createBook({ title }).id);
}

/** 在指定书里建一个人物，返回 characterId。 */
function seedCharacter(bookId, name) {
  return Number(createCharacter(bookId, { name }).id);
}

/** 建书 + 两个人物，返回 { bookId, a, b }。 */
function seedPair(title = '人物关系测试书') {
  const bookId = seedBook(title);
  const a = seedCharacter(bookId, '林砚');
  const b = seedCharacter(bookId, '苏晚');
  return { bookId, a, b };
}

/** 统计 character_relations 行数。 */
function relationCount(db) {
  return Number(db.prepare('SELECT COUNT(*) AS c FROM character_relations').get().c);
}

test('迁移幂等：character_relations 表存在且列齐全，重复 initDb 无副作用', (t) => {
  const { db, file } = tempDb(t);

  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((row) => row.name);
  assert.ok(
    tables.includes('character_relations'),
    `缺少 character_relations 表，实际表：${tables.join(', ')}`,
  );

  const columns = columnsOf(db, 'character_relations');
  for (const name of [
    'id',
    'book_id',
    'from_character_id',
    'to_character_id',
    'relation_type',
    'description',
    'created_at',
    'updated_at',
  ]) {
    assert.ok(
      columns.includes(name),
      `character_relations 缺少列 ${name}，实际：${columns.join(', ')}`,
    );
  }

  const indexes = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'character_relations'")
    .all()
    .map((row) => row.name);
  for (const name of [
    'idx_character_relations_book',
    'idx_character_relations_from',
    'idx_character_relations_to',
  ]) {
    assert.ok(indexes.includes(name), `缺少索引 ${name}，实际：${indexes.join(', ')}`);
  }

  // 同一路径重复 initDb（migrate 会再跑一遍）：不抛错、表仍唯一、列数不变。
  const again = initDb(file);
  assert.equal(again, db, '相同路径应复用同一连接');
  initDb(file);
  assert.deepEqual(columnsOf(again, 'character_relations'), columns, '重复迁移不应新增/丢失列');
  assert.equal(
    Number(
      again
        .prepare(
          "SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table' AND name = 'character_relations'",
        )
        .get().c,
    ),
    1,
  );
});

test('老库启动自动补出 character_relations 表（既有 books / characters 表的库）', (t) => {
  closeDb();
  const dir = mkdtempSync(join(tmpdir(), 'lingwen-character-relations-legacy-'));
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
  legacy.exec(`CREATE TABLE characters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    aliases TEXT,
    role TEXT,
    description TEXT,
    status TEXT DEFAULT 'active',
    created_at TEXT,
    updated_at TEXT
  )`);
  legacy.prepare('INSERT INTO books (title) VALUES (?)').run('老库里的书');
  legacy.prepare('INSERT INTO characters (book_id, name) VALUES (?, ?)').run(1, '老库人物');
  const before = legacy
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((row) => row.name);
  assert.ok(!before.includes('character_relations'), '前置条件：老库应没有 character_relations 表');
  legacy.close();

  const db = initDb(file);
  const after = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((row) => row.name);
  assert.ok(after.includes('character_relations'), 'initDb 后应自动补出 character_relations 表');
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM books').get().c), 1);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM characters').get().c), 1);

  // 补表后即可正常写入关系，且该关系随书级联清理。
  db.prepare('INSERT INTO characters (book_id, name) VALUES (?, ?)').run(1, '老库另一个人物');
  const created = createCharacterRelation(1, {
    fromCharacterId: 1,
    toCharacterId: 2,
    relationType: '旧识',
  });
  assert.equal(created.relationType, '旧识');
  assert.equal(created.bookId, 1);
  assert.equal(listCharacterRelations(1).length, 1);
});

test('CRUD：create / get / list / update / delete，字段为 camelCase', (t) => {
  const { db } = tempDb(t);
  const { bookId, a, b } = seedPair();

  const created = createCharacterRelation(bookId, {
    fromCharacterId: a,
    toCharacterId: b,
    relationType: '  师徒  ',
    description: '  林砚拜苏晚为师。  ',
  });
  const id = Number(created.id);
  assert.equal(created.bookId, bookId);
  assert.equal(created.fromCharacterId, a);
  assert.equal(created.toCharacterId, b);
  assert.equal(created.relationType, '师徒', 'relationType 应 trim 后落库');
  assert.equal(created.description, '林砚拜苏晚为师。', 'description 应 trim 后落库');
  assert.equal(typeof created.createdAt, 'string');
  assert.equal(typeof created.updatedAt, 'string');

  // description 可空。
  const bare = createCharacterRelation(bookId, {
    fromCharacterId: b,
    toCharacterId: a,
    relationType: '旧识',
  });
  assert.equal(bare.description, null);

  const fetched = getCharacterRelation(id);
  assert.equal(fetched.relationType, '师徒');
  assert.equal(fetched.fromCharacterId, a);

  const list = listCharacterRelations(bookId);
  assert.deepEqual(
    list.map((row) => Number(row.id)),
    [id, Number(bare.id)],
    'listCharacterRelations 应按 id 升序',
  );
  assert.deepEqual(
    list.map((row) => row.relationType),
    ['师徒', '旧识'],
  );

  // 别的书看不到本书关系。
  const otherBookId = seedBook('另一本书');
  assert.deepEqual(listCharacterRelations(otherBookId), []);
  assert.equal(getCharacterRelation(999999), undefined);

  // PATCH 只改 relationType / description，两端人物与 bookId 不可改。
  const updated = updateCharacterRelation(id, {
    relationType: ' 恩师 ',
    description: '',
    // 故意传非法字段：应被忽略
    fromCharacterId: 999,
  });
  assert.equal(updated.relationType, '恩师');
  assert.equal(updated.description, null, 'description 传空串应清成 null');
  assert.equal(updated.fromCharacterId, a, 'fromCharacterId 不可通过 update 改动');
  assert.equal(updated.bookId, bookId);

  // 空 patch 不改动、也不丢行。
  const untouched = updateCharacterRelation(id, {});
  assert.equal(untouched.relationType, '恩师');

  assert.equal(deleteCharacterRelation(id), 1);
  assert.equal(deleteCharacterRelation(id), 0, '重复删除应返回 0 行');
  assert.equal(getCharacterRelation(id), undefined);
  assert.equal(relationCount(db), 1);
});

test('relationType 空白被拒绝且不写库（create / update 均如此）', (t) => {
  const { db } = tempDb(t);
  const { bookId, a, b } = seedPair();

  for (const bad of ['', '   ', '\t\n', undefined, null, 123]) {
    assert.throws(
      () => createCharacterRelation(bookId, { fromCharacterId: a, toCharacterId: b, relationType: bad }),
      /关系类型不能为空/,
      `relationType=${JSON.stringify(bad)} 应被拒绝`,
    );
  }
  assert.equal(relationCount(db), 0, '非法 relationType 不应写入任何行');

  const created = createCharacterRelation(bookId, {
    fromCharacterId: a,
    toCharacterId: b,
    relationType: '师徒',
  });
  const id = Number(created.id);
  for (const bad of ['', '   ', null, 42]) {
    assert.throws(
      () => updateCharacterRelation(id, { relationType: bad }),
      /关系类型不能为空/,
      `update relationType=${JSON.stringify(bad)} 应被拒绝`,
    );
  }
  assert.equal(getCharacterRelation(id).relationType, '师徒', '被拒绝的 update 不应改动数据库');
});

test('自指关系（from === to）被拒绝且不写库', (t) => {
  const { db } = tempDb(t);
  const { bookId, a } = seedPair();

  assert.throws(
    () => createCharacterRelation(bookId, { fromCharacterId: a, toCharacterId: a, relationType: '自我' }),
    /两端不能是同一个人物/,
  );
  assert.equal(relationCount(db), 0, '自指关系不应写入');
});

test('跨书端点 / 不存在的人物 / 非法 id 均被拒绝且不写库', (t) => {
  const { db } = tempDb(t);
  const { bookId, a } = seedPair();
  const otherBookId = seedBook('另一本书');
  const outsider = seedCharacter(otherBookId, '别书人物');

  // from 端跨书。
  assert.throws(
    () =>
      createCharacterRelation(bookId, {
        fromCharacterId: outsider,
        toCharacterId: a,
        relationType: '师徒',
      }),
    /不属于本书/,
  );
  // to 端跨书。
  assert.throws(
    () =>
      createCharacterRelation(bookId, {
        fromCharacterId: a,
        toCharacterId: outsider,
        relationType: '师徒',
      }),
    /不属于本书/,
  );
  assert.equal(relationCount(db), 0, '跨书端点不应写入');

  // 人物不存在。
  assert.throws(
    () => createCharacterRelation(bookId, { fromCharacterId: a, toCharacterId: 999999, relationType: '师徒' }),
    /to 端人物不存在/,
  );

  // 非法人物 id。
  for (const bad of [0, -1, 1.5, 'abc', null, undefined]) {
    assert.throws(
      () => createCharacterRelation(bookId, { fromCharacterId: bad, toCharacterId: a, relationType: '师徒' }),
      /id 非法/,
      `fromCharacterId=${JSON.stringify(bad)} 应被拒绝`,
    );
  }

  // 书不存在。
  assert.throws(
    () => createCharacterRelation(999999, { fromCharacterId: a, toCharacterId: a, relationType: '师徒' }),
    /书籍不存在/,
  );

  assert.equal(relationCount(db), 0);
});

test('删除人物会级联删除其关系（两端均生效，且不波及别的关系）', (t) => {
  const { db } = tempDb(t);
  assert.equal(db.pragma('foreign_keys', { simple: true }), 1, 'foreign_keys 未开启则级联不会生效');
  const { bookId, a, b } = seedPair();
  const c = seedCharacter(bookId, '青灯城主');

  const ab = Number(
    createCharacterRelation(bookId, { fromCharacterId: a, toCharacterId: b, relationType: '师徒' }).id,
  );
  const ba = Number(
    createCharacterRelation(bookId, { fromCharacterId: b, toCharacterId: a, relationType: '旧识' }).id,
  );
  const bc = Number(
    createCharacterRelation(bookId, { fromCharacterId: b, toCharacterId: c, relationType: '主仆' }).id,
  );
  assert.equal(relationCount(db), 3);

  // 删除 a：作为 from 的 ab、作为 to 的 ba 都应被级联清理。
  assert.equal(deleteCharacter(a), 1);
  assert.equal(getCharacterRelation(ab), undefined, 'from 端人物删除后关系应被级联清理');
  assert.equal(getCharacterRelation(ba), undefined, 'to 端人物删除后关系应被级联清理');
  assert.deepEqual(
    listCharacterRelations(bookId).map((row) => Number(row.id)),
    [bc],
    '不涉及被删人物的关系应保留',
  );
  assert.equal(relationCount(db), 1);
});

test('删除书籍会级联删除其人物关系，且不波及其它书', (t) => {
  const { db } = tempDb(t);
  assert.equal(db.pragma('foreign_keys', { simple: true }), 1);

  const keep = seedPair('保留书');
  const keepRelationId = Number(
    createCharacterRelation(keep.bookId, {
      fromCharacterId: keep.a,
      toCharacterId: keep.b,
      relationType: '师徒',
    }).id,
  );

  const doomed = seedPair('待删书');
  createCharacterRelation(doomed.bookId, {
    fromCharacterId: doomed.a,
    toCharacterId: doomed.b,
    relationType: '宿敌',
  });
  assert.equal(relationCount(db), 2);

  assert.equal(getDb().prepare('DELETE FROM books WHERE id = ?').run(doomed.bookId).changes, 1);

  assert.deepEqual(listCharacterRelations(doomed.bookId), [], '书删除后其人物关系应被级联清理');
  assert.equal(
    Number(
      db.prepare('SELECT COUNT(*) AS c FROM character_relations WHERE book_id = ?').get(doomed.bookId).c,
    ),
    0,
  );
  assert.equal(getCharacterRelation(keepRelationId).relationType, '师徒', '级联不应波及其它书的关系');
  assert.equal(relationCount(db), 1);
});
