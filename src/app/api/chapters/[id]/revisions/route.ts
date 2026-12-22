import { NextResponse } from 'next/server';
import { initDb } from '@/lib/db.js';
import {
  CHAPTER_REVISION_SOURCES,
  createChapterRevision,
  getChapter,
  listChapterRevisions,
  pruneChapterRevisions,
} from '@/lib/repo.js';

/** 每章保留的历史版本上限。 */
const KEEP_REVISIONS = 20;

/** 解析路由段的 id：必须是有限整数，否则返回 null（调用方回 400）。 */
function parseId(raw: string): number | null {
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value)) return null;
  return value;
}

/** GET /api/chapters/[id]/revisions —— 列出某章节的历史版本（倒序，仅元信息 + 预览 + 备注）。 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    initDb();
    const { id } = await params;
    const chapterId = parseId(id);
    if (chapterId === null) {
      return NextResponse.json({ error: 'id 非法：必须是数字' }, { status: 400 });
    }
    if (getChapter(chapterId) === undefined) {
      return NextResponse.json({ error: '章节不存在' }, { status: 404 });
    }
    return NextResponse.json({ revisions: listChapterRevisions(chapterId) });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}

/**
 * POST /api/chapters/[id]/revisions —— 手动创建一条章节历史快照。
 * body: { content?: string, source?: string, note?: string|null }
 *   content 缺省时取章节当前正文；source 缺省 'manual'；note 可选（trim，超 50 字截断）。
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    initDb();
    const { id } = await params;
    const chapterId = parseId(id);
    if (chapterId === null) {
      return NextResponse.json({ error: 'id 非法：必须是数字' }, { status: 400 });
    }
    const chapter = getChapter(chapterId);
    if (chapter === undefined) {
      return NextResponse.json({ error: '章节不存在' }, { status: 404 });
    }
    let body: unknown = {};
    try {
      body = await req.json();
    } catch {
      body = {};
    }
    const payload: Record<string, unknown> =
      body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : {};
    const content =
      typeof payload.content === 'string'
        ? payload.content
        : typeof chapter.content === 'string'
          ? chapter.content
          : '';
    const rawSource = payload.source === undefined || payload.source === null ? 'manual' : payload.source;
    if (typeof rawSource !== 'string' || !CHAPTER_REVISION_SOURCES.includes(rawSource)) {
      return NextResponse.json(
        { error: `source 非法：仅允许 ${CHAPTER_REVISION_SOURCES.join(' / ')}` },
        { status: 400 },
      );
    }
    const revision = createChapterRevision({
      chapterId,
      content,
      source: rawSource,
      note: payload.note as string | null | undefined,
    });
    pruneChapterRevisions(chapterId, KEEP_REVISIONS);
    return NextResponse.json({ revision }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
