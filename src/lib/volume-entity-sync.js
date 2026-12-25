/**
 * 从章节 volume 文本推导卷实体顺序（纯函数）。
 */

import { volumeMatchKey } from './volume-match.js';

function toNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function seqOf(chapter) {
  const value = toNumber(chapter?.seq);
  return value === null ? Number.MAX_SAFE_INTEGER : value;
}

function idOf(chapter) {
  const value = toNumber(chapter?.id);
  return value === null ? Number.MAX_SAFE_INTEGER : value;
}

function sortChapters(chapters) {
  return chapters.slice().sort((a, b) => {
    const bySeq = seqOf(a) - seqOf(b);
    return bySeq !== 0 ? bySeq : idOf(a) - idOf(b);
  });
}

function displayVolumeTitle(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, ' ').trim();
}

/**
 * 按章节出现顺序收集每卷首次出现的展示名与 match_key。
 *
 * @param {object[]} chapters
 * @returns {Array<{ matchKey: string, title: string }>}
 */
export function orderedVolumeDescriptorsFromChapters(chapters) {
  const sorted = sortChapters(Array.isArray(chapters) ? chapters : []);
  /** @type {Array<{ matchKey: string, title: string }>} */
  const out = [];
  const seen = new Set();
  for (const chapter of sorted) {
    const matchKey = volumeMatchKey(chapter?.volume);
    if (matchKey === '' || seen.has(matchKey)) continue;
    seen.add(matchKey);
    const title = displayVolumeTitle(chapter?.volume);
    out.push({ matchKey, title: title === '' ? matchKey : title });
  }
  return out;
}

/**
 * @param {object} chapter
 * @returns {string}
 */
export function chapterVolumeMatchKey(chapter) {
  return volumeMatchKey(chapter?.volume);
}