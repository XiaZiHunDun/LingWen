import { initDb } from '@/lib/db.js';
import {
  buildRollingRollupTexts,
  chapterRollupLineText,
  resolveRollupThroughChapterId,
  ROLLUP_BOOK_MAX_CHARS,
} from '@/lib/book-rollup.js';
import { buildBookRollupPrompt } from '@/lib/book-rollup-prompt.js';
import { clipSummary, SUMMARY_MAX_TOKENS } from '@/lib/chapter-summary.js';
import { getBook, listChapters, logLlm, updateBook } from '@/lib/repo.js';

export const dynamic = 'force-dynamic';

function parseId(raw: string): number | null {
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value)) return null;
  return value;
}

/** @param {unknown} value */
function parseChapterId(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  }
  return null;
}

/**
 * GET /api/books/[id]/rollup —— 预览滚动摘要（不落库）。
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    initDb();
    const { id } = await params;
    const bookId = parseId(id);
    if (bookId === null) {
      return Response.json({ error: 'id 非法：必须是数字' }, { status: 400 });
    }
    const book = getBook(bookId);
    if (book === undefined) {
      return Response.json({ error: '书籍不存在' }, { status: 404 });
    }
    const chapters = listChapters(bookId);
    const current = chapters.length > 0 ? chapters[chapters.length - 1] : null;
    const derived = buildRollingRollupTexts(chapters, current);
    const cached =
      typeof book.rollupSummary === 'string' && book.rollupSummary.trim() !== ''
        ? book.rollupSummary.trim()
        : null;
    return Response.json({
      cachedBookRollup: cached,
      rollupMeta: book.rollupMeta ?? null,
      derived,
    });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}

/**
 * POST /api/books/[id]/rollup —— LLM 压缩各章提要并缓存为全书浓缩（写入 books.rollup_summary）。
 *
 * body（可选）: { throughChapterId?: number }
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    initDb();
    const { id } = await params;
    const bookId = parseId(id);
    if (bookId === null) {
      return Response.json({ error: 'id 非法：必须是数字' }, { status: 400 });
    }
    const book = getBook(bookId);
    if (book === undefined) {
      return Response.json({ error: '书籍不存在' }, { status: 404 });
    }
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const chapters = listChapters(bookId);
    if (chapters.length === 0) {
      return Response.json({ error: '本书尚无章节' }, { status: 400 });
    }

    let throughId: number | null = null;
    const throughFromBody = parseChapterId(body.throughChapterId);
    const currentFromBody = parseChapterId(body.currentChapterId);
    if (throughFromBody !== null) {
      throughId = throughFromBody;
    } else if (currentFromBody !== null) {
      throughId = resolveRollupThroughChapterId(chapters, currentFromBody);
    } else {
      const last = chapters[chapters.length - 1];
      throughId = typeof last.id === 'number' ? last.id : null;
    }
    if (throughId === null) {
      return Response.json({ error: '没有可压缩的前文章节（本书首章或尚未建章）' }, { status: 400 });
    }

    const included = chapters.filter((chapter) => {
      const chapterId = typeof chapter.id === 'number' ? chapter.id : null;
      if (chapterId === null || throughId === null) return false;
      return chapterId <= throughId;
    });
    const lines = included.map((chapter) => chapterRollupLineText(chapter));
    if (lines.length === 0) {
      return Response.json({ error: '没有可用于压缩的章节' }, { status: 400 });
    }

    const llm = await import('@/lib/llm.js');
    if (!llm.isLlmConfigured()) {
      return Response.json({ error: 'LLM 未配置：请设置 OPENAI_API_KEY' }, { status: 400 });
    }

    const title = typeof book.title === 'string' ? book.title : '';
    const { system, user, maxChars } = buildBookRollupPrompt({
      bookTitle: title,
      lines,
      maxChars: ROLLUP_BOOK_MAX_CHARS,
    });

    const startedAt = Date.now();
    let raw = '';
    try {
      raw = await llm.chat({
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        temperature: 0.3,
        maxTokens: SUMMARY_MAX_TOKENS * 4,
      });
    } catch (err) {
      const message =
        err instanceof llm.LlmError ? err.message : err instanceof Error ? err.message : String(err);
      return Response.json({ error: message }, { status: 502 });
    }

    const summary = clipSummary(raw, maxChars);
    if (summary === '') {
      return Response.json({ error: 'LLM 未返回可用摘要' }, { status: 502 });
    }

    const meta = JSON.stringify({
      throughChapterId: throughId,
      updatedAt: new Date().toISOString(),
    });
    const updated = updateBook(bookId, { rollupSummary: summary, rollupMeta: meta });

    logLlm({
      bookId,
      kind: 'rollup',
      prompt: user.slice(0, 4000),
      response: summary,
      elapsedMs: Date.now() - startedAt,
    });

    return Response.json({
      rollupSummary: summary,
      rollupMeta: meta,
      chars: summary.length,
      book: updated,
    });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}