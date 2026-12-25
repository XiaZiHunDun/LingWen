/**
 * 人物在章节正文/标题中的出场统计（纯函数）。
 */

function toText(value) {
  return typeof value === 'string' ? value : '';
}

function toNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function idOf(chapter) {
  const value = toNumber(chapter?.id);
  return value === null ? Number.MAX_SAFE_INTEGER : value;
}

function seqOf(chapter) {
  const value = toNumber(chapter?.seq);
  return value === null ? Number.MAX_SAFE_INTEGER : value;
}

function sortChapters(chapters) {
  return chapters.slice().sort((a, b) => {
    const bySeq = seqOf(a) - seqOf(b);
    return bySeq !== 0 ? bySeq : idOf(a) - idOf(b);
  });
}

function parseAliasList(raw) {
  const text = toText(raw).trim();
  if (text === '') return [];
  if (text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) {
        return parsed
          .filter((item) => typeof item === 'string' && item.trim() !== '')
          .map((item) => item.trim());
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
 * @returns {string[]}
 */
export function characterSearchTerms(character) {
  const terms = [];
  const name = toText(character?.name).trim();
  if (name.length >= 2) terms.push(name);
  for (const alias of parseAliasList(character?.aliases)) {
    if (alias.length >= 2) terms.push(alias);
  }
  const seen = new Set();
  const out = [];
  for (const term of terms) {
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(term);
  }
  return out;
}

/**
 * @param {string} haystack 已小写
 * @param {string} needle 原文（会 toLowerCase）
 */
function countOccurrencesLower(haystack, needle) {
  if (haystack === '' || needle === '') return 0;
  const term = needle.toLowerCase();
  let count = 0;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(term, from);
    if (at < 0) break;
    count += 1;
    from = at + term.length;
  }
  return count;
}

/**
 * @param {string} text
 * @param {string[]} terms
 */
export function countCharacterMentionsInText(text, terms) {
  const haystack = toText(text).toLowerCase();
  if (haystack === '' || !Array.isArray(terms) || terms.length === 0) return 0;
  let total = 0;
  for (const term of terms) {
    total += countOccurrencesLower(haystack, term);
  }
  return total;
}

/**
 * 与 chapter-context 的 chaptersBefore 口径一致。
 *
 * @param {object[]} sortedChapters
 * @param {object | null} currentChapter
 */
export function chaptersBeforeForAppearance(sortedChapters, currentChapter) {
  if (currentChapter === null || currentChapter === undefined) return [];
  const sorted = Array.isArray(sortedChapters) ? sortedChapters : [];
  const currentId = toNumber(currentChapter?.id);
  if (currentId !== null) {
    const index = sorted.findIndex((chapter) => toNumber(chapter?.id) === currentId);
    if (index >= 0) return sorted.slice(0, index);
  }
  const currentSeq = toNumber(currentChapter?.seq);
  const fallbackId = currentId === null ? Number.MAX_SAFE_INTEGER : currentId;
  return sorted.filter((chapter) => {
    const seq = toNumber(chapter?.seq);
    const id = idOf(chapter);
    if (currentSeq !== null && seq !== null && seq !== currentSeq) return seq < currentSeq;
    return id < fallbackId;
  });
}

/**
 * @param {object[]} characters
 * @param {object[]} chapters
 * @param {object | null} [currentChapter]
 * @returns {Map<number, { chapterCount: number, mentionCount: number }>}
 */
export function buildCharacterAppearanceMap(characters, chapters, currentChapter = null) {
  const sorted = sortChapters(Array.isArray(chapters) ? chapters : []);
  const scope =
    currentChapter === null || currentChapter === undefined
      ? sorted
      : chaptersBeforeForAppearance(sorted, currentChapter);
  /** @type {Map<number, { chapterCount: number, mentionCount: number }>} */
  const map = new Map();
  const list = Array.isArray(characters) ? characters : [];
  for (const character of list) {
    if (character === null || typeof character !== 'object') continue;
    const id = toNumber(character.id);
    if (id === null) continue;
    const terms = characterSearchTerms(character);
    if (terms.length === 0) {
      map.set(id, { chapterCount: 0, mentionCount: 0 });
      continue;
    }
    let chapterCount = 0;
    let mentionCount = 0;
    for (const chapter of scope) {
      const blob = `${toText(chapter?.title)}\n${toText(chapter?.content)}`;
      const hits = countCharacterMentionsInText(blob, terms);
      if (hits > 0) {
        chapterCount += 1;
        mentionCount += hits;
      }
    }
    map.set(id, { chapterCount, mentionCount });
  }
  return map;
}

/**
 * @param {Map<number, { chapterCount: number, mentionCount: number }>} appearanceMap
 * @param {object} character
 */
export function appearanceBoostScore(appearanceMap, character) {
  const id = toNumber(character?.id);
  if (id === null || appearanceMap === undefined) return 0;
  const row = appearanceMap.get(id);
  if (row === undefined) return 0;
  return row.chapterCount * 2 + Math.min(row.mentionCount, 24);
}