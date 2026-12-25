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
import {
  normalizeCoverPath,
  normalizeVolumeStatus,
  updateVolumeEntity,
  VOLUME_COVER_PATH_ERROR,
  VOLUME_STATUS_ERROR,
  VOLUME_STATUSES,
  VolumeValidationError,
} from '../src/lib/volume-entity.js';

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

/**
 * volumes.status 的老库补列：
 * 老的 volumes 表（无 status）打开时由 ensureColumn 幂等补出该列，
 * 既有卷行一条不丢（status 为 NULL = 未设置），重复打开无副作用。
 */
test('老库升级会补上 volumes.status 列，既有卷行不丢', (t) => {
  closeDb();
  const dir = mkdtempSync(join(tmpdir(), 'lingwen-volume-status-'));
  const file = join(dir, 'legacy-volume-status.db');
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
    target_word_count INTEGER,
    match_key TEXT NOT NULL,
    created_at TEXT,
    updated_at TEXT
  )`);
  // 老库已完成卷实体回填（真实老库即此形态），避免 backfill 把下面的既有卷行清掉。
  legacy.exec('CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT)');
  legacy.exec("INSERT INTO app_settings (key, value) VALUES ('volume_entities_v1', '1')");
  legacy.exec(
    `INSERT INTO volumes (book_id, seq, title, summary, target_word_count, match_key, created_at, updated_at)
     VALUES (1, 0, '卷一', '旧简介', 80000, '卷一', datetime('now'), datetime('now'))`,
  );
  legacy.close();

  const db = initDb(file);
  const columns = db
    .prepare('PRAGMA table_info(volumes)')
    .all()
    .map((row) => row.name);
  assert.ok(
    columns.includes('status'),
    `volumes 应补出 status 列，实际：${columns.join(', ')}`,
  );
  const row = db.prepare('SELECT title, summary, target_word_count, status FROM volumes').get();
  assert.equal(row.title, '卷一');
  assert.equal(row.summary, '旧简介');
  assert.equal(row.target_word_count, 80000);
  // 补列后既有卷行的状态是 NULL（= 未设置），历史数据不被默认值覆盖
  assert.equal(row.status, null);

  // 幂等：再打开一次不报错、不丢列、不丢数据
  closeDb();
  const again = initDb(file);
  const againColumns = again
    .prepare('PRAGMA table_info(volumes)')
    .all()
    .map((r) => r.name);
  assert.ok(againColumns.includes('status'));
  assert.equal(
    again.prepare('SELECT COUNT(*) AS n FROM volumes WHERE title = ?').get('卷一').n,
    1,
  );
});

test('normalizeVolumeStatus：合法值原样返回，null 清空，其余值抛 VolumeValidationError', () => {
  assert.deepEqual([...VOLUME_STATUSES], ['planning', 'writing', 'finalized']);
  assert.equal(normalizeVolumeStatus(null), null);
  for (const value of ['planning', 'writing', 'finalized']) {
    assert.equal(normalizeVolumeStatus(value), value);
  }
  // 首尾空白宽容（与项目其它文本字段口径一致）
  assert.equal(normalizeVolumeStatus('  writing  '), 'writing');

  const badValues = [
    undefined,
    '',
    '   ',
    'draft',
    'done',
    'PLANNING',
    'planning,writing',
    'unknown',
    0,
    1,
    true,
    false,
    {},
    { status: 'planning' },
    [],
    ['planning'],
  ];
  for (const bad of badValues) {
    assert.throws(
      () => normalizeVolumeStatus(bad),
      (err) => err instanceof VolumeValidationError && err.message === VOLUME_STATUS_ERROR,
      `${JSON.stringify(bad)} 应校验失败`,
    );
  }
});

test('updateVolumeEntity 读写 status，非法值校验失败且不落库', (t) => {
  closeDb();
  initDb(':memory:');
  t.after(() => closeDb());
  const book = createBook({ title: '卷状态' });
  const bookId = Number(book.id);
  createChapter({ bookId, seq: 1, title: 'A', volume: '卷一' });
  createChapter({ bookId, seq: 2, title: 'B', volume: '卷二' });

  const volumes = listVolumes(bookId);
  assert.equal(volumes.length, 2);
  // 未设置时是 null
  assert.equal(volumes[0].status, null);
  assert.equal(volumes[1].status, null);
  const volumeId = Number(volumes[0].id);
  const otherId = Number(volumes[1].id);

  // 三个合法值都能写入并读回
  for (const value of ['planning', 'writing', 'finalized']) {
    assert.equal(updateVolumeEntity(volumeId, { status: value }).status, value);
    assert.equal(listVolumes(bookId)[0].status, value);
  }
  assert.equal(updateVolumeEntity(volumeId, { status: '  writing  ' }).status, 'writing');

  // 写其它字段不影响已设的 status；写 status 也不丢目标字数
  updateVolumeEntity(volumeId, { targetWordCount: 120000 });
  const summary = updateVolumeEntity(volumeId, { summary: '新简介' });
  assert.equal(summary.summary, '新简介');
  assert.equal(summary.status, 'writing');
  assert.equal(summary.target_word_count, 120000);

  // null 清空状态（= 未设置）
  assert.equal(updateVolumeEntity(volumeId, { status: null }).status, null);
  assert.equal(listVolumes(bookId)[0].status, null);

  updateVolumeEntity(volumeId, { status: 'finalized' });
  const badValues = ['draft', 'done', '', '   ', 'PLANNING', 1, true, {}, [], ['writing']];
  for (const bad of badValues) {
    assert.throws(
      () => updateVolumeEntity(volumeId, { status: bad }),
      (err) => err instanceof VolumeValidationError && err.message === VOLUME_STATUS_ERROR,
      `${JSON.stringify(bad)} 应校验失败`,
    );
  }

  // 非法值不落库，也不影响其它卷
  const after = listVolumes(bookId);
  assert.equal(after[0].status, 'finalized');
  assert.equal(after[1].status, null);
  assert.equal(Number(after[1].id), otherId);
});

test('混合 patch：targetWordCount 合法而 status 非法时整条不落库', (t) => {
  closeDb();
  initDb(':memory:');
  t.after(() => closeDb());
  const book = createBook({ title: '卷状态混合校验' });
  const bookId = Number(book.id);
  createChapter({ bookId, seq: 1, title: 'A', volume: '卷一' });
  const volumeId = Number(listVolumes(bookId)[0].id);

  updateVolumeEntity(volumeId, { status: 'planning', targetWordCount: 30000 });
  assert.throws(
    () => updateVolumeEntity(volumeId, { targetWordCount: 99999, status: 'nope' }),
    VolumeValidationError,
  );
  const current = listVolumes(bookId)[0];
  assert.equal(current.target_word_count, 30000);
  assert.equal(current.status, 'planning');
});

/**
 * volumes.cover_path 的老库补列：
 * 老的 volumes 表（无 cover_path）打开时由 ensureColumn 幂等补出该列，
 * 既有卷行一条不丢（cover_path 为 NULL = 无封面），重复打开无副作用。
 */
test('老库升级会补上 volumes.cover_path 列，既有卷行不丢', (t) => {
  closeDb();
  const dir = mkdtempSync(join(tmpdir(), 'lingwen-volume-cover-'));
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
    target_word_count INTEGER,
    status TEXT,
    match_key TEXT NOT NULL,
    created_at TEXT,
    updated_at TEXT
  )`);
  // 老库已完成卷实体回填（真实老库即此形态），避免 backfill 把下面的既有卷行清掉。
  legacy.exec('CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT)');
  legacy.exec("INSERT INTO app_settings (key, value) VALUES ('volume_entities_v1', '1')");
  legacy.exec(
    `INSERT INTO volumes (book_id, seq, title, summary, target_word_count, status, match_key, created_at, updated_at)
     VALUES (1, 0, '卷一', '旧简介', 80000, 'writing', '卷一', datetime('now'), datetime('now'))`,
  );
  legacy.close();

  const db = initDb(file);
  const columns = db
    .prepare('PRAGMA table_info(volumes)')
    .all()
    .map((row) => row.name);
  assert.ok(
    columns.includes('cover_path'),
    `volumes 应补出 cover_path 列，实际：${columns.join(', ')}`,
  );
  const row = db
    .prepare('SELECT title, summary, target_word_count, status, cover_path FROM volumes')
    .get();
  assert.equal(row.title, '卷一');
  assert.equal(row.summary, '旧简介');
  assert.equal(row.target_word_count, 80000);
  assert.equal(row.status, 'writing');
  // 补列后既有卷行没有封面（NULL）
  assert.equal(row.cover_path, null);

  // 幂等：再打开一次不报错、不丢列、不丢数据
  closeDb();
  const again = initDb(file);
  const againColumns = again
    .prepare('PRAGMA table_info(volumes)')
    .all()
    .map((r) => r.name);
  assert.ok(againColumns.includes('cover_path'));
  assert.equal(
    again.prepare('SELECT COUNT(*) AS n FROM volumes WHERE title = ?').get('卷一').n,
    1,
  );
});

test('normalizeCoverPath：只收相对路径，null / 空串清空，绝对路径与 .. 抛错', () => {
  // null / 空串 / 纯空白 → 清空封面
  assert.equal(normalizeCoverPath(null), null);
  assert.equal(normalizeCoverPath(''), null);
  assert.equal(normalizeCoverPath('   '), null);
  // 合法相对路径原样（剔首尾空白），反斜杠归成 /
  assert.equal(normalizeCoverPath('public/covers/vol1.jpg'), 'public/covers/vol1.jpg');
  assert.equal(normalizeCoverPath('  public/covers/vol1.jpg  '), 'public/covers/vol1.jpg');
  assert.equal(normalizeCoverPath('public\\covers\\vol1.jpg'), 'public/covers/vol1.jpg');
  assert.equal(normalizeCoverPath('covers/v1.png'), 'covers/v1.png');

  const badValues = [
    // 绝对路径（POSIX / Windows 盘符 / UNC）
    '/etc/passwd',
    '/public/covers/vol1.jpg',
    '\\public\\covers\\vol1.jpg',
    '\\\\host\\share\\vol1.jpg',
    'C:\\covers\\vol1.jpg',
    'c:/covers/vol1.jpg',
    // 目录穿越 / 含 ..
    '..',
    '../vol1.jpg',
    'public/../../etc/passwd',
    'public/covers/../../secret.jpg',
    'public\\..\\secret.jpg',
    'public/covers/vol..1.jpg',
    // NUL 字符
    'public/covers/vol1.jpg\u0000.png',
    // 类型非法
    undefined,
    0,
    1,
    true,
    false,
    {},
    { coverPath: 'public/covers/vol1.jpg' },
    [],
    ['public/covers/vol1.jpg'],
  ];
  for (const bad of badValues) {
    assert.throws(
      () => normalizeCoverPath(bad),
      (err) => err instanceof VolumeValidationError && err.message === VOLUME_COVER_PATH_ERROR,
      `${JSON.stringify(bad)} 应校验失败`,
    );
  }
});

test('updateVolumeEntity 读写 coverPath，非法路径校验失败且不落库', (t) => {
  closeDb();
  initDb(':memory:');
  t.after(() => closeDb());
  const book = createBook({ title: '卷封面' });
  const bookId = Number(book.id);
  createChapter({ bookId, seq: 1, title: 'A', volume: '卷一' });
  createChapter({ bookId, seq: 2, title: 'B', volume: '卷二' });

  const volumes = listVolumes(bookId);
  assert.equal(volumes.length, 2);
  // 未设置时是 null，且字段名是 camelCase 的 coverPath
  assert.equal(volumes[0].coverPath, null);
  assert.equal(volumes[1].coverPath, null);
  const volumeId = Number(volumes[0].id);
  const otherId = Number(volumes[1].id);

  // 写入合法相对路径并读回
  assert.equal(
    updateVolumeEntity(volumeId, { coverPath: 'public/covers/vol1.jpg' }).coverPath,
    'public/covers/vol1.jpg',
  );
  assert.equal(listVolumes(bookId)[0].coverPath, 'public/covers/vol1.jpg');

  // 写其它字段不影响已设的封面；写封面也不丢其它字段
  updateVolumeEntity(volumeId, { targetWordCount: 120000, status: 'writing' });
  const summary = updateVolumeEntity(volumeId, { summary: '新简介' });
  assert.equal(summary.summary, '新简介');
  assert.equal(summary.coverPath, 'public/covers/vol1.jpg');
  assert.equal(summary.target_word_count, 120000);
  assert.equal(summary.status, 'writing');

  // null / 空串清空封面
  assert.equal(updateVolumeEntity(volumeId, { coverPath: null }).coverPath, null);
  assert.equal(listVolumes(bookId)[0].coverPath, null);
  updateVolumeEntity(volumeId, { coverPath: '  ' });
  assert.equal(listVolumes(bookId)[0].coverPath, null);
  updateVolumeEntity(volumeId, { coverPath: 'public/covers/vol1.jpg' });

  const badValues = [
    '/etc/passwd',
    '../secret.jpg',
    'public/../../secret.jpg',
    'C:\\covers\\vol1.jpg',
    1,
    true,
    {},
    [],
  ];
  for (const bad of badValues) {
    assert.throws(
      () => updateVolumeEntity(volumeId, { coverPath: bad }),
      (err) => err instanceof VolumeValidationError && err.message === VOLUME_COVER_PATH_ERROR,
      `${JSON.stringify(bad)} 应校验失败`,
    );
  }

  // 非法路径不落库，也不影响其它卷
  const after = listVolumes(bookId);
  assert.equal(after[0].coverPath, 'public/covers/vol1.jpg');
  assert.equal(after[1].coverPath, null);
  assert.equal(Number(after[1].id), otherId);
});

test('混合 patch：coverPath 非法时同一请求里的其它字段也不落库', (t) => {
  closeDb();
  initDb(':memory:');
  t.after(() => closeDb());
  const book = createBook({ title: '卷封面混合校验' });
  const bookId = Number(book.id);
  createChapter({ bookId, seq: 1, title: 'A', volume: '卷一' });
  const volumeId = Number(listVolumes(bookId)[0].id);

  updateVolumeEntity(volumeId, { coverPath: 'public/covers/vol1.jpg', status: 'planning' });
  assert.throws(
    () =>
      updateVolumeEntity(volumeId, {
        summary: '不应该写入',
        status: 'writing',
        coverPath: '../secret.jpg',
      }),
    VolumeValidationError,
  );
  const current = listVolumes(bookId)[0];
  assert.equal(current.coverPath, 'public/covers/vol1.jpg');
  assert.equal(current.status, 'planning');
  assert.notEqual(current.summary, '不应该写入');
});

