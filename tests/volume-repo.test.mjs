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
import { updateVolumeEntity } from '../src/lib/volume-entity.js';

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

/**
 * volumes.target_word_count 的老库补列：
 * 老的 volumes 表（无 target_word_count）打开时由 ensureColumn 幂等补出该列，
 * 既有卷行一条不丢（target_word_count 为 NULL = 未设置目标），重复打开无副作用。
 */
test('老库升级会补上 volumes.target_word_count 列，既有卷行不丢', (t) => {
  closeDb();
  const dir = mkdtempSync(join(tmpdir(), 'lingwen-volume-target-'));
  const file = join(dir, 'legacy-volumes.db');
  t.after(() => {
    closeDb();
    rmSync(dir, { recursive: true, force: true });
  });

  const legacy = new BetterSqlite3(file);
  legacy.exec(`CREATE TABLE volumes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    book_id INTEGER NOT NULL,
    seq INTEGER DEFAULT 0,
    title TEXT NOT NULL,
    summary TEXT,
    match_key TEXT NOT NULL,
    created_at TEXT,
    updated_at TEXT
  )`);
  // 老库已完成卷实体回填（真实老库即此形态），避免 backfill 把下面的既有卷行清掉。
  legacy.exec('CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT)');
  legacy.exec("INSERT INTO app_settings (key, value) VALUES ('volume_entities_v1', '1')");
  legacy.exec(
    `INSERT INTO volumes (book_id, seq, title, summary, match_key, created_at, updated_at)
     VALUES (1, 0, '卷一', '旧简介', '卷一', datetime('now'), datetime('now'))`,
  );
  legacy.close();

  const db = initDb(file);
  const columns = db
    .prepare('PRAGMA table_info(volumes)')
    .all()
    .map((row) => row.name);
  assert.ok(
    columns.includes('target_word_count'),
    `volumes 应补出 target_word_count 列，实际：${columns.join(', ')}`,
  );
  const row = db.prepare('SELECT title, summary, target_word_count FROM volumes').get();
  assert.equal(row.title, '卷一');
  assert.equal(row.summary, '旧简介');
  assert.equal(row.target_word_count, null);

  // 幂等：再打开一次不报错、不丢列、不丢数据
  closeDb();
  const again = initDb(file);
  const againColumns = again
    .prepare('PRAGMA table_info(volumes)')
    .all()
    .map((r) => r.name);
  assert.ok(againColumns.includes('target_word_count'));
  assert.equal(
    again.prepare('SELECT COUNT(*) AS n FROM volumes WHERE title = ?').get('卷一').n,
    1,
  );
});

test('updateVolumeEntity 读写 target_word_count，非法值校验失败且不落库', (t) => {
  closeDb();
  initDb(':memory:');
  t.after(() => closeDb());
  const book = createBook({ title: '卷目标字数' });
  const bookId = Number(book.id);
  createChapter({ bookId, seq: 1, title: 'A', volume: '卷一' });
  createChapter({ bookId, seq: 2, title: 'B', volume: '卷二' });

  const volumes = listVolumes(bookId);
  assert.equal(volumes.length, 2);
  // 未设置时为空
  assert.equal(volumes[0].target_word_count, null);
  const volumeId = Number(volumes[0].id);
  const otherId = Number(volumes[1].id);

  // 写入正整数
  const set = updateVolumeEntity(volumeId, { targetWordCount: 120000 });
  assert.equal(set.target_word_count, 120000);
  assert.equal(listVolumes(bookId)[0].target_word_count, 120000);

  // 整数字符串也接受（与项目其它数值字段口径一致）
  assert.equal(updateVolumeEntity(volumeId, { targetWordCount: '80000' }).target_word_count, 80000);
  // 0 是合法值（>= 0），不当作清空
  assert.equal(updateVolumeEntity(volumeId, { targetWordCount: 0 }).target_word_count, 0);

  // 写其它字段不影响已设的目标字数
  const summary = updateVolumeEntity(volumeId, { summary: '新简介' });
  assert.equal(summary.summary, '新简介');
  assert.equal(summary.target_word_count, 0);

  // null 清空目标
  assert.equal(updateVolumeEntity(volumeId, { targetWordCount: null }).target_word_count, null);

  updateVolumeEntity(volumeId, { targetWordCount: 50000 });
  const badValues = [
    -1,
    -100000,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    'abc',
    '',
    '   ',
    '12.5',
    true,
    {},
    [],
  ];
  for (const bad of badValues) {
    assert.throws(
      () => updateVolumeEntity(volumeId, { targetWordCount: bad }),
      /targetWordCount/,
      `${JSON.stringify(bad)} 应校验失败`,
    );
  }

  // 非法值不落库，也不影响其它卷
  const after = listVolumes(bookId);
  assert.equal(after[0].target_word_count, 50000);
  assert.equal(after[1].target_word_count, null);
  assert.equal(Number(after[1].id), otherId);
});
