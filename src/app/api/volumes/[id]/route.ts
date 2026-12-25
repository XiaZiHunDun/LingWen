import { NextResponse } from 'next/server';
import { initDb } from '@/lib/db.js';
import { getBook } from '@/lib/repo.js';
import { getVolumeEntity, updateVolumeEntity } from '@/lib/volume-entity.js';

function parseId(raw: string): number | null {
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value)) return null;
  return value;
}

/**
 * PATCH /api/volumes/[id] —— 更新卷实体（title / summary / seq）。
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    initDb();
    const { id } = await params;
    const volumeId = parseId(id);
    if (volumeId === null) {
      return NextResponse.json({ error: 'id 非法：必须是数字' }, { status: 400 });
    }
    const current = getVolumeEntity(volumeId);
    if (current === undefined) {
      return NextResponse.json({ error: '卷不存在' }, { status: 404 });
    }
    const bookId = current.bookId;
    if (typeof bookId !== 'number' || getBook(bookId) === undefined) {
      return NextResponse.json({ error: '书籍不存在' }, { status: 404 });
    }

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const patch: { seq?: number | null; title?: string | null; summary?: string | null } = {};
    if (body.seq !== undefined) {
      const seq = Number(body.seq);
      if (!Number.isInteger(seq)) {
        return NextResponse.json({ error: 'seq 必须是整数' }, { status: 400 });
      }
      patch.seq = seq;
    }
    if (body.title !== undefined) {
      if (body.title !== null && typeof body.title !== 'string') {
        return NextResponse.json({ error: 'title 必须是字符串或 null' }, { status: 400 });
      }
      patch.title = body.title === null ? null : body.title;
    }
    if (body.summary !== undefined) {
      if (body.summary !== null && typeof body.summary !== 'string') {
        return NextResponse.json({ error: 'summary 必须是字符串或 null' }, { status: 400 });
      }
      patch.summary = body.summary === null ? null : body.summary;
    }

    const volume = updateVolumeEntity(volumeId, patch);
    if (volume === undefined) {
      return NextResponse.json({ error: '卷不存在' }, { status: 404 });
    }
    return NextResponse.json({ volume });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}