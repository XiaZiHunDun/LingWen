import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import BetterSqlite3 from 'better-sqlite3';

import { closeDb, initDb } from '../src/lib/db.js';
import {
  createBook,
  createChapter,
  getChapter,
  listVolumes,
  renameVolume,
  updateChapter,
} from '../src/lib/repo.js';

test('createChapter / updateChapter 读写 volume', (t) => {
  closeDb();
  initDb(':memory:');
  t.after(() => closeDb());
  const book = createBook({ title: '卷测试' });
  const chapter = createChapter({
    bookId: Number(book.id),
    title: '第一章',
    content: '正文',
    volume: '第一卷 风起',
  });
  assert.equal(chapter.volume, '第一卷 风起');
  assert.equal(getChapter(Number(chapter.id)).volume, '第一卷 风起');
  const cleared = updateChapter(Number(chapter.id), { volume: null });
  assert.equal(cleared.volume, null);
  assert.equal(getChapter(Number(chapter.id)).volume, null);
});

test('老库升级会补上 chapters.volume 列', (t) => {
  closeDb();
  const dir = mkdtempSync(join(tmpdir(), 'lingwen-volume-'));
  const file = join(dir, 'legacy.db');
  t.after(() => {
    closeDb();
    rmSync(dir, { recursive: true, force: true });
  });
  const legacy = new BetterSqlite3(file);
  legacy.exec(`CREATE TABLE chapters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    book_id INTEGER,
    seq INTEGER,
    title TEXT,
    content TEXT,
    word_count INTEGER,
    summary TEXT,
    status TEXT,
    created_at TEXT,
    updated_at TEXT
  )`);
  legacy.close();
  const db = initDb(file);
  const columns = db
    .prepare('PRAGMA table_info(chapters)')
    .all()
    .map((row) => row.name);
  assert.ok(columns.includes('volume'), `chapters 应补出 volume 列，实际：${columns.join(', ')}`);
  assert.ok(
    columns.includes('volume_id'),
    `chapters 应补出 volume_id 列，实际：${columns.join(', ')}`,
  );
});

test('listVolumes 与章节 volume 同步出卷实体与 volumeId', (t) => {
  closeDb();
  initDb(':memory:');
  t.after(() => closeDb());
  const book = createBook({ title: '实体卷' });
  const bookId = Number(book.id);
  const c1 = createChapter({ bookId, seq: 1, title: 'A', volume: '卷一' });
  createChapter({ bookId, seq: 2, title: 'B', volume: '卷二' });
  const volumes = listVolumes(bookId);
  assert.equal(volumes.length, 2);
  assert.equal(volumes[0].title, '卷一');
  assert.equal(volumes[1].title, '卷二');
  const refreshed = getChapter(Number(c1.id));
  assert.equal(refreshed.volumeId, volumes[0].id);
  renameVolume(bookId, '卷一', '卷一·改');
  const afterRename = listVolumes(bookId);
  assert.equal(afterRename[0].title, '卷一·改');
});
