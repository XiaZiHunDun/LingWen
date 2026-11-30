import { NextResponse } from 'next/server';
import { initDb } from '@/lib/db.js';
import { deleteTimelineEvent, getChapter, getTimelineEvent, updateTimelineEvent } from '@/lib/repo.js';

/** 解析路由段的 id：必须是有限整数，否则返回 null（调用方回 400）。 */
function parseId(raw: string): number | null {
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value)) return null;
  return value;
}

/** 校验并归一标题：必须是非空字符串（trim 后），否则返回 null（调用方回 400）。 */
function normalizeTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * 归一排序位：缺省（undefined / null）为 0；只接受整数或整数形态字符串，
 * 非法（小数 / NaN / 布尔 / 非数字字符串）返回 null（调用方回 400）。
 */
function normalizeSortOrder(value: unknown): number | null {
  if (value === undefined || value === null) return 0;
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return Number(value.trim());
  return null;
}

/**
 * 归一章节关联：undefined → 未传；null 或空串 → 解除关联（值 null）；
 * 其它值必须是正整数，非法时返回 'invalid' 哨兵（调用方回 400）。
 */
function normalizeChapterId(value: unknown): number | null | undefined | 'invalid' {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  if (typeof value !== 'number' && typeof value !== 'string') return 'invalid';
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) return 'invalid';
  return parsed;
}

/** 可选的字符串字段：非字符串一律按 null 处理（timeLabel / description 用）。 */
function optionalString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/**
 * GET /api/timeline-events/[id] —— 读取单条时间线事件。
 *
 * 成功返回 `{ event: TimelineEvent }`；id 非整数 → 400；事件不存在 → 404。
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    initDb();
    const { id } = await params;
    const eventId = parseId(id);
    if (eventId === null) {
      return NextResponse.json({ error: 'id 非法：必须是数字' }, { status: 400 });
    }
    const event = getTimelineEvent(eventId) as Record<string, unknown> | undefined;
    if (event === undefined) {
      return NextResponse.json({ error: '时间线事件不存在' }, { status: 404 });
    }
    return NextResponse.json({ event });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}

/**
 * PATCH /api/timeline-events/[id] —— 局部更新时间线事件。
 *
 * **仅**支持 title / timeLabel / description / sortOrder / chapterId：
 * - title 传了但 trim 后为空 → 400 且不落库；
 * - sortOrder 传了但非整数 → 400 且不落库；
 * - chapterId 传 null 表示解除章节关联，传正整数必须存在且属于本书，否则 400 且不落库；
 * - bookId / id / createdAt 一律忽略；未传的字段完全不动，成功时刷新 updatedAt。
 *
 * 成功返回 `{ event: TimelineEvent }`；事件不存在 → 404。
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    initDb();
    const { id } = await params;
    const eventId = parseId(id);
    if (eventId === null) {
      return NextResponse.json({ error: 'id 非法：必须是数字' }, { status: 400 });
    }
    const current = getTimelineEvent(eventId) as Record<string, unknown> | undefined;
    if (current === undefined) {
      return NextResponse.json({ error: '时间线事件不存在' }, { status: 404 });
    }
    const bookId = Number(current.bookId);

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

    const patch: {
      title?: string;
      timeLabel?: string | null;
      description?: string | null;
      sortOrder?: number;
      chapterId?: number | null;
    } = {};

    if (Object.prototype.hasOwnProperty.call(body, 'title')) {
      const title = normalizeTitle(body.title);
      if (title === null) {
        return NextResponse.json(
          { error: '时间线标题不能为空：title 必填' },
          { status: 400 },
        );
      }
      patch.title = title;
    }
    if (Object.prototype.hasOwnProperty.call(body, 'timeLabel')) {
      patch.timeLabel = optionalString(body.timeLabel);
    }
    if (Object.prototype.hasOwnProperty.call(body, 'description')) {
      patch.description = optionalString(body.description);
    }
    if (Object.prototype.hasOwnProperty.call(body, 'sortOrder')) {
      const sortOrder = normalizeSortOrder(body.sortOrder);
      if (sortOrder === null) {
        return NextResponse.json({ error: 'sortOrder 非法：必须是整数' }, { status: 400 });
      }
      patch.sortOrder = sortOrder;
    }
    if (Object.prototype.hasOwnProperty.call(body, 'chapterId')) {
      const rawChapterId = normalizeChapterId(body.chapterId);
      if (rawChapterId === 'invalid') {
        return NextResponse.json(
          { error: 'chapterId 非法：必须是正整数' },
          { status: 400 },
        );
      }
      const chapterId = rawChapterId === undefined ? null : rawChapterId;
      if (chapterId !== null) {
        const chapter = getChapter(chapterId) as Record<string, unknown> | undefined;
        if (chapter === undefined) {
          return NextResponse.json(
            { error: `chapterId 指向的章节不存在：id=${chapterId}` },
            { status: 400 },
          );
        }
        if (Number(chapter.bookId) !== bookId) {
          return NextResponse.json(
            {
              error: `chapterId 指向的章节不属于本书：id=${chapterId} 的 bookId=${String(chapter.bookId)}`,
            },
            { status: 400 },
          );
        }
      }
      patch.chapterId = chapterId;
    }

    const updated = updateTimelineEvent(eventId, patch) as Record<string, unknown> | undefined;
    if (updated === undefined) {
      return NextResponse.json({ error: '时间线事件不存在' }, { status: 404 });
    }
    return NextResponse.json({ event: updated });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}

/**
 * DELETE /api/timeline-events/[id] —— 删除一条时间线事件。
 *
 * 成功返回 `{ ok: true }`；事件不存在 → 404。
 */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    initDb();
    const { id } = await params;
    const eventId = parseId(id);
    if (eventId === null) {
      return NextResponse.json({ error: 'id 非法：必须是数字' }, { status: 400 });
    }
    if (getTimelineEvent(eventId) === undefined) {
      return NextResponse.json({ error: '时间线事件不存在' }, { status: 404 });
    }
    deleteTimelineEvent(eventId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
