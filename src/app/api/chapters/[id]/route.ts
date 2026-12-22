import { NextResponse } from 'next/server';
import { getDb, initDb } from '@/lib/db.js';
import { normalizeChapterStatus } from '@/lib/chapter-status.js';
import {
  createChapterRevision,
  getChapter,
  pruneChapterRevisions,
  recordWritingDelta,
  updateChapter,
  updateChapterIfVersion,
} from '@/lib/repo.js';
import { countWords } from '@/lib/wordcount.js';

/** PATCH 允许写入的字段白名单（其余字段一律忽略）；status 单独校验后写入。 */
const PATCH_FIELDS = ['title', 'content', 'summary', 'outlineId', 'seq', 'volume'] as const;

/** 每个章节保留的历史版本条数。 */
const KEEP_REVISIONS = 20;

/** 解析路由段的 id：必须是有限整数，否则返回 null（调用方回 400）。 */
function parseId(raw: string): number | null {
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value)) return null;
  return value;
}

/**
 * 卷名归一：仅字符串去首尾空白；空串 / 非字符串一律按 null（无卷）处理。
 * 注意与 title / content 的「非字符串即 null」不同——字符串必须 trim，
 * 否则「  第一卷  」这类值会带首尾空白落库。
 * @param value 请求体里的原始值
 * @returns 归一后的卷名或 null
 */
function normalizeVolume(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** 可选的有限数字字段：非有限数 / 非数字 / NaN 一律按 null 处理。 */
function optionalNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** 输出用的 status：空值/非法值统一按 'draft' 输出（不改库）。 */
function outStatus(value: unknown): 'draft' | 'final' {
  return normalizeChapterStatus(value) ?? 'draft';
}

/** GET /api/chapters/[id] —— 读取单个章节。 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    initDb();
    const { id } = await params;
    const chapterId = parseId(id);
    if (chapterId === null) {
      return NextResponse.json({ error: 'id 非法：必须是数字' }, { status: 400 });
    }
    const chapter = getChapter(chapterId) as Record<string, unknown> | undefined;
    if (chapter === undefined) {
      return NextResponse.json({ error: '章节不存在' }, { status: 404 });
    }
    return NextResponse.json({ chapter: { ...chapter, status: outStatus(chapter.status) } });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}

/** PATCH /api/chapters/[id] —— 局部更新章节；含 content 时同步重算 wordCount。 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    initDb();
    const { id } = await params;
    const chapterId = parseId(id);
    if (chapterId === null) {
      return NextResponse.json({ error: 'id 非法：必须是数字' }, { status: 400 });
    }
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    // 解析完请求体后再读旧行，避免在 await 之前读到的旧版本/旧正文过期。
    const existing = getChapter(chapterId);
    if (existing === undefined) {
      return NextResponse.json({ error: '章节不存在' }, { status: 404 });
    }

    // 乐观锁：客户端可带上它读到的 version（chapters.version，每次写入 +1）。
    // 传了且与库内不一致 → 409 并把当前行回给客户端（由前端展示冲突/覆盖提示）；
    // 不传（老客户端）或非有限整数 → 不做校验，保持向后兼容。
    let expectedVersion: number | undefined;
    if (Object.prototype.hasOwnProperty.call(body, 'version')) {
      const rawVersion = body.version;
      if (typeof rawVersion === 'number' && Number.isFinite(rawVersion)) {
        expectedVersion = Math.floor(rawVersion);
        const currentVersion = typeof existing.version === 'number' ? existing.version : 0;
        if (expectedVersion !== currentVersion) {
          const current = existing as Record<string, unknown>;
          return NextResponse.json(
            {
              error: '章节已被其他页面更新，请刷新后再保存',
              conflict: true,
              chapter: { ...current, status: outStatus(current.status) },
            },
            { status: 409 },
          );
        }
      }
    }

    // 只挑白名单字段：数值字段走有限数校验，volume 走 trim 归一，其余按字符串归一。
    const patch: {
      title?: string | null;
      content?: string | null;
      summary?: string | null;
      status?: string | null;
      outlineId?: number | null;
      seq?: number | null;
      volume?: string | null;
      wordCount?: number;
    } = {};

    for (const field of PATCH_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(body, field)) continue;
      const raw = body[field];
      if (field === 'outlineId' || field === 'seq') {
        patch[field] = optionalNumber(raw);
      } else if (field === 'volume') {
        // 未传则完全不动；传了空串 / null 表示清除卷归属。
        patch.volume = normalizeVolume(raw);
      } else {
        patch[field] = typeof raw === 'string' ? raw : null;
      }
    }

    // status：只有显式传了该字段才校验，非法值直接 400 且不落库；未传则完全不动。
    if (Object.prototype.hasOwnProperty.call(body, 'status')) {
      const normalized = normalizeChapterStatus(body.status);
      if (normalized === null) {
        return NextResponse.json(
          { error: "status 非法：仅支持 'draft' / 'final'" },
          { status: 400 },
        );
      }
      patch.status = normalized;
    }

    // 正文变化时重算字数；客户端传入的 wordCount 一律忽略（不在白名单内）。
    if (typeof body.content === 'string') {
      patch.wordCount = countWords(body.content);
    }

    // 自动快照：新正文与旧正文不同、且旧正文非空时，先把旧正文存为 manual 版本。
    const oldContent = typeof existing.content === 'string' ? existing.content : '';
    // 写作日历：新旧正文的字数净差（差为 0 时不写 writing_sessions）。
    const wordDelta =
      typeof body.content === 'string' ? (patch.wordCount ?? 0) - countWords(oldContent) : 0;

    // 带 version 时走条件更新（WHERE id = ? AND version = ?），
    // 即使解析请求体期间被其他页面并发更新，也不会静默覆盖，而是返回 409。
    let updated: Record<string, unknown> | undefined;
    if (expectedVersion === undefined) {
      updated = updateChapter(chapterId, patch) as Record<string, unknown> | undefined;
    } else {
      const saved = updateChapterIfVersion(chapterId, patch, expectedVersion);
      if (!saved.ok) {
        if (saved.reason === 'not_found') {
          return NextResponse.json({ error: '章节不存在' }, { status: 404 });
        }
        const current = saved.chapter;
        return NextResponse.json(
          {
            error: '章节已被其他页面更新，请刷新后再保存',
            conflict: true,
            chapter: { ...current, status: outStatus(current.status) },
          },
          { status: 409 },
        );
      }
      updated = saved.chapter;
    }
    if (updated === undefined) {
      return NextResponse.json({ error: '章节不存在' }, { status: 404 });
    }

    // 写入成功后再存旧正文快照，冲突/失败时不产生多余版本记录。
    if (
      typeof body.content === 'string' &&
      body.content !== oldContent &&
      oldContent.trim() !== ''
    ) {
      createChapterRevision({ chapterId, content: oldContent, source: 'manual' });
    }

    // 保存成功后把字数净增量写入写作会话（差为 0 时 recordWritingDelta 自动忽略）。
    if (wordDelta !== 0) {
      recordWritingDelta({
        bookId: typeof existing.bookId === 'number' ? existing.bookId : null,
        chapterId,
        deltaWords: wordDelta,
      });
    }

    // 更新成功后再裁剪历史，每个章节只保留最近 KEEP_REVISIONS 条。
    if (typeof body.content === 'string') {
      pruneChapterRevisions(chapterId, KEEP_REVISIONS);
    }

    const updatedRow = updated as Record<string, unknown>;
    return NextResponse.json({
      chapter: { ...updatedRow, status: outStatus(updatedRow.status) },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}

/** DELETE /api/chapters/[id] —— 删除一个章节。 */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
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
    // 写作日历：删除章节按现有正文字数记一次负增量（为 0 时 recordWritingDelta 自动忽略）。
    const removedWords = countWords(typeof chapter.content === 'string' ? chapter.content : '');
    if (removedWords !== 0) {
      recordWritingDelta({
        bookId: typeof chapter.bookId === 'number' ? chapter.bookId : null,
        chapterId,
        deltaWords: -removedWords,
      });
    }
    getDb().prepare('DELETE FROM chapters WHERE id = ?').run(chapterId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
