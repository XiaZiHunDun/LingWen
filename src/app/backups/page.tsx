'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';

/** 单个备份文件（与 GET /api/backups 返回的 backups 元素一致）。 */
interface BackupItem {
  name: string;
  size: number;
  createdAt: string;
}

/** GET /api/backups 的响应结构。 */
interface BackupListPayload {
  dir: string;
  keep: number;
  backups: BackupItem[];
}

/** POST /api/backups 返回的备份结果（用到的字段）。 */
interface BackupResult {
  name: string;
  size: number;
  createdAt: string;
  removed: string[];
}

/** 从任意 JSON 里安全取出备份列表（过滤掉字段不合法的条目）。 */
function readBackups(payload: unknown): BackupItem[] {
  if (payload === null || typeof payload !== 'object' || !('backups' in payload)) return [];
  const raw = (payload as { backups?: unknown }).backups;
  if (!Array.isArray(raw)) return [];
  const items: BackupItem[] = [];
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object') continue;
    const row = entry as Record<string, unknown>;
    if (typeof row.name !== 'string' || row.name === '') continue;
    items.push({
      name: row.name,
      size: Number.isFinite(Number(row.size)) ? Number(row.size) : 0,
      createdAt: typeof row.createdAt === 'string' ? row.createdAt : '',
    });
  }
  return items;
}

/** 从任意 JSON 里安全取出错误文案。 */
function readError(payload: unknown, fallback: string): string {
  if (payload !== null && typeof payload === 'object' && 'error' in payload) {
    const value = (payload as { error?: unknown }).error;
    if (typeof value === 'string' && value.trim() !== '') return value;
  }
  return fallback;
}

/** 从 POST 响应里取出本次生成的备份结果，字段缺失时返回 null。 */
function readBackupResult(payload: unknown): BackupResult | null {
  if (payload === null || typeof payload !== 'object' || !('backup' in payload)) return null;
  const raw = (payload as { backup?: unknown }).backup;
  if (raw === null || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  if (typeof row.name !== 'string' || row.name === '') return null;
  const removed = Array.isArray(row.removed)
    ? row.removed.filter((item): item is string => typeof item === 'string')
    : [];
  return {
    name: row.name,
    size: Number.isFinite(Number(row.size)) ? Number(row.size) : 0,
    createdAt: typeof row.createdAt === 'string' ? row.createdAt : '',
    removed,
  };
}

/** 字节数 → 人类可读体积（B / KB / MB / GB）。 */
function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

/** ISO 时间 → 本地「YYYY-MM-DD HH:mm:ss」，非法/空值回落为 '—'。 */
function formatTime(value: string): string {
  if (typeof value !== 'string' || value.trim() === '') return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export default function BackupsPage() {
  const [backups, setBackups] = useState<BackupItem[]>([]);
  const [dir, setDir] = useState('');
  const [keep, setKeep] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const loadBackups = useCallback(async (): Promise<void> => {
    try {
      const res = await fetch('/api/backups', { cache: 'no-store' });
      const data: unknown = await res.json();
      if (!res.ok) {
        setError(readError(data, '加载备份列表失败'));
        return;
      }
      const payload = data as Partial<BackupListPayload>;
      setBackups(readBackups(data));
      setDir(typeof payload.dir === 'string' ? payload.dir : '');
      setKeep(typeof payload.keep === 'number' ? payload.keep : null);
      setError(null);
    } catch {
      setError('加载备份列表失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBackups();
  }, [loadBackups]);

  async function handleBackup(): Promise<void> {
    setRunning(true);
    setMessage(null);
    try {
      const res = await fetch('/api/backups', { method: 'POST' });
      const data: unknown = await res.json();
      if (!res.ok) {
        setError(readError(data, '备份失败'));
        return;
      }
      const result = readBackupResult(data);
      setError(null);
      if (result === null) {
        setMessage('备份已完成');
      } else {
        const pruned = result.removed.length;
        setMessage(
          `已生成备份 ${result.name}（${formatSize(result.size)}）${
            pruned > 0 ? `，并按保留策略清理了 ${pruned} 份旧备份` : ''
          }`,
        );
      }
      await loadBackups();
    } catch {
      setError('备份失败');
    } finally {
      setRunning(false);
    }
  }

  return (
    <section className="card">
      <div className="toolbar">
        <div>
          <h1>备份管理</h1>
          <p className="muted">
            每次备份都会把当前数据库完整快照到一个独立文件，可用于误删或数据损坏后的回滚。
          </p>
        </div>
        <button
          type="button"
          className="btn btn-ghost"
          disabled={loading}
          onClick={() => {
            setLoading(true);
            setMessage(null);
            void loadBackups();
          }}
        >
          刷新
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={running}
          onClick={() => {
            void handleBackup();
          }}
        >
          {running ? '备份中…' : '立即备份'}
        </button>
      </div>

      <p className="muted">
        备份目录：{dir || '—'}
        {'　'}
        保留份数：{keep === null ? '—' : `${keep} 份（最新 ${keep} 份保留，更旧的自动清理）`}
      </p>

      {message !== null ? <p className="muted">{message}</p> : null}
      {error !== null ? <p className="form-error">{error}</p> : null}

      {loading ? (
        <p className="muted">正在加载备份列表…</p>
      ) : backups.length === 0 ? (
        <div className="empty">
          还没有任何备份。点击「立即备份」生成第一份快照。
        </div>
      ) : (
        <table className="backup-table">
          <thead>
            <tr>
              <th>备份文件</th>
              <th className="backup-col-size">大小</th>
              <th className="backup-col-time">时间</th>
            </tr>
          </thead>
          <tbody>
            {backups.map((item, index) => (
              <tr key={item.name}>
                <td className="backup-name">
                  {item.name}
                  {index === 0 ? <span className="badge">最新</span> : null}
                </td>
                <td className="backup-col-size">{formatSize(item.size)}</td>
                <td className="backup-col-time">{formatTime(item.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <p className="muted">
        <Link href="/">返回我的书架</Link>
      </p>
    </section>
  );
}
