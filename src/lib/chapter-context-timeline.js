/**
 * 时间线事件筛选与格式化（写作上下文用，纯函数）。
 */

export const DEFAULT_MEMORY_MAX_TIMELINE = 12;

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

function eventChapterId(event) {
  return toNumber(event?.chapterId ?? event?.chapter_id);
}

function sortTimelineEvents(events) {
  return events.slice().sort((a, b) => {
    const byOrder = (toNumber(a?.sortOrder ?? a?.sort_order) ?? 0) - (toNumber(b?.sortOrder ?? b?.sort_order) ?? 0);
    if (byOrder !== 0) return byOrder;
    const aId = toNumber(a?.id) ?? Number.MAX_SAFE_INTEGER;
    const bId = toNumber(b?.id) ?? Number.MAX_SAFE_INTEGER;
    return aId - bId;
  });
}

/**
 * 纳入：无 chapter_id 的世界线锚点 + 已发生章节（严格早于当前章）上的事件。
 *
 * @param {object[]} events
 * @param {object[]} chapters
 * @param {object | null} currentChapter
 * @param {number} [maxItems]
 */
export function selectTimelineEventsForContext(
  events,
  chapters,
  currentChapter,
  maxItems = DEFAULT_MEMORY_MAX_TIMELINE,
) {
  const limit = maxItems > 0 ? Math.floor(maxItems) : DEFAULT_MEMORY_MAX_TIMELINE;
  const sortedChapters = sortChapters(Array.isArray(chapters) ? chapters : []);
  const before = chaptersBefore(sortedChapters, currentChapter);
  const beforeIds = new Set(before.map((chapter) => idOf(chapter)));
  const ordered = sortTimelineEvents(Array.isArray(events) ? events : []);
  const picked = [];
  for (const event of ordered) {
    if (event === null || typeof event !== 'object') continue;
    const chapterId = eventChapterId(event);
    if (chapterId === null) {
      picked.push(event);
      continue;
    }
    if (beforeIds.has(chapterId)) picked.push(event);
  }
  return picked.slice(0, limit);
}

/**
 * @param {object} event
 * @param {number} lineLimit
 */
export function formatTimelineEventLine(event, lineLimit) {
  const title = toText(event?.title).trim() || '未命名事件';
  const timeLabel = toText(event?.timeLabel ?? event?.time_label).trim();
  const description = toText(event?.description).trim();
  const clipped =
    description.length > lineLimit ? `${description.slice(0, lineLimit - 1)}…` : description;
  const head = timeLabel === '' ? title : `[${timeLabel}] ${title}`;
  return clipped === '' ? `- ${head}` : `- ${head}：${clipped}`;
}