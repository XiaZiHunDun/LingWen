import { initDb } from '@/lib/db.js';
import {
  buildRollingRollupTexts,
  chapterRollupLineText,
  mergeRollupMetaForBook,
  mergeRollupMetaForVolume,
  parseRollupMeta,
  resolveRollupThroughChapterId,
  resolveVolumeRollupThroughChapterId,
  ROLLUP_BOOK_MAX_CHARS,
  ROLLUP_VOLUME_MAX_CHARS,
} from '@/lib/book-rollup.js';
import { buildBookRollupPrompt } from '@/lib/book-rollup-prompt.js';
import { clipSummary, SUMMARY_MAX_TOKENS } from '@/lib/chapter-summary.js';
import { getBook, listChapters, logLlm, updateBook } from '@/lib/repo.js';
import { volumeMatchKey } from '@/lib/volume-match.js';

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

function parseScope(value: unknown): 'book' | 'volume' | 'both' {
  if (value === 'volume' || value === 'both') return value;
  return 'book';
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
    const meta = parseRollupMeta(book.rollupMeta ?? null);
    return Response.json({
      cachedBookRollup: cached,
      rollupMeta: book.rollupMeta ?? null,
      volumeRollups: meta.volumes,
      derived,
    });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}

async function callRollupLlm(
  bookId: number,
  kind: string,
  system: string,
  user: string,
  maxChars: number,
): Promise<{ summary: string } | { error: string; status: number }> {
  const llm = await import('@/lib/llm.js');
  if (!llm.isLlmConfigured()) {
    return { error: 'LLM 未配置：请设置 OPENAI_API_KEY', status: 400 };
  }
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
    return { error: message, status: 502 };
  }
  const summary = clipSummary(raw, maxChars);
  if (summary === '') {
    return { error: 'LLM 未返回可用摘要', status: 502 };
  }
  logLlm({
    bookId,
    kind,
    prompt: user.slice(0, 4000),
    response: summary,
    elapsedMs: Date.now() - startedAt,
  });
  return { summary };
}

/**
 * POST /api/books/[id]/rollup —— LLM 压缩各章提要并缓存（全书和/或本卷）。
 *
 * body（可选）: { scope?: 'book' | 'volume' | 'both', throughChapterId?: number, currentChapterId?: number }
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
    const scope = parseScope(body.scope);
    const chapters = listChapters(bookId);
    if (chapters.length === 0) {
      return Response.json({ error: '本书尚无章节' }, { status: 400 });
    }

    const currentFromBody = parseChapterId(body.currentChapterId);
    const currentChapter =
      currentFromBody !== null
        ? chapters.find((chapter) => chapter.id === currentFromBody) ?? null
        : null;

    let rollupSummary = typeof book.rollupSummary === 'string' ? book.rollupSummary : '';
    let rollupMetaRaw: string | null = typeof book.rollupMeta === 'string' ? book.rollupMeta : null;
    let volumeRollupSummary: string | null = null;
    let volumeRollupKey: string | null = null;
    const title = typeof book.title === 'string' ? book.title : '';

  if (scope === 'book' || scope === 'both') {
      let throughId: number | null = null;
      const throughFromBody = parseChapterId(body.throughChapterId);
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

      const { system, user, maxChars } = buildBookRollupPrompt({
        bookTitle: title,
        lines,
        maxChars: ROLLUP_BOOK_MAX_CHARS,
      });
      const llmResult = await callRollupLlm(bookId, 'rollup', system, user, maxChars);
      if ('error' in llmResult) {
        return Response.json({ error: llmResult.error }, { status: llmResult.status });
      }
      rollupSummary = llmResult.summary;
      rollupMetaRaw = mergeRollupMetaForBook(
        rollupMetaRaw,
        throughId,
        new Date().toISOString(),
      );
    }

    if (scope === 'volume' || scope === 'both') {
      if (currentChapter === null) {
        return Response.json({ error: '本卷浓缩需要 currentChapterId（当前写作章节）' }, { status: 400 });
      }
      const volumeKey = volumeMatchKey(currentChapter.volume);
      if (volumeKey === '') {
        return Response.json({ error: '当前章节未设置卷名，无法生成本卷浓缩' }, { status: 400 });
      }
      const throughId = resolveVolumeRollupThroughChapterId(chapters, currentChapter);
      if (throughId === null) {
        return Response.json(
          { error: '本卷尚无前文章节，无法生成本卷浓缩（请先写完本卷第一章或换章）' },
          { status: 400 },
        );
      }

      const included = chapters.filter((chapter) => {
        const chapterId = typeof chapter.id === 'number' ? chapter.id : null;
        if (chapterId === null) return false;
        return chapterId <= throughId && volumeMatchKey(chapter.volume) === volumeKey;
      });
      const lines = included.map((chapter) => chapterRollupLineText(chapter));
      if (lines.length === 0) {
        return Response.json({ error: '没有可用于本卷压缩的章节' }, { status: 400 });
      }

      const volumeLabel =
        typeof currentChapter.volume === 'string' && currentChapter.volume.trim() !== ''
          ? currentChapter.volume.trim()
          : volumeKey;

      const { system, user, maxChars } = buildBookRollupPrompt({
        bookTitle: title,
        volumeLabel,
        lines,
        maxChars: ROLLUP_VOLUME_MAX_CHARS,
      });
      const llmResult = await callRollupLlm(bookId, 'rollup-volume', system, user, maxChars);
      if ('error' in llmResult) {
        return Response.json({ error: llmResult.error }, { status: llmResult.status });
      }
      volumeRollupSummary = llmResult.summary;
      volumeRollupKey = volumeKey;
      rollupMetaRaw = mergeRollupMetaForVolume(rollupMetaRaw, volumeKey, {
        summary: llmResult.summary,
        throughChapterId: throughId,
        updatedAt: new Date().toISOString(),
        volumeLabel,
      });
    }

    const patch: { rollupSummary?: string; rollupMeta: string } = { rollupMeta: rollupMetaRaw ?? '{}' };
    if (scope === 'book' || scope === 'both') {
      patch.rollupSummary = rollupSummary;
    }
    const updated = updateBook(bookId, patch);
    const metaParsed = parseRollupMeta(updated?.rollupMeta ?? rollupMetaRaw);

    return Response.json({
      scope,
      rollupSummary: scope === 'volume' ? undefined : rollupSummary,
      volumeRollupSummary,
      volumeRollupKey,
      rollupMeta: updated?.rollupMeta ?? rollupMetaRaw,
      volumeRollups: metaParsed.volumes,
      chars: scope === 'volume' ? volumeRollupSummary?.length ?? 0 : rollupSummary.length,
      book: updated,
    });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}