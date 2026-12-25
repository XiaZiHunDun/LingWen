import { NextResponse } from 'next/server';
import { initDb } from '@/lib/db.js';
import { getBook } from '@/lib/repo.js';
import {
  getVolumeEntity,
  normalizeCoverPath,
  normalizeTargetWordCount,
  normalizeVolumeStatus,
  updateVolumeEntity,
  VolumeValidationError,
} from '@/lib/volume-entity.js';

/** 把路由段的 id 解析成整数；非整数返回 null（调用方回 400）。 */
function parseId(raw: string): number | null {
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value)) return null;
  return value;
}

/**
 * GET /api/volumes/[id] —— 读单个卷实体。
 *
 * 返回的 `volume` 原样透传表列，包括 `target_word_count`、`status` 与 `coverPath`
 *（`status` 为 planning / writing / finalized，未设置为 null；`coverPath` 为相对项目根的
 * 封面路径如 `public/covers/vol1.jpg`，无封面时为 null）。
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    initDb();
    const { id } = await params;
    const volumeId = parseId(id);
    if (volumeId === null) {
      return NextResponse.json({ error: 'id 非法：必须是数字' }, { status: 400 });
    }
    const volume = getVolumeEntity(volumeId);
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

/**
 * PATCH /api/volumes/[id] —— 更新卷实体（title / summary / seq / targetWordCount / status / coverPath）。
 *
 * targetWordCount 口径：可空整数（>= 0）；null 表示清空目标，未传则不动该字段，
 * 负数 / 小数 / 非数字 / 布尔 / 对象等一律 400 且不落库。
 *
 * status 口径：planning / writing / finalized，或 null（= 未设置）；未传则不动该字段，
 * 其余任意值一律 400 且不落库（整个请求都不落库）。
 *
 * coverPath 口径：只允许相对项目根的路径（如 `public/covers/vol1.jpg`），
 * null / 空串清空封面，含 `..` 或绝对路径一律 400 且不落库。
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
    const patch: {
      seq?: number | null;
      title?: string | null;
      summary?: string | null;
      targetWordCount?: number | null;
      status?: string | null;
      coverPath?: string | null;
    } = {};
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
    if (body.targetWordCount !== undefined) {
      const normalized = normalizeTargetWordCount(body.targetWordCount);
      if (!normalized.ok) {
        return NextResponse.json({ error: normalized.error }, { status: 400 });
      }
      patch.targetWordCount = normalized.value;
    }
    if (body.status !== undefined) {
      // 非法值抛 VolumeValidationError，由下面的 catch 统一回 400（此时尚未落库）。
      patch.status = normalizeVolumeStatus(body.status);
    }
    if (body.coverPath !== undefined) {
      // 同上：绝对路径 / 含 `..` / 非字符串抛 VolumeValidationError → 400，且整个请求不落库。
      patch.coverPath = normalizeCoverPath(body.coverPath);
    }

    const volume = updateVolumeEntity(volumeId, patch);
    if (volume === undefined) {
      return NextResponse.json({ error: '卷不存在' }, { status: 404 });
    }
    return NextResponse.json({ volume });
  } catch (err) {
    if (err instanceof VolumeValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}