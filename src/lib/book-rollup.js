/**
 * 全书 / 当前卷滚动摘要（纯函数，由章节 summary 或缓存文本拼装）。
 */

import { clipSummary, SUMMARY_MAX_CHARS } from './chapter-summary.js';
import { volumeMatchKey } from './volume-match.js';

export const ROLLUP_BOOK_MAX_CHARS = 1_500;
export const ROLLUP_VOLUME_MAX_CHARS = 800;
/** 单条章节提要并入滚动摘要时的上限。 */
export const ROLLUP_LINE_SUMMARY_CHARS = 200;

const ELLIPSIS = '…';

function toText(value) {
  return typeof value === 'string' ? value : '';
}

function toNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function toPositiveInt(value, fallback) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const rounded = Math.floor(value);
  return rounded > 0 ? rounded : fallback;
}

function seqOf(chapter) {
  const value = toNumber(chapter?.seq);
  return value === null ? Number.MAX_SAFE_INTEGER : value;
}

function idOf(chapter) {
  const value = toNumber(chapter?.id);
  return value === null ? Number.MAX_SAFE_INTEGER : value;
}

function chapterLabel(chapter) {
  const seq = toNumber(chapter?.seq);
  const title = toText(chapter?.title).trim();
  if (seq !== null && title !== '') return `第 ${seq} 章 ${title}`;
  if (seq !== null) return `第 ${seq} 章`;
  if (title !== '') return title;
  const id = toNumber(chapter?.id);
  return id === null ? '未命名章节' : `章节 ${id}`;
}

function sortChapters(chapters) {
  return chapters.slice().sort((a, b) => {
    const bySeq = seqOf(a) - seqOf(b);
    return bySeq !== 0 ? bySeq : idOf(a) - idOf(b);
  });
}

function chaptersBefore(sorted, current) {
  if (current === null) return [];
  const currentId = toNumber(current?.id);
  if (currentId !== null) {
    const index = sorted.findIndex((chapter) => toNumber(chapter?.id) === currentId);
    if (index >= 0) return sorted.slice(0, index);
  }
  const currentSeq = toNumber(current?.seq);
  const fallbackId = currentId === null ? Number.MAX_SAFE_INTEGER : currentId;
  return sorted.filter((chapter) => {
    const seq = toNumber(chapter?.seq);
    const id = idOf(chapter);
    if (currentSeq !== null && seq !== null && seq !== currentSeq) return seq < currentSeq;
    return id < fallbackId;
  });
}

/**
 * @param {object} chapter
 * @param {number} lineLimit
 */
export function chapterRollupLineText(chapter, lineLimit = ROLLUP_LINE_SUMMARY_CHARS) {
  const label = chapterLabel(chapter);
  const summaryRaw = toText(chapter?.summary).trim();
  if (summaryRaw !== '') {
    return `${label}：${clipSummary(summaryRaw, lineLimit)}`;
  }
  const content = toText(chapter?.content).trim();
  if (content === '') return `${label}：（暂无摘要与正文）`;
  const head = content.length > lineLimit ? `${content.slice(0, lineLimit - 1)}${ELLIPSIS}` : content;
  return `${label}：（无摘要，取正文开头）${head}`;
}

/**
 * 从近到远拼接章节提要，总长不超过 maxChars。
 *
 * @param {object[]} chaptersOrderedAsc
 * @param {number} maxChars
 * @param {number} lineLimit
 */
export function stitchChapterRollupLines(chaptersOrderedAsc, maxChars, lineLimit = ROLLUP_LINE_SUMMARY_CHARS) {
  const max = toPositiveInt(maxChars, ROLLUP_BOOK_MAX_CHARS);
  if (!Array.isArray(chaptersOrderedAsc) || chaptersOrderedAsc.length === 0) return '';

  const lines = [];
  let used = 0;
  let omitted = 0;

  for (let index = chaptersOrderedAsc.length - 1; index >= 0; index -= 1) {
    const line = chapterRollupLineText(chaptersOrderedAsc[index], lineLimit);
    const extra = lines.length === 0 ? line.length : line.length + 1;
    if (used + extra > max) {
      omitted = index + 1;
      break;
    }
    lines.unshift(line);
    used += extra;
  }

  if (lines.length === 0 && chaptersOrderedAsc.length > 0) {
    const last = chaptersOrderedAsc[chaptersOrderedAsc.length - 1];
    const forced = chapterRollupLineText(last, Math.min(lineLimit, max - 1));
    const clipped =
      forced.length > max ? `${forced.slice(0, Math.max(1, max - 1))}${ELLIPSIS}` : forced;
    lines.push(clipped);
    omitted = chaptersOrderedAsc.length - 1;
    used = clipped.length;
  }

  if (omitted > 0) {
    const notice = `（更早 ${omitted} 章提要已省略，详见前情提要 / 检索召回）`;
    if (used + notice.length + (lines.length > 0 ? 1 : 0) <= max) {
      lines.unshift(notice);
    }
  }
  return lines.join('\n');
}

/**
 * @param {object[]} chapters
 * @param {object | null} currentChapter
 * @param {{
 *   bookMaxChars?: number,
 *   volumeMaxChars?: number,
 *   lineSummaryChars?: number,
 *   excludeChapterIds?: number[],
 * }} [options]
 */
export function buildRollingRollupTexts(chapters, currentChapter, options = {}) {
  const bookMax = toPositiveInt(options.bookMaxChars, ROLLUP_BOOK_MAX_CHARS);
  const volumeMax = toPositiveInt(options.volumeMaxChars, ROLLUP_VOLUME_MAX_CHARS);
  const lineLimit = toPositiveInt(options.lineSummaryChars, ROLLUP_LINE_SUMMARY_CHARS);

  const sorted = sortChapters(Array.isArray(chapters) ? chapters : []);
  const excludeSet = new Set(
    Array.isArray(options.excludeChapterIds)
      ? options.excludeChapterIds.filter((id) => typeof id === 'number' && id > 0)
      : [],
  );
  const before = chaptersBefore(sorted, currentChapter).filter(
    (chapter) => !excludeSet.has(idOf(chapter)),
  );
  const bookBody = stitchChapterRollupLines(before, bookMax, lineLimit);

  const currentVolumeKey = volumeMatchKey(currentChapter?.volume);
  let volumeBody = '';
  let volumeLabel = '';
  if (currentVolumeKey !== '') {
    const inVolume = before.filter((chapter) => volumeMatchKey(chapter?.volume) === currentVolumeKey);
    volumeBody = stitchChapterRollupLines(inVolume, volumeMax, lineLimit);
    volumeLabel = toText(currentChapter?.volume).replace(/\s+/g, ' ').trim();
  }

  return {
    bookBody,
    volumeBody,
    volumeLabel,
    chapterCount: before.length,
    volumeChapterCount: currentVolumeKey === '' ? 0 : before.filter((c) => volumeMatchKey(c?.volume) === currentVolumeKey).length,
  };
}

/**
 * @param {{
 *   cachedBookRollup?: unknown,
 *   bookBody?: string,
 *   volumeBody?: string,
 *   volumeLabel?: string,
 * }} parts
 */
export function buildRollupPromptBlock(parts) {
  const cached = toText(parts.cachedBookRollup).trim();
  const bookBody = toText(parts.bookBody).trim();
  const volumeBody = toText(parts.volumeBody).trim();
  const volumeLabel = toText(parts.volumeLabel).trim();

  const sections = [];
  if (cached !== '') {
    sections.push(`【全书浓缩（已缓存）】\n${clipSummary(cached, ROLLUP_BOOK_MAX_CHARS)}`);
  }
  if (bookBody !== '') {
    sections.push(`【全书滚动提要（截至上一章）】\n${bookBody}`);
  }
  if (volumeBody !== '' && volumeLabel !== '') {
    sections.push(`【当前卷「${volumeLabel}」滚动提要】\n${volumeBody}`);
  }
  if (sections.length === 0) return null;

  const body = sections.join('\n\n');
  const content = `【滚动摘要】\n${body}\n\n说明：以上为已完成章节的提要压缩，写作时保持与后文设定一致，勿提前剧透本章大纲尚未展开的情节。`;
  return { key: 'rollup', label: '滚动摘要', content, chars: content.length };
}

/**
 * @param {unknown} raw
 */
export function parseRollupMeta(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return { throughChapterId: null, updatedAt: null };
  try {
    const data = JSON.parse(raw);
    if (data === null || typeof data !== 'object') {
      return { throughChapterId: null, updatedAt: null };
    }
    const throughChapterId =
      typeof data.throughChapterId === 'number' && Number.isInteger(data.throughChapterId)
        ? data.throughChapterId
        : null;
    const updatedAt = typeof data.updatedAt === 'string' ? data.updatedAt : null;
    return { throughChapterId, updatedAt };
  } catch {
    return { throughChapterId: null, updatedAt: null };
  }
}

/**
 * LLM 缓存是否仍可覆盖「全书浓缩」段（through 章节仍是当前章之前）。
 *
 * @param {{ throughChapterId?: number | null }} meta
 * @param {object | null} previousChapter
 */
/**
 * 写作本章时，全书浓缩应涵盖的最后一章 id（上一章；首章返回 null）。
 *
 * @param {object[]} chapters
 * @param {number | null} currentChapterId
 * @returns {number | null}
 */
export function resolveRollupThroughChapterId(chapters, currentChapterId) {
  if (currentChapterId === null || !Number.isInteger(currentChapterId)) return null;
  const sorted = sortChapters(Array.isArray(chapters) ? chapters : []);
  const index = sorted.findIndex((chapter) => idOf(chapter) === currentChapterId);
  if (index <= 0) return null;
  const previous = sorted[index - 1];
  const prevId = idOf(previous);
  return prevId === Number.MAX_SAFE_INTEGER ? null : prevId;
}

export function isRollupCacheFresh(meta, previousChapter) {
  if (meta?.throughChapterId === null || meta?.throughChapterId === undefined) return false;
  if (previousChapter === null) return true;
  const prevId = toNumber(previousChapter?.id);
  if (prevId === null) return false;
  return meta.throughChapterId >= prevId;
}