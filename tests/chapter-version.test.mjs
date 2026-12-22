import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import Database from 'better-sqlite3';

import { closeDb, initDb } from '../src/lib/db.js';
import {
  createBook,
  createChapter,
  createChapterRevision,
  getChapter,
  renameVolume,
  restoreChapterRevision,
  setChaptersVolume,
  updateChapter,
  updateChapterIfVersion,
} from '../src/lib/repo.js';

/**
 * db.js 采用单例连接：每个用例先 closeDb()，再 initDb(':memory:') 打开全新内存库，
 * 用例结束后再 closeDb()（与 tests/db.test.mjs 写法一致）。
 *
 * @param {import('node:test').TestContext} t
 * @returns {{ bookId: number, chapterId: number }}
 */
function freshBookAndChapter(t) {
  closeDb();
  initDb(':memory:');
  t.after(() => closeDb());
  const book = createBook({ title: '版本号测试' });
  const chapter = createChapter({ bookId: book.id, title: '第一章', content: '初始正文' });
  return { bookId: book.id, chapterId: chapter.id };
}

test('新建章节默认 version = 1', (t) => {
  const { chapterId } = freshBookAndChapter(t);
  assert.equal(getChapter(chapterId).version, 1);
});

test('updateChapter：改正文后 version +1，返回行里就是新版本号', (t) => {
  const { chapterId } = freshBookAndChapter(t);

  const once = updateChapter(chapterId, { content: '改了一次' });
  assert.equal(once.version, 2);
  assert.equal(getChapter(chapterId).version, 2);

  const twice = updateChapter(chapterId, { content: '改了两次' });
  assert.equal(twice.version, 3);
});

test('updateChapter：只改元数据（title / status / seq）同样 version +1', (t) => {
  const { chapterId } = freshBookAndChapter(t);

  assert.equal(updateChapter(chapterId, { title: '改标题' }).version, 2);
  assert.equal(updateChapter(chapterId, { status: 'final' }).version, 3);
  assert.equal(updateChapter(chapterId, { seq: 5 }).version, 4);
});

test('updateChapter：空 patch（只刷 updated_at）也 version +1', (t) => {
  const { chapterId } = freshBookAndChapter(t);
  assert.equal(updateChapter(chapterId, {}).version, 2);
});

test('updateChapterIfVersion：版本匹配时写入并 +1，过期版本返回冲突且不覆盖', (t) => {
  const { chapterId } = freshBookAndChapter(t);
  const initial = getChapter(chapterId);
  assert.equal(initial.version, 1);

  const saved = updateChapterIfVersion(chapterId, { content: '版本匹配的修改' }, 1);
  assert.equal(saved.ok, true);
  assert.equal(saved.chapter.version, 2);
  assert.equal(getChapter(chapterId).content, '版本匹配的修改');

  // 另一个页面还拿着旧版本 1 来保存：必须冲突，且正文保持第一次写入的结果。
  const stale = updateChapterIfVersion(chapterId, { content: '过期版本的覆盖' }, 1);
  assert.equal(stale.ok, false);
  assert.equal(stale.reason, 'conflict');
  assert.equal(stale.chapter.version, 2);
  assert.equal(stale.chapter.content, '版本匹配的修改');
  assert.equal(getChapter(chapterId).content, '版本匹配的修改');

  const missing = updateChapterIfVersion(999999, { content: 'x' }, 1);
  assert.equal(missing.ok, false);
  assert.equal(missing.reason, 'not_found');
});

test('renameVolume / setChaptersVolume 改卷名时 version +1', (t) => {
  const { bookId, chapterId } = freshBookAndChapter(t);
  updateChapter(chapterId, { volume: '第一卷' });

  const before = getChapter(chapterId).version;
  renameVolume(bookId, '第一卷', '第一卷 风起');
  assert.equal(getChapter(chapterId).volume, '第一卷 风起');
  assert.equal(getChapter(chapterId).version, before + 1);

  const mid = getChapter(chapterId).version;
  setChaptersVolume(bookId, [chapterId], '第二卷');
  assert.equal(getChapter(chapterId).volume, '第二卷');
  assert.equal(getChapter(chapterId).version, mid + 1);
});

test('restoreChapterRevision 回滚正文时 version +1', (t) => {
  const { chapterId } = freshBookAndChapter(t);
  const rev = createChapterRevision({ chapterId, content: '旧正文快照', source: 'manual' });
  const before = getChapter(chapterId).version;

  const restored = restoreChapterRevision(rev.id);
  assert.equal(restored.content, '旧正文快照');
  assert.equal(restored.version, before + 1);
});

test('老库迁移：chapters 缺 version 列时自动补列，既有行默认 1，且可继续自增', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lingwen-version-'));
  const file = join(dir, 'legacy.db');
  t.after(() => {
    closeDb();
    rmSync(dir, { recursive: true, force: true });
  });

  // 手工造一个「老库」：chapters 表没有 version 列，里面已有一条章节数据。
  const raw = new Database(file);
  raw.exec(`
    CREATE TABLE books (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT,
      created_at TEXT,
      updated_at TEXT
    );
    CREATE TABLE chapters (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      book_id INTEGER NOT NULL,
      outline_id INTEGER,
      seq INTEGER,
      title TEXT,
      content TEXT,
      word_count INTEGER DEFAULT 0,
      summary TEXT,
      status TEXT,
      volume TEXT,
      created_at TEXT,
      updated_at TEXT
    );
    INSERT INTO books (id, title) VALUES (1, '旧书');
    INSERT INTO chapters (id, book_id, title, content) VALUES (1, 1, '旧章', '旧正文');
  `);
  raw.close();

  closeDb();
  const db = initDb(file);
  const columnNames = db.pragma('table_info(chapters)').map((col) => col.name);
  assert.ok(columnNames.includes('version'), `迁移后应存在 version 列，实际：${columnNames.join(', ')}`);

  const legacy = db.prepare('SELECT version FROM chapters WHERE id = 1').get();
  assert.equal(legacy.version, 1, '既有行补列后 version 默认 1');

  const updated = updateChapter(1, { content: '迁移后再写一次' });
  assert.equal(updated.version, 2);
});
