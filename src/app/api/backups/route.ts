import { NextResponse } from 'next/server';
import { backupNow, listBackups, resolveBackupDir, resolveKeep } from '@/lib/backup.js';

// better-sqlite3 只能在 Node 运行时使用，且备份结果不应被缓存。
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/backups —— 列出备份文件（名称、大小、时间）与当前备份配置。
 */
export async function GET() {
  try {
    const dir = resolveBackupDir();
    const keep = resolveKeep();
    const backups = listBackups(dir).map((item) => ({
      name: item.name,
      size: item.size,
      createdAt: item.createdAt,
    }));
    return NextResponse.json({ dir, keep, backups });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}

/**
 * POST /api/backups —— 立即触发一次备份（VACUUM INTO），并按保留份数清理旧备份。
 */
export async function POST() {
  try {
    const result = backupNow();
    return NextResponse.json({ backup: result }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
