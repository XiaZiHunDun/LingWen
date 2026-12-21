import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import BetterSqlite3 from 'better-sqlite3';

import {
  DEFAULT_BACKUP_DIR,
  backupNow,
  ensureDailyBackup,
  hasBackupToday,
  listBackups,
  pruneBackups,
  resolveBackupDir,
  resolveKeep,
  scheduleStartupBackup,
} from '../src/lib/backup.js';
import { closeDb, getDb, initDb } from '../src/lib/db.js';

/**
 * 准备隔离环境：临时库 + 临时备份目录，并通过环境变量配置备份目录与保留份数。
 * 用例结束后恢复环境变量、关闭连接、删除临时目录。
 *
 * @param {import('node:test').TestContext} t
 * @param {{ keep?: string | null }} [options]
 */
function setup(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'lingwen-backup-'));
  const dbPath = join(root, 'lingwen.db');
  const backupDir = join(root, 'backups');

  const prevDir = process.env.LINGWEN_BACKUP_DIR;
  const prevKeep = process.env.LINGWEN_BACKUP_KEEP;
  process.env.LINGWEN_BACKUP_DIR = backupDir;
  if (options.keep === null) delete process.env.LINGWEN_BACKUP_KEEP;
  else process.env.LINGWEN_BACKUP_KEEP = options.keep ?? '7';

  closeDb();
  initDb(dbPath);

  t.after(() => {
    closeDb();
    if (prevDir === undefined) delete process.env.LINGWEN_BACKUP_DIR;
    else process.env.LINGWEN_BACKUP_DIR = prevDir;
    if (prevKeep === undefined) delete process.env.LINGWEN_BACKUP_KEEP;
    else process.env.LINGWEN_BACKUP_KEEP = prevKeep;
    rmSync(root, { recursive: true, force: true });
  });

  return { root, dbPath, backupDir };
}

/** 往库里写一条书 + 一章，返回书名。 */
function seed() {
  const db = getDb();
  const info = db
    .prepare('INSERT INTO books (title, genre, created_at) VALUES (?, ?, ?)')
    .run('备份测试书', '玄幻', '2026-01-01T00:00:00.000Z');
  db.prepare(
    'INSERT INTO chapters (book_id, seq, title, content, word_count) VALUES (?, ?, ?, ?, ?)',
  ).run(info.lastInsertRowid, 1, '第一章', '正文内容', 4);
  return Number(info.lastInsertRowid);
}

/** 用独立连接读取某个 SQLite 文件里的书名列表。 */
function readBookTitles(file) {
  const db = new BetterSqlite3(file, { readonly: true });
  try {
    return db
      .prepare('SELECT title FROM books ORDER BY id')
      .all()
      .map((row) => row.title);
  } finally {
    db.close();
  }
}

/** 列出目录下的文件名；目录不存在时返回空数组（只读，不创建目录）。 */
function listDirNames(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

test('backupNow 生成命名规范的备份文件，且内容是 WAL 模式下的一致快照', (t) => {
  const { backupDir } = setup(t);

  // 主库确认处于 WAL 模式（WAL 下未 checkpoint 的数据也必须进入备份）。
  assert.equal(getDb().pragma('journal_mode', { simple: true }), 'wal');
  seed();

  const result = backupNow();

  assert.equal(result.ok, true);
  assert.match(result.name, /^lingwen-\d{8}-\d{6}\.db$/);
  assert.equal(result.path, join(backupDir, result.name));
  assert.equal(existsSync(result.path), true);
  assert.ok(result.size > 0, `备份文件大小应大于 0，实际 ${result.size}`);
  assert.equal(result.keep, 7);
  assert.deepEqual(result.removed, []);

  // 备份文件是可直接打开且数据完整的数据库。
  assert.deepEqual(readBookTitles(result.path), ['备份测试书']);
  const restored = new BetterSqlite3(result.path, { readonly: true });
  try {
    assert.equal(
      restored.prepare('SELECT COUNT(*) AS n FROM chapters').get().n,
      1,
      '备份应包含章节目录中的行',
    );
  } finally {
    restored.close();
  }
});

test('listBackups 返回名称、大小、时间，按最新在前排序', (t) => {
  setup(t);
  seed();

  backupNow({ now: new Date(2026, 0, 1, 10, 0, 0) });
  backupNow({ now: new Date(2026, 0, 2, 10, 0, 0) });

  const items = listBackups();
  assert.equal(items.length, 2);
  assert.deepEqual(
    items.map((item) => item.name),
    ['lingwen-20260102-100000.db', 'lingwen-20260101-100000.db'],
  );
  for (const item of items) {
    assert.ok(item.size > 0);
    assert.ok(!Number.isNaN(Date.parse(item.createdAt)), 'createdAt 应是可解析的时间');
  }
});

test('LINGWEN_BACKUP_DIR 覆盖备份目录，默认值不在其中', (t) => {
  // 默认的 data/backups 里可能已经有用户的历史备份，因此不假设它为空：
  // 这里只记录测试开始前的文件名集合，测试结束后断言「没有新增文件」。
  const defaultDir = DEFAULT_BACKUP_DIR;
  const beforeDefault = new Set(listDirNames(defaultDir));

  const { backupDir } = setup(t);

  assert.equal(resolveBackupDir(), backupDir);

  const result = backupNow();
  assert.equal(result.dir, backupDir);
  assert.equal(result.path, join(backupDir, result.name));
  assert.equal(existsSync(result.path), true, '备份应写入 LINGWEN_BACKUP_DIR 指定的临时目录');

  assert.equal(readdirSync(backupDir).length, 1);

  // 未使用默认的 data/backups 目录：测试没有往其中新增任何文件。
  const afterDefault = listDirNames(defaultDir);
  const added = afterDefault.filter((name) => !beforeDefault.has(name));
  assert.deepEqual(
    added,
    [],
    `测试不应往默认目录 ${defaultDir} 新增文件，实际新增：${added.join(', ')}`,
  );
});

test('LINGWEN_BACKUP_KEEP 控制保留份数，更旧的备份被清理', (t) => {
  setup(t, { keep: '2' });
  seed();

  assert.equal(resolveKeep(), 2);

  for (let day = 1; day <= 5; day += 1) {
    backupNow({ now: new Date(2026, 0, day, 9, 0, 0) });
  }

  const remaining = listBackups().map((item) => item.name);
  assert.deepEqual(remaining, [
    'lingwen-20260105-090000.db',
    'lingwen-20260104-090000.db',
  ]);
  assert.equal(readdirSync(join(process.env.LINGWEN_BACKUP_DIR)).length, 2);

  // 保留的文件仍然可读。
  assert.deepEqual(
    readBookTitles(join(process.env.LINGWEN_BACKUP_DIR, remaining[0])),
    ['备份测试书'],
  );
});

test('保留份数缺省为 7（未设置或非法值时回退）', (t) => {
  setup(t, { keep: null });
  assert.equal(process.env.LINGWEN_BACKUP_KEEP, undefined);
  assert.equal(resolveKeep(), 7);

  process.env.LINGWEN_BACKUP_KEEP = 'abc';
  assert.equal(resolveKeep(), 7);

  process.env.LINGWEN_BACKUP_KEEP = '0';
  assert.equal(resolveKeep(), 7);

  process.env.LINGWEN_BACKUP_KEEP = '3';
  assert.equal(resolveKeep(), 3);
});

test('保留份数为 1 时只留最新一份；同秒多次备份按序号判定新旧', (t) => {
  setup(t, { keep: '1' });
  seed();

  const now = new Date(2026, 1, 1, 12, 30, 45);
  const first = backupNow({ now });
  const second = backupNow({ now });
  const third = backupNow({ now });

  assert.equal(first.name, 'lingwen-20260201-123045.db');
  assert.equal(second.name, 'lingwen-20260201-123045-2.db');
  assert.equal(third.name, 'lingwen-20260201-123045-3.db');

  // keep=1：只保留最后生成的那份（同一秒内按序号判定，而不是按文件名字符串）。
  assert.deepEqual(
    listBackups().map((item) => item.name),
    ['lingwen-20260201-123045-3.db'],
  );
  assert.deepEqual(second.removed, ['lingwen-20260201-123045.db']);
  assert.deepEqual(third.removed, ['lingwen-20260201-123045-2.db']);
});

test('pruneBackups 只清理备份文件，不动目录里的其它文件', (t) => {
  const { backupDir } = setup(t, { keep: '7' });
  seed();

  backupNow({ now: new Date(2026, 2, 1, 8, 0, 0) });
  backupNow({ now: new Date(2026, 2, 2, 8, 0, 0) });
  writeFileSync(join(backupDir, 'notes.txt'), '不要删我');

  const removed = pruneBackups(backupDir, 1);
  assert.deepEqual(removed, ['lingwen-20260301-080000.db']);
  assert.equal(existsSync(join(backupDir, 'notes.txt')), true);
  assert.deepEqual(
    listBackups(backupDir).map((item) => item.name),
    ['lingwen-20260302-080000.db'],
  );
});

test('ensureDailyBackup 当天只备份一次，跨天后再次备份', (t) => {
  setup(t, { keep: '7' });
  seed();

  const day1 = new Date(2026, 3, 1, 9, 0, 0);
  assert.equal(hasBackupToday(undefined, day1), false);

  const first = ensureDailyBackup({ now: day1 });
  assert.equal('skipped' in first, false);
  assert.match(first.name, /^lingwen-20260401-090000\.db$/);
  assert.equal(hasBackupToday(undefined, day1), true);

  // 同一天再次调用：跳过，不产生新文件。
  const second = ensureDailyBackup({ now: new Date(2026, 3, 1, 23, 59, 59) });
  assert.equal(second.skipped, true);
  assert.equal(listBackups().length, 1);

  // 第二天：重新备份。
  const third = ensureDailyBackup({ now: new Date(2026, 3, 2, 0, 0, 1) });
  assert.equal('skipped' in third, false);
  assert.equal(listBackups().length, 2);
});

test('scheduleStartupBackup 立即返回（不阻塞启动），后台补一次当天备份', async (t) => {
  setup(t, { keep: '7' });
  seed();

  const startedAt = Date.now();
  scheduleStartupBackup();
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 50, `调度应立即返回，实际耗时 ${elapsed}ms`);
  // 同步阶段还没有开始写备份文件：备份被推到后台事件循环里。
  assert.equal(listBackups().length, 0);

  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(listBackups().length, 1, '后台应补出当天的一次备份');

  // 再调度一次：当天已有备份，不重复生成。
  scheduleStartupBackup();
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(listBackups().length, 1);
});
