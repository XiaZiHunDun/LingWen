/**
 * 数据库自动备份（SQLite VACUUM INTO）。
 *
 * 设计要点：
 *   1. 一致性：统一用 `VACUUM INTO 'target.db'` 生成备份。它由 SQLite 自身把当前连接
 *      可见的全部内容（含尚未 checkpoint 的 WAL 页）写出为一个独立、已整理过的数据库文件，
 *      不依赖复制 db / -wal / -shm 三个文件，因此在 WAL 模式下也是逻辑一致的快照；
 *      备份过程中也不会因为打开备份文件而触发任何写锁。
 *   2. 命名：`lingwen-YYYYMMDD-HHmmss.db`（本地时间）。同一秒内重复备份时追加 `-2`、`-3`
 *      后缀，避免 VACUUM INTO 因目标已存在而报错。
 *   3. 保留策略：只保留最近 N 份（默认 7，环境变量 LINGWEN_BACKUP_KEEP 覆盖，
 *      最小 1 份），更旧的备份在每次备份成功后清理；只清理符合命名规则的文件，
 *      备份目录里的其它文件一律不动。
 *   4. 目录：默认 `data/backups`，环境变量 LINGWEN_BACKUP_DIR 覆盖。
 *   5. 启动自动备份：ensureDailyBackup() 幂等（当天已有备份则跳过），
 *      scheduleStartupBackup() 用 setImmediate + unref 在后台执行，绝不阻塞服务启动/监听。
 */

import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { getDb, initDb } from './db.js';

/** 默认备份目录（相对进程工作目录）。 */
export const DEFAULT_BACKUP_DIR = 'data/backups';

/** 默认保留份数。 */
export const DEFAULT_BACKUP_KEEP = 7;

/** 备份文件名前缀。 */
export const BACKUP_PREFIX = 'lingwen-';

/** 备份文件名规则：lingwen-YYYYMMDD-HHmmss.db，冲突时带 -N 后缀。 */
const BACKUP_NAME_RE = /^lingwen-(\d{8})-(\d{6})(?:-(\d+))?\.db$/;

/**
 * 解析备份文件名，取出排序用 key（时间戳）与同秒序号（无后缀 = 1）。
 * @param {string} name
 * @returns {{ key: string, seq: number } | null}
 */
function parseBackupName(name) {
  const matched = BACKUP_NAME_RE.exec(name);
  if (!matched) return null;
  const seq = matched[3] === undefined ? 1 : Number(matched[3]);
  return { key: `${matched[1]}-${matched[2]}`, seq: Number.isFinite(seq) ? seq : 1 };
}

/**
 * 计算某个时间戳下下一个可用的序号：没有同时间戳文件时为 1，否则为已有最大序号 + 1。
 * @param {string} dir
 * @param {string} stamp
 * @returns {number}
 */
function nextSeqForStamp(dir, stamp) {
  let max = 0;
  for (const item of listBackups(dir)) {
    const parsed = parseBackupName(item.name);
    if (!parsed || parsed.key !== stamp) continue;
    if (parsed.seq > max) max = parsed.seq;
  }
  return max + 1;
}

/** @param {number} value @param {number} [width] */
function pad(value, width = 2) {
  return String(value).padStart(width, '0');
}

/**
 * 生成 `YYYYMMDD-HHmmss` 时间戳（本地时间）。
 * @param {Date} [date]
 * @returns {string}
 */
export function formatStamp(date = new Date()) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  );
}

/**
 * 解析备份目录：显式参数 > 环境变量 LINGWEN_BACKUP_DIR > data/backups。
 * @param {unknown} [input]
 * @returns {string}
 */
export function resolveBackupDir(input) {
  const given = typeof input === 'string' && input.trim() !== '' ? input.trim() : '';
  if (given) return given;
  const fromEnv = process.env.LINGWEN_BACKUP_DIR;
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim();
  return DEFAULT_BACKUP_DIR;
}

/**
 * 解析保留份数：显式参数 > 环境变量 LINGWEN_BACKUP_KEEP > 7；非法/小于 1 的值回退默认 7。
 * @param {unknown} [input]
 * @returns {number}
 */
export function resolveKeep(input) {
  const candidates = [input, process.env.LINGWEN_BACKUP_KEEP];
  for (const raw of candidates) {
    if (raw === undefined || raw === null || raw === '') continue;
    const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
    if (Number.isFinite(n) && n >= 1) return Math.floor(n);
  }
  return DEFAULT_BACKUP_KEEP;
}

/**
 * 列出备份目录中的备份文件（按时间戳倒序，同秒按序号倒序，即最新的在前）。
 * 目录不存在时返回空数组，不抛错。
 * @param {unknown} [dirInput]
 * @returns {Array<{ name: string, path: string, size: number, createdAt: string, mtimeMs: number }>}
 */
export function listBackups(dirInput) {
  const dir = resolveBackupDir(dirInput);
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  /** @type {Array<{ name: string, path: string, size: number, createdAt: string, mtimeMs: number, key: string, seq: number }>} */
  const items = [];
  for (const name of entries) {
    if (!BACKUP_NAME_RE.test(name)) continue;
    const full = join(dir, name);
    let stat;
    try {
      stat = statSync(full);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    const parsed = parseBackupName(name);
    items.push({
      name,
      path: full,
      size: stat.size,
      createdAt: stat.mtime.toISOString(),
      mtimeMs: stat.mtimeMs,
      key: parsed ? parsed.key : '',
      seq: parsed ? parsed.seq : 0,
    });
  }
  // 按「时间戳倒序 + 同秒序号倒序」排：无后缀视为该秒的第 1 份。
  // 不能直接按文件名字符串倒序，否则 '.' 大于 '-'，会让不带后缀的最旧备份排到最前。
  items.sort((a, b) => {
    if (a.key !== b.key) return a.key < b.key ? 1 : -1;
    if (a.seq !== b.seq) return b.seq - a.seq;
    return a.name < b.name ? 1 : a.name > b.name ? -1 : 0;
  });
  return items.map(({ name, path, size, createdAt, mtimeMs }) => ({
    name,
    path,
    size,
    createdAt,
    mtimeMs,
  }));
}

/**
 * 按保留份数清理旧备份：保留最新 keep 份，删除其余。
 * @param {unknown} dirInput
 * @param {unknown} [keepInput]
 * @returns {string[]} 被删除的备份文件名
 */
export function pruneBackups(dirInput, keepInput) {
  const dir = resolveBackupDir(dirInput);
  const keep = resolveKeep(keepInput);
  const all = listBackups(dir);
  const stale = all.slice(keep);
  const removed = [];
  for (const item of stale) {
    try {
      unlinkSync(item.path);
      removed.push(item.name);
    } catch {
      // 删除失败（权限/已被外部清理）不影响本次备份结果。
    }
  }
  return removed;
}

/**
 * 取当前连接；未初始化时自动 initDb()（使用默认路径 / LINGWEN_DB_PATH）。
 * @param {import('better-sqlite3').Database | undefined} db
 * @returns {import('better-sqlite3').Database}
 */
function ensureDb(db) {
  if (db) return db;
  try {
    return getDb();
  } catch {
    return initDb();
  }
}

/**
 * 立即执行一次备份：VACUUM INTO 到备份目录，然后按保留份数清理旧备份。
 *
 * @param {object} [options]
 * @param {string} [options.dir] 备份目录（缺省走 LINGWEN_BACKUP_DIR）
 * @param {number|string} [options.keep] 保留份数（缺省走 LINGWEN_BACKUP_KEEP）
 * @param {Date} [options.now] 用于生成文件名的时间（测试用）
 * @param {import('better-sqlite3').Database} [options.db] 指定连接（缺省用当前连接）
 * @returns {{ ok: true, name: string, path: string, dir: string, size: number,
 *   createdAt: string, keep: number, removed: string[] }}
 */
export function backupNow(options = {}) {
  const dir = resolveBackupDir(options.dir);
  const keep = resolveKeep(options.keep);
  const db = ensureDb(options.db);
  const stamp = formatStamp(options.now);

  mkdirSync(dir, { recursive: true });

  // 同秒内重复备份：在已有同时间戳文件的最大序号上 +1，避免 VACUUM INTO
  // 因目标已存在而报错（即使是上一份已被保留策略清理、旧名字刚被腾空的情况）。
  let seq = nextSeqForStamp(dir, stamp);
  let name = seq === 1 ? `${BACKUP_PREFIX}${stamp}.db` : `${BACKUP_PREFIX}${stamp}-${seq}.db`;
  let target = join(dir, name);
  while (existsSync(target)) {
    seq += 1;
    name = `${BACKUP_PREFIX}${stamp}-${seq}.db`;
    target = join(dir, name);
    if (seq > 10000) throw new Error(`备份文件名冲突无法解决：${target}`);
  }

  // VACUUM INTO 由 SQLite 生成一致性快照：WAL 中未 checkpoint 的页也会被包含，
  // 且不需要额外打开/锁定主库文件，优于直接复制 db + wal + shm。
  db.prepare('VACUUM INTO ?').run(target);

  const stat = statSync(target);
  const removed = pruneBackups(dir, keep);

  return {
    ok: true,
    name,
    path: target,
    dir,
    size: stat.size,
    createdAt: stat.mtime.toISOString(),
    keep,
    removed,
  };
}

/**
 * 今天是否已经备份过（按文件名里的日期前缀判断）。
 * @param {unknown} [dirInput]
 * @param {Date} [now]
 * @returns {boolean}
 */
export function hasBackupToday(dirInput, now = new Date()) {
  const today = formatStamp(now).slice(0, 8); // YYYYMMDD
  return listBackups(dirInput).some((item) => item.name.startsWith(`${BACKUP_PREFIX}${today}-`));
}

/**
 * 幂等的每日备份：今天已有备份就跳过，否则备份一次。
 * 同步执行，可能耗时（取决于库大小），由调用方决定是否放后台。
 * @param {object} [options] 同 backupNow
 * @returns {{ skipped: true, reason: string } | ReturnType<typeof backupNow>}
 */
export function ensureDailyBackup(options = {}) {
  const dir = resolveBackupDir(options.dir);
  const now = options.now instanceof Date ? options.now : new Date();
  if (hasBackupToday(dir, now)) {
    return { skipped: true, reason: '今天的备份已存在' };
  }
  return backupNow({ ...options, dir, now });
}

/**
 * 启动时触发每日备份，但不阻塞启动流程：
 * 用 setImmediate 把同步的 VACUUM INTO 推到当前事件循环之后执行，
 * 并 unref 定时器，避免拖住进程退出；失败只记录日志，不抛出。
 *
 * @param {object} [options] 同 backupNow
 * @returns {void}
 */
export function scheduleStartupBackup(options = {}) {
  const run = () => {
    try {
      const result = ensureDailyBackup(options);
      if ('skipped' in result) return;
      console.log(`[backup] 启动自动备份完成：${result.name}（${result.size} 字节）`);
    } catch (err) {
      console.warn(
        `[backup] 启动自动备份失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  const handle = setImmediate(run);
  // Node 的 Immediate 支持 unref：备份还没跑完也不阻止进程退出。
  if (handle && typeof handle.unref === 'function') handle.unref();
}
