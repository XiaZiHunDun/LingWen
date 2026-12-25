/**
 * 结构化记忆块：人物状态 / 关系 / 伏笔设定（纯函数）。
 */

import {
  appearanceBoostScore,
  buildCharacterAppearanceMap,
} from './character-appearance.js';
import {
  characterNameIndex,
  relationSummary,
} from './character-relation.js';
import {
  DEFAULT_MEMORY_MAX_TIMELINE,
  formatTimelineEventLine,
  selectTimelineEventsForContext,
} from './chapter-context-timeline.js';

export const DEFAULT_MEMORY_MAX_CHARS = 1_400;
export const DEFAULT_MEMORY_MAX_CHARACTERS = 12;
export const DEFAULT_MEMORY_MAX_RELATIONS = 8;
export const DEFAULT_MEMORY_MAX_FORESHADOW = 8;

/** 设定分类命中任一子串即视为「伏笔」类（去空白后包含匹配）。 */
export const FORESHADOW_CATEGORY_MARKERS = ['伏笔', '未回收伏笔', '线索'];

/** 分类含以下子串视为「已回收」，不再注入未回收伏笔清单（回到主设定块）。 */
export const RESOLVED_FORESHADOW_MARKERS = ['已回收', '已兑现', '已揭示'];

function toText(value) {
  return typeof value === 'string' ? value : '';
}

function toNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function idOf(row) {
  const value = toNumber(row?.id);
  return value === null ? Number.MAX_SAFE_INTEGER : value;
}

function clipText(text, maxChars) {
  const raw = toText(text);
  if (maxChars <= 0 || raw.length <= maxChars) return raw;
  if (maxChars <= 1) return '…';
  return `${raw.slice(0, maxChars - 1)}…`;
}

/**
 * @param {unknown} category
 */
export function isForeshadowBibleCategory(category) {
  const normalized = toText(category).replace(/\s+/g, '');
  if (normalized === '') return false;
  return FORESHADOW_CATEGORY_MARKERS.some((marker) => normalized.includes(marker));
}

/**
 * @param {unknown} category
 */
export function isResolvedForeshadowBibleCategory(category) {
  const normalized = toText(category).replace(/\s+/g, '');
  if (normalized === '') return false;
  return RESOLVED_FORESHADOW_MARKERS.some((marker) => normalized.includes(marker));
}

/**
 * @param {unknown} category
 */
export function isUnresolvedForeshadowBibleCategory(category) {
  return isForeshadowBibleCategory(category) && !isResolvedForeshadowBibleCategory(category);
}

/**
 * @param {object | null | undefined} entry
 */
export function isBibleForeshadowResolved(entry) {
  if (entry === null || entry === undefined || typeof entry !== 'object') return false;
  const flag = entry.foreshadowResolved;
  if (flag === true || flag === 1) return true;
  if (flag === false || flag === 0) return false;
  return isResolvedForeshadowBibleCategory(entry.category);
}

/**
 * 伏笔类且尚未回收（字段优先于分类命名）。
 *
 * @param {object | null | undefined} entry
 */
export function isUnresolvedForeshadowBibleEntry(entry) {
  if (entry === null || entry === undefined || typeof entry !== 'object') return false;
  if (!isForeshadowBibleCategory(entry.category)) return false;
  return !isBibleForeshadowResolved(entry);
}

/**
 * 伏笔类设定从设定集主注入中拆出，改由结构化记忆块呈现。
 *
 * @param {object[]} bible
 */
export function partitionBibleByForeshadow(bible) {
  const main = [];
  const foreshadow = [];
  if (!Array.isArray(bible)) return { main, foreshadow };
  for (const item of bible) {
    if (item === null || typeof item !== 'object') continue;
    if (isUnresolvedForeshadowBibleEntry(item)) foreshadow.push(item);
    else main.push(item);
  }
  return { main, foreshadow };
}

function parseAliasList(raw) {
  const text = toText(raw).trim();
  if (text === '') return [];
  if (text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) {
        return parsed.filter((item) => typeof item === 'string' && item.trim() !== '').map((item) => item.trim());
      }
    } catch {
      // fall through
    }
  }
  return text
    .split(/[,，、]/)
    .map((piece) => piece.trim())
    .filter((piece) => piece !== '');
}

/**
 * @param {object} character
 * @param {string} needle 已归一为小写、空白压缩的检索串
 */
export function scoreCharacterMention(character, needle) {
  if (needle === '') return 0;
  let score = 0;
  const name = toText(character?.name).trim();
  if (name !== '' && needle.includes(name.toLowerCase())) score += 4;
  for (const alias of parseAliasList(character?.aliases)) {
    if (needle.includes(alias.toLowerCase())) score += 3;
  }
  const role = toText(character?.role).trim();
  if (role !== '' && needle.includes(role.toLowerCase())) score += 1;
  return score;
}

function isActiveCharacter(character) {
  const status = toText(character?.status).trim().toLowerCase();
  return status !== 'archived';
}

/**
 * @param {object[]} characters
 * @param {string} relevanceText
 * @param {number} maxCount
 */
export function selectCharactersForMemory(
  characters,
  relevanceText,
  maxCount = DEFAULT_MEMORY_MAX_CHARACTERS,
  appearanceMap = undefined,
) {
  const limit = maxCount > 0 ? Math.floor(maxCount) : DEFAULT_MEMORY_MAX_CHARACTERS;
  const needle = toText(relevanceText).replace(/\s+/g, ' ').trim().toLowerCase();
  const list = Array.isArray(characters) ? characters.filter(isActiveCharacter) : [];
  const scored = list.map((character) => ({
    character,
    score:
      scoreCharacterMention(character, needle) + appearanceBoostScore(appearanceMap, character),
    id: idOf(character),
  }));
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.id - b.id;
  });
  return scored.slice(0, limit).map((row) => row.character);
}

/**
 * @param {object[]} relations
 * @param {object[]} selectedCharacters
 * @param {number} maxCount
 */
export function selectRelationsForMemory(
  relations,
  selectedCharacters,
  maxCount = DEFAULT_MEMORY_MAX_RELATIONS,
) {
  const limit = maxCount > 0 ? Math.floor(maxCount) : DEFAULT_MEMORY_MAX_RELATIONS;
  const idSet = new Set(
    (Array.isArray(selectedCharacters) ? selectedCharacters : []).map((character) => idOf(character)),
  );
  if (idSet.size === 0) return [];
  const list = Array.isArray(relations) ? relations : [];
  const picked = [];
  for (const relation of list) {
    if (relation === null || typeof relation !== 'object') continue;
    const fromId = idOf({ id: relation.fromCharacterId });
    const toId = idOf({ id: relation.toCharacterId });
    if (!idSet.has(fromId) && !idSet.has(toId)) continue;
    picked.push(relation);
    if (picked.length >= limit) break;
  }
  return picked;
}

function formatCharacterLine(character, lineLimit) {
  const name = toText(character?.name).trim() || '未命名';
  const role = toText(character?.role).trim();
  const description = clipText(toText(character?.description).trim(), lineLimit);
  const head = role === '' ? `- ${name}` : `- ${name}（${role}）`;
  return description === '' ? head : `${head}：${description}`;
}

function formatForeshadowLine(entry, lineLimit) {
  const title = toText(entry?.title).trim() || '未命名伏笔';
  const category = toText(entry?.category).trim();
  const content = clipText(toText(entry?.content).trim(), lineLimit);
  const prefix = category === '' ? '' : `[${category}] `;
  return content === '' ? `- ${prefix}${title}` : `- ${prefix}${title}：${content}`;
}

/**
 * @param {{
 *   characters?: object[],
 *   relations?: object[],
 *   foreshadowEntries?: object[],
 *   timelineEvents?: object[],
 *   chapters?: object[],
 *   currentChapter?: object | null,
 *   relevanceText?: string,
 *   maxChars?: number,
 *   maxCharacters?: number,
 *   maxRelations?: number,
 *   maxForeshadow?: number,
 *   maxTimeline?: number,
 *   appearanceMap?: Map<number, { chapterCount: number, mentionCount: number }>,
 * }} [params]
 * @returns {{ key: 'memory', label: string, content: string, chars: number } | null}
 */
export function buildStructuredMemoryBlock(params = {}) {
  const maxChars =
    typeof params.maxChars === 'number' && params.maxChars > 0
      ? Math.floor(params.maxChars)
      : DEFAULT_MEMORY_MAX_CHARS;
  const allCharacters = Array.isArray(params.characters) ? params.characters : [];
  const appearanceMap =
    params.appearanceMap ??
    buildCharacterAppearanceMap(allCharacters, params.chapters ?? [], params.currentChapter ?? null);
  const characters = selectCharactersForMemory(
    allCharacters,
    toText(params.relevanceText),
    params.maxCharacters ?? DEFAULT_MEMORY_MAX_CHARACTERS,
    appearanceMap,
  );
  const relations = selectRelationsForMemory(
    params.relations,
    characters,
    params.maxRelations ?? DEFAULT_MEMORY_MAX_RELATIONS,
  );
  const foreshadowSource = Array.isArray(params.foreshadowEntries) ? params.foreshadowEntries : [];
  const foreshadowLimit =
    typeof params.maxForeshadow === 'number' && params.maxForeshadow > 0
      ? Math.floor(params.maxForeshadow)
      : DEFAULT_MEMORY_MAX_FORESHADOW;
  const foreshadowEntries = foreshadowSource.slice(0, foreshadowLimit);
  const timelineIncluded = selectTimelineEventsForContext(
    params.timelineEvents,
    params.chapters,
    params.currentChapter ?? null,
    params.maxTimeline ?? DEFAULT_MEMORY_MAX_TIMELINE,
  );

  if (
    characters.length === 0 &&
    relations.length === 0 &&
    foreshadowEntries.length === 0 &&
    timelineIncluded.length === 0
  ) {
    return null;
  }

  const nameIndex = characterNameIndex(allCharacters);
  const perLine = Math.max(48, Math.floor(maxChars / 8));
  const sections = [];

  if (characters.length > 0) {
    sections.push(
      `【人物状态】\n${characters.map((character) => formatCharacterLine(character, perLine)).join('\n')}`,
    );
  }
  if (relations.length > 0) {
    sections.push(
      `【人物关系】\n${relations.map((relation) => `- ${relationSummary(relation, nameIndex)}`).join('\n')}`,
    );
  }
  if (timelineIncluded.length > 0) {
    sections.push(
      `【故事时间线（已发生）】\n${timelineIncluded.map((event) => formatTimelineEventLine(event, perLine)).join('\n')}`,
    );
  }
  if (foreshadowEntries.length > 0) {
    sections.push(
      `【未回收伏笔】\n${foreshadowEntries.map((entry) => formatForeshadowLine(entry, perLine)).join('\n')}`,
    );
  }

  const appearanceLines = [];
  for (const character of characters) {
    const id = idOf(character);
    const row = appearanceMap.get(id);
    if (row === undefined || row.mentionCount <= 0) continue;
    const name = toText(character?.name).trim() || '未命名';
    appearanceLines.push(`- ${name}：${row.chapterCount} 章 · ${row.mentionCount} 次提及`);
  }
  if (appearanceLines.length > 0) {
    sections.push(`【出场统计（当前章之前）】\n${appearanceLines.slice(0, 10).join('\n')}`);
  }

  let body = sections.join('\n\n');
  if (body.length > maxChars) {
    body = `${body.slice(0, maxChars - 1)}…`;
  }
  const content = `【结构化记忆】\n${body}\n\n说明：人物、时间线与伏笔须与后文一致，勿提前写尽尚未展开的伏笔。`;
  return {
    key: 'memory',
    label: '结构化记忆',
    content,
    chars: content.length,
    timelineCount: timelineIncluded.length,
  };
}