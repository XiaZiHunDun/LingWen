/**
 * 单书范围内的 FTS 召回（供写作上下文注入，仅 initDb 后的同步 DB 访问）。
 */

import { buildContextFtsQuery } from './chapter-context-fts.js';
import {
  buildContextRelevanceText,
  findOutlineForChapter,
  resolvePreviousChapterForContext,
} from './chapter-context.js';
import { normalizeSearchLimit } from './search-fts.js';

/** @param {unknown} value */
function pickString(value) {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value : String(value);
}

/** @param {unknown} value */
function pickNumber(value) {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

function isEntityType(value) {
  return value === 'chapter' || value === 'outline' || value === 'bible';
}

/**
 * @returns {boolean}
 */
export function isFtsContextRecallEnabled() {
  const raw = process.env.LINGWEN_CONTEXT_FTS_RECALL;
  if (raw === undefined || raw === null) return true;
  const trimmed = String(raw).trim().toLowerCase();
  return trimmed !== '0' && trimmed !== 'false' && trimmed !== 'off';
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {number} bookId
 * @param {string} matchQuery
 * @param {{ limit?: unknown, excludeChapterId?: number | null }} [options]
 */
export function searchFtsRecallInBook(db, bookId, matchQuery, options = {}) {
  const limit = normalizeSearchLimit(options.limit, 8, 15);
  const excludeChapterId =
    typeof options.excludeChapterId === 'number' && Number.isInteger(options.excludeChapterId)
      ? options.excludeChapterId
      : null;
  if (typeof matchQuery !== 'string' || matchQuery.trim() === '') return [];

  const listSql = `
    SELECT f.entity_type AS entity_type,
           f.entity_id AS entity_id,
           f.title AS title,
           f.body AS body,
           bm25(search_fts) AS rank
    FROM search_fts f
    WHERE search_fts MATCH ?
      AND f.book_id = ?
    ORDER BY rank
    LIMIT ?
  `;

  let rows;
  try {
    rows = db.prepare(listSql).all(matchQuery, bookId, limit * 2);
  } catch {
    return [];
  }

  const hits = [];
  for (const row of rows) {
    if (row === null || typeof row !== 'object') continue;
    const typeRaw = pickString(row.entity_type);
    if (!isEntityType(typeRaw)) continue;
    const entityId = pickNumber(row.entity_id);
    if (entityId <= 0) continue;
    if (typeRaw === 'chapter' && excludeChapterId !== null && entityId === excludeChapterId) {
      continue;
    }
    hits.push({
      entityType: typeRaw,
      entityId,
      title: pickString(row.title),
      body: pickString(row.body),
      rank: pickNumber(row.rank),
    });
    if (hits.length >= limit) break;
  }
  return hits;
}

/**
 * 按当前章上下文自动检索并返回召回命中（路由层调用）。
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{
 *   bookId: number,
 *   currentChapter?: object | null,
 *   outlines?: object[],
 *   chapters?: object[],
 *   previousChapter?: object | null,
 *   instruction?: string,
 * }} params
 */
export function loadFtsRecallForChapterContext(db, params) {
  if (!isFtsContextRecallEnabled()) {
    return { ftsQuery: null, hits: [] };
  }
  const bookId =
    typeof params.bookId === 'number' && Number.isInteger(params.bookId) && params.bookId > 0
      ? params.bookId
      : null;
  if (bookId === null) return { ftsQuery: null, hits: [] };

  const outlines = Array.isArray(params.outlines) ? params.outlines : [];
  const chapters = Array.isArray(params.chapters) ? params.chapters : [];
  const current =
    params.currentChapter !== null && typeof params.currentChapter === 'object'
      ? params.currentChapter
      : null;
  const outline = findOutlineForChapter(outlines, current);
  const previousChapter =
    params.previousChapter !== undefined && params.previousChapter !== null
      ? params.previousChapter
      : resolvePreviousChapterForContext(chapters, current);
  const relevanceText = buildContextRelevanceText(
    current,
    outline,
    previousChapter,
    typeof params.instruction === 'string' ? params.instruction : '',
  );
  const ftsQuery = buildContextFtsQuery(relevanceText);
  if (ftsQuery === null) return { ftsQuery: null, hits: [] };

  const currentId =
    current !== null && typeof current.id === 'number' && Number.isInteger(current.id)
      ? current.id
      : null;

  const hits = searchFtsRecallInBook(db, bookId, ftsQuery, {
    limit: 8,
    excludeChapterId: currentId,
  });
  return { ftsQuery, hits };
}