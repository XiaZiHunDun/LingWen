/**
 * 写作上下文用的 FTS 召回（纯函数，无 IO）。
 */

const ELLIPSIS = '…';

/** @param {unknown} text @param {number} limit */
function clipSnippet(text, limit) {
  const raw = typeof text === 'string' ? text : '';
  const max = typeof limit === 'number' && Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 1;
  if (raw.length <= max) return raw;
  const keep = Math.max(1, max - ELLIPSIS.length);
  return `${raw.slice(0, keep)}${ELLIPSIS}`;
}

/** 召回块最多展示几条命中。 */
export const MAX_FTS_RECALL_ITEMS = 8;
/** 单条召回摘要最大字符数。 */
export const FTS_RECALL_SNIPPET_CHARS = 280;
/** FTS 命中设定时加到相关性分数上的加成。 */
export const FTS_BIBLE_SCORE_BOOST = 80;
/** 从相关性文本拼 OR 查询时最多取几条短语。 */
const MAX_FTS_QUERY_PHRASES = 4;
/** 每条短语最大长度。 */
const FTS_PHRASE_CHARS = 48;

const CONTEXT_CHARS = 40;
const FALLBACK_CHARS = 80;

/**
 * 从本章相关性文本拼 FTS MATCH 串（多短语 OR，偏召回）。
 *
 * @param {unknown} relevanceText
 * @returns {string | null}
 */
export function buildContextFtsQuery(relevanceText) {
  const text = typeof relevanceText === 'string' ? relevanceText.trim() : '';
  if (text === '') return null;
  const lines = text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length >= 2);
  const picks = [];
  const sorted = [...lines].sort((a, b) => b.length - a.length);
  for (const line of sorted) {
    if (picks.length >= MAX_FTS_QUERY_PHRASES) break;
    const clip = line.slice(0, FTS_PHRASE_CHARS).trim();
    if (clip.length < 2) continue;
    if (picks.includes(clip)) continue;
    picks.push(clip);
  }
  if (picks.length === 0) {
    const clip = text.replace(/\s+/g, ' ').slice(0, FTS_PHRASE_CHARS).trim();
    if (clip.length < 2) return null;
    picks.push(clip);
  }
  const parts = picks.map((token) => {
    const escaped = token.replace(/"/g, '""');
    return `"${escaped}"*`;
  });
  return parts.length === 1 ? parts[0] : parts.join(' OR ');
}

/**
 * @param {string} text
 * @param {string} needle
 */
export function buildRecallSnippet(text, needle) {
  const flat = (typeof text === 'string' ? text : '').replace(/\s+/g, ' ').trim();
  if (flat === '') return '';
  const target = typeof needle === 'string' ? needle.trim().toLowerCase() : '';
  const hitAt = target === '' ? -1 : flat.toLowerCase().indexOf(target.slice(0, Math.min(12, target.length)));
  let start;
  let end;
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

/**
 * @typedef {{ entityType: 'chapter' | 'outline' | 'bible', entityId: number, title: string, body: string, rank?: number }} FtsRecallHit
 */

/**
 * @param {unknown} value
 * @returns {FtsRecallHit[]}
 */
export function normalizeFtsRecallHits(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const row of value) {
    if (row === null || typeof row !== 'object') continue;
    const entityType = row.entityType;
    if (entityType !== 'chapter' && entityType !== 'outline' && entityType !== 'bible') continue;
    const entityId =
      typeof row.entityId === 'number' && Number.isInteger(row.entityId) && row.entityId > 0
        ? row.entityId
        : null;
    if (entityId === null) continue;
    const key = `${entityType}:${entityId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const title = typeof row.title === 'string' ? row.title.trim() : '';
    const body = typeof row.body === 'string' ? row.body : '';
    out.push({
      entityType,
      entityId,
      title: title === '' ? '（无标题）' : title,
      body,
      rank: typeof row.rank === 'number' && Number.isFinite(row.rank) ? row.rank : 0,
    });
    if (out.length >= MAX_FTS_RECALL_ITEMS) break;
  }
  return out;
}

/**
 * @param {number[]} pinChapterIds
 * @param {FtsRecallHit[]} hits
 * @param {Set<number>} allowedChapterIds 当前章之前的章节 id
 * @param {number | null} currentChapterId
 * @param {Set<number>} excludeChapterSet
 * @returns {number[]}
 */
export function mergeFtsChapterPins(pinChapterIds, hits, allowedChapterIds, currentChapterId, excludeChapterSet) {
  const merged = pinChapterIds.slice();
  const mergedSet = new Set(merged);
  for (const hit of hits) {
    if (hit.entityType !== 'chapter') continue;
    const id = hit.entityId;
    if (currentChapterId !== null && id === currentChapterId) continue;
    if (excludeChapterSet.has(id)) continue;
    if (!allowedChapterIds.has(id)) continue;
    if (mergedSet.has(id)) continue;
    merged.push(id);
    mergedSet.add(id);
  }
  return merged;
}

/**
 * @param {Array<{ item: object, score: number, index: number }>} ranked
 * @param {FtsRecallHit[]} hits
 */
export function boostBibleRankFromFts(ranked, hits) {
  const bibleIds = new Set(
    hits.filter((hit) => hit.entityType === 'bible').map((hit) => hit.entityId),
  );
  if (bibleIds.size === 0) return ranked;
  return ranked.map((entry) => {
    const id =
      typeof entry.item?.id === 'number' && Number.isInteger(entry.item.id)
        ? entry.item.id
        : null;
    if (id === null || !bibleIds.has(id)) return entry;
    return { ...entry, score: entry.score + FTS_BIBLE_SCORE_BOOST };
  });
}

/**
 * @param {FtsRecallHit[]} hits
 * @param {string} snippetNeedle
 * @param {{ ftsRecallSnippetChars?: number }} limits
 * @returns {{ block: { key: string, label: string, content: string, chars: number } | null, lines: number }}
 */
export function buildFtsRecallBlock(hits, snippetNeedle, limits = {}) {
  const maxSnippet =
    typeof limits.ftsRecallSnippetChars === 'number' && limits.ftsRecallSnippetChars > 0
      ? limits.ftsRecallSnippetChars
      : FTS_RECALL_SNIPPET_CHARS;
  const normalized = normalizeFtsRecallHits(hits);
  if (normalized.length === 0) return { block: null, lines: 0 };
  const typeLabel = { chapter: '章节', outline: '大纲', bible: '设定' };
  const lines = [];
  for (const hit of normalized) {
    const label = typeLabel[hit.entityType] ?? hit.entityType;
    const rawSnippet = buildRecallSnippet(`${hit.title}\n${hit.body}`, snippetNeedle);
    const snippet = clipSnippet(rawSnippet, maxSnippet);
    lines.push(
      `- [${label}] ${hit.title}：${snippet === '' ? '（暂无摘要）' : snippet}`,
    );
  }
  const body = lines.join('\n');
  const content = `【检索召回（情节相关）】\n以下片段由全书 FTS 按本章大纲 / 标题 / 要求检索得到，可与前情、设定对照，勿与已注入内容矛盾：\n${body}`;
  return {
    block: { key: 'fts', label: '检索召回', content, chars: content.length },
    lines: lines.length,
  };
}