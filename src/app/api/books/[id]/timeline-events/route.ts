import { NextResponse } from 'next/server';
import { initDb } from '@/lib/db.js';
import { createTimelineEvent, getBook, getChapter, listTimelineEvents } from '@/lib/repo.js';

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
 * 归一章节关联：undefined → 未传（不关联）；null 或空串 → 解除关联（值 null）；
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
 * GET /api/books/[id]/timeline-events —— 列出某本书的全部时间线事件。
 *
 * 响应结构：`{ events: TimelineEvent[] }`；排序为 sort_order 升序、同值按 id 升序；
 * 单行字段为 camelCase：id / bookId / title / timeLabel / description / sortOrder /
 * chapterId / createdAt / updatedAt。
 *
 * 错误：id 非整数 → 400 `{ error }`；书籍不存在 → 404 `{ error: '书籍不存在' }`；
 * 其它异常 → 500 `{ error }`。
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
    const rows = listTimelineEvents(bookId) as Array<Record<string, unknown>>;
    return NextResponse.json({ events: rows });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}

/**
 * POST /api/books/[id]/timeline-events —— 为某本书新建一条时间线事件。
 *
 * 请求体：`{ title: string, timeLabel?, description?, sortOrder?, chapterId? }`。
 * - title trim 后为空 → 400 且不写库；
 * - sortOrder 非整数 → 400 且不写库；
 * - chapterId 非正整数、章节不存在或不属于本书 → 400 且不写库；null / 空串表示不关联章节。
 *
 * 成功返回 201 `{ event: TimelineEvent }`。
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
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

    const title = normalizeTitle(body.title);
    if (title === null) {
      return NextResponse.json(
        { error: '时间线标题不能为空：title 必填' },
        { status: 400 },
      );
    }

    const sortOrder = normalizeSortOrder(body.sortOrder);
    if (sortOrder === null) {
      return NextResponse.json({ error: 'sortOrder 非法：必须是整数' }, { status: 400 });
    }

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

    const created: Record<string, unknown> | undefined = createTimelineEvent(bookId, {
      title,
      timeLabel: optionalString(body.timeLabel),
      description: optionalString(body.description),
      sortOrder,
      chapterId,
    });

    if (created === undefined) {
      throw new Error('创建时间线事件失败：createTimelineEvent 未返回有效行');
    }
    return NextResponse.json({ event: created }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
