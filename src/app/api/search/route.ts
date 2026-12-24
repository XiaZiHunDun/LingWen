import { getDb, initDb } from '@/lib/db.js';
import { buildFtsMatchQuery, normalizeSearchLimit } from '@/lib/search-fts.js';

export const dynamic = 'force-dynamic';

/** 命中位置前后的上下文宽度（字符数）。 */
const CONTEXT_CHARS = 40;
/** 未命中/仅命中标题时，退化为正文前若干字的摘要宽度。 */
const FALLBACK_CHARS = 80;

type SearchType = 'chapter' | 'outline' | 'bible';

interface SearchItem {
  bookId: number;
  bookTitle: string;
  type: SearchType;
  id: number;
  title: string;
  snippet: string;
}

/** 从查询结果行里安全取出字符串：null/undefined 一律按空串处理。 */
function pickString(row: Record<string, unknown>, key: string): string {
  const v = row[key];
  if (v === null || v === undefined) return '';
  return typeof v === 'string' ? v : String(v);
}

/** 从查询结果行里安全取出数字：缺字段、非有限数一律按 0 处理。 */
function pickNumber(row: Record<string, unknown>, key: string): number {
  const v = row[key];
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}

function isSearchType(value: string): value is SearchType {
  return value === 'chapter' || value === 'outline' || value === 'bible';
}

/**
 * 生成纯文本摘要（不含任何 HTML）：
 * 1. 先把所有空白（含换行）压成单个空格并 trim；
 * 2. 命中 needle 时取命中点前 40 字 ~ 后 40 字；
 * 3. 未命中（例如只有标题命中）则退化为正文前 80 字；
 * 4. 被截断的一侧用 '…' 标记。
 */
function buildSnippet(text: string, needle: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat === '') return '';

  const target = needle.toLowerCase();
  const hitAt = target === '' ? -1 : flat.toLowerCase().indexOf(target);

  let start: number;
  let end: number;

  if (hitAt < 0) {
    start = 0;
    end = Math.min(flat.length, FALLBACK_CHARS);
  } else {
    start = Math.max(0, hitAt - CONTEXT_CHARS);
    end = Math.min(flat.length, hitAt + target.length + CONTEXT_CHARS);
  }

  const body = flat.slice(start, end).trim();
  const prefix = start > 0 ? '…' : '';
  const suffix = end < flat.length ? '…' : '';
  return `${prefix}${body}${suffix}`;
}

/** GET /api/search?q=关键词&limit=20 —— FTS5 跨 chapters / outlines / bible 的全局搜索。 */
export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const query = (url.searchParams.get('q') ?? '').trim();

    if (query === '') {
      return Response.json({ query: '', total: 0, items: [] });
    }

    const match = buildFtsMatchQuery(query);
    if (match === null) {
      return Response.json({ query, total: 0, items: [] });
    }

    const limit = normalizeSearchLimit(url.searchParams.get('limit'));

    initDb();
    const db = getDb();

    const listSql = `
      SELECT f.entity_type AS entity_type,
             f.entity_id AS entity_id,
             f.book_id AS book_id,
             b.title AS book_title,
             f.title AS title,
             f.body AS body,
             bm25(search_fts) AS rank
      FROM search_fts f
      JOIN books b ON b.id = f.book_id
      WHERE search_fts MATCH ?
      ORDER BY rank
      LIMIT ?
    `;

    const countSql = `
      SELECT COUNT(*) AS n
      FROM search_fts
      WHERE search_fts MATCH ?
    `;

    let rows: Array<Record<string, unknown>>;
    let total: number;

    try {
      rows = db.prepare(listSql).all(match, limit) as Array<Record<string, unknown>>;
      const countRow = db.prepare(countSql).get(match) as Record<string, unknown> | undefined;
      total = countRow === undefined ? 0 : pickNumber(countRow, 'n');
    } catch {
      return Response.json({ error: '搜索关键词无法解析，请换用更简短的词组' }, { status: 400 });
    }

    const items: SearchItem[] = rows
      .map((row) => {
        const typeRaw = pickString(row, 'entity_type');
        if (!isSearchType(typeRaw)) return null;
        const title = pickString(row, 'title');
        const body = pickString(row, 'body');
        return {
          bookId: pickNumber(row, 'book_id'),
          bookTitle: pickString(row, 'book_title'),
          type: typeRaw,
          id: pickNumber(row, 'entity_id'),
          title: title === '' ? '（无标题）' : title,
          snippet: buildSnippet(`${title}\n${body}`, query),
        };
      })
      .filter((item): item is SearchItem => item !== null);

    return Response.json({ query, total, items });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}