import { NextResponse } from 'next/server';
import { getDb, initDb } from '@/lib/db.js';
import {
  getBook,
  getChapter,
  listBible,
  listCharacterRelations,
  listCharacters,
  listChapters,
  listOutlines,
  listTimelineEvents,
} from '@/lib/repo.js';
import { loadFtsRecallForChapterContext } from '@/lib/search-fts-recall.js';
import { resolveContextCharLimit } from '@/lib/chapter-context-budget.js';
import { normalizeExcludeKeys, normalizeIdList, selectChapterContext } from '@/lib/chapter-context.js';

/** 解析路由段的 id：必须是整数，否则返回 null（调用方回 400）。 */
function parseId(raw: string): number | null {
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value)) return null;
  return value;
}

/**
 * GET /api/chapters/[id]/context —— 预览本章生成时会注入的上下文。
 *
 * query：targetWords / mode / instruction / exclude（均可选，与 generate 请求体同义）。
 * exclude：逗号分隔的可排除块 key（book / bible / previous / outline / existing），
 *          兼容 ?exclude=book&exclude=bible 这种重复参数写法。
 * 返回 { blocks: [{ key, label, chars }], totalChars, promptText, stats }。
 * 只读：不写库、不调 LLM，上下文完全由 selectChapterContext 组装，保证「预览 = 实际注入」。
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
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

    const bookId = typeof chapter.bookId === 'number' ? chapter.bookId : null;
    const book = bookId === null ? undefined : getBook(bookId);
    const bible = bookId === null ? [] : listBible(bookId);
    const chapters = bookId === null ? [] : listChapters(bookId);
    const outlines = bookId === null ? [] : listOutlines(bookId);

    const url = new URL(req.url);
    const rawWords = url.searchParams.get('targetWords');
    const parsedWords = rawWords === null ? Number.NaN : Number(rawWords);
    const targetWords = Number.isFinite(parsedWords) ? parsedWords : undefined;
    const rawMode = url.searchParams.get('mode');
    const mode = rawMode === 'replace' ? 'replace' : rawMode === 'append' ? 'append' : undefined;
    const instruction = url.searchParams.get('instruction') ?? '';
    // getAll 保留重复参数，normalizeExcludeKeys 自己处理逗号与去重、非法 key 静默忽略。
    const excludeKeys = normalizeExcludeKeys(url.searchParams.getAll('exclude'));
    const pinBibleIds = normalizeIdList(url.searchParams.get('pinBible'));
    const excludeBibleIds = normalizeIdList(url.searchParams.get('excludeBible'));
    const pinChapterIds = normalizeIdList(url.searchParams.get('pinChapter'));
    const excludeChapterIds = normalizeIdList(url.searchParams.get('excludeChapter'));

    const ftsLoaded =
      bookId === null
        ? { ftsQuery: null, hits: [] }
        : loadFtsRecallForChapterContext(getDb(), {
            bookId,
            currentChapter: chapter,
            outlines,
            chapters,
            instruction,
          });

    const characters = bookId === null ? [] : listCharacters(bookId);
    const characterRelations = bookId === null ? [] : listCharacterRelations(bookId);
    const timelineEvents = bookId === null ? [] : listTimelineEvents(bookId);

    const context = selectChapterContext({
      book,
      bible,
      outlines,
      chapters,
      characters,
      characterRelations,
      timelineEvents,
      currentChapter: chapter,
      existingContent: typeof chapter.content === 'string' ? chapter.content : '',
      targetWords,
      mode,
      instruction,
      excludeKeys,
      pinBibleIds,
      excludeBibleIds,
      pinChapterIds,
      excludeChapterIds,
      limitChars: resolveContextCharLimit(process.env.LINGWEN_CONTEXT_CHAR_LIMIT),
      ftsRecall: ftsLoaded.hits,
      ftsQuery: ftsLoaded.ftsQuery,
    });

    return NextResponse.json({
      blocks: context.blocks.flatMap((block) =>
        block === null || block === undefined
          ? []
          : [{ key: block.key, label: block.label, chars: block.chars }],
      ),
      totalChars: context.totalChars,
      promptText: context.promptText,
      budget: context.budget,
      stats: context.stats,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
