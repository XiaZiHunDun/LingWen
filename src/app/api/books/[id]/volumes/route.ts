import { NextResponse } from 'next/server';
import { initDb } from '@/lib/db.js';
import { getBook, listVolumes, renameVolume } from '@/lib/repo.js';
import { volumeMatchKey } from '@/lib/volume-match.js';

/**
 * PATCH /api/books/[id]/volumes —— 整书卷重命名。
 *
 * 用途：把本书里 volume 等于 from 的所有章节一次性改成 to（用于卷改名 / 合并卷 / 清除卷）。
 * 口径：
 *   - from 必须是字符串且规范化后非空（剥首尾不可见空白，见 volume-match）；否则 400「from 不能为空」；
 *   - 旧卷名比较统一走 volume-match 规范化，库里带首尾空白的历史卷名也能命中；
 *   - to 允许字符串（规范化后空串视为清除卷）或 null，其它类型 → 400；
 *   - 只影响本书（WHERE book_id = ?），不涉及其它书；
 *   - 卷归属变更算一次编辑，repo 层会刷新 updated_at。
 * body: { from: string, to: string | null }
 * 返回：{ updated }（实际被更新的章节数）
 */

/** 解析路由段的 id：必须是有限整数，否则返回 null（调用方回 400）。 */
function parseId(raw: string): number | null {
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value)) return null;
  return value;
}

/**
 * GET /api/books/[id]/volumes —— 列出本书的卷实体。
 *
 * 返回的 `volumes` 是 volumes 表行的原样透传，包含 `target_word_count`、`status` 与 `coverPath`
 *（`status` 为 planning / writing / finalized，未设置为 null；`coverPath` 为相对项目根的封面路径
 * 如 `public/covers/vol1.jpg`，无封面时为 null），顺带按 seq / id 排序。
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    initDb();
    const { id } = await params;
    const bookId = parseId(id);
    if (bookId === null) {
      return NextResponse.json({ error: 'id 非法：必须是数字' }, { status: 400 });
    }
    if (getBook(bookId) === undefined) {
      return NextResponse.json({ error: '书籍不存在' }, { status: 404 });
    }
    const volumes = listVolumes(bookId);
    return NextResponse.json({ volumes });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    initDb();
    const { id } = await params;
    const bookId = parseId(id);
    if (bookId === null) {
      return NextResponse.json({ error: 'id 非法：必须是数字' }, { status: 400 });
    }
    if (getBook(bookId) === undefined) {
      return NextResponse.json({ error: '书籍不存在' }, { status: 404 });
    }

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const from = body.from;
    if (typeof from !== 'string' || volumeMatchKey(from) === '') {
      return NextResponse.json({ error: 'from 不能为空' }, { status: 400 });
    }
    const to = body.to;
    if (to !== null && to !== undefined && typeof to !== 'string') {
      return NextResponse.json({ error: 'to 必须是字符串或 null' }, { status: 400 });
    }

    const updated = renameVolume(bookId, from, to ?? null);
    return NextResponse.json({ updated });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
