/**
 * 全书查找替换（book-wide find & replace）。
 *
 * 设计要点：
 *   1. 纯计算 + 持久化分离：
 *        - countOccurrences / buildSnippets / applyReplacement 是**纯函数**，无副作用；
 *        - previewBookReplace 只读（不写库），用于「先预览」；
 *        - replaceBookText 才是写操作，且整体包在 **better-sqlite3 事务**里。
 *   2. 原子性：一次替换 = 一个事务。事务内按章节做两步：
 *        a. 用**替换前**正文写一条 chapter_revisions 历史快照（source = 'manual'，
 *           与手动编辑同口径，复用仓储层既有的来源白名单，不改 repo.js）；
 *        b. UPDATE chapters SET content / word_count / updated_at。
 *      update 影响行数不为 1 即抛出异常；任何异常都会让 better-sqlite3 自动
 *      ROLLBACK，因此正文、字数、快照三者要么全部生效、要么全部不生效。
 *   3. 字数重算走 src/lib/wordcount.js 的 countWords()，与 repo 写入路径同一口径；
 *      快照里的 wordCount 同样用当前正文重算（不信任库里可能过期的旧值）。
 *   4. 不触碰章节的 status / summary / seq / outline_id 等其它字段：换词不改变
 *      「章节是否为空 / 是否定稿」的既有语义，避免影响既有状态机。
 *      **章节标题**只改 title 一列（不动 content / word_count / updated_at）。
 *   5. 匹配口径：区分大小写的**字面量**匹配（非正则），逐个非重叠命中；
 *      query 为空串时一律视为 0 命中，绝不做「空串匹配每处」的危险操作。
 *   6. 作用范围（批次 AQ）：正文（章节 content）、章节标题、大纲 title/summary、
 *      设定集 title/content/aliases。前三项之外的历史快照只给正文命中的章节写，
 *      标题 / 大纲 / 设定集**不**写 chapter_revisions。
 *   7. 既有字段语义保持不变：totalMatches / chapterCount / chapters 始终只表示正文；
 *      新增字段才描述标题 / 大纲 / 设定集，grandTotal 为四者之和。
 */

import { randomUUID } from 'node:crypto';
import { getDb } from './db.js';
import { countWords } from './wordcount.js';
import { listChapters, listOutlines, listBible } from './repo.js';
import { parseAliases, aliasesToColumn } from './bible-aliases.js';

/** 单个章节预演时最多返回的上下文片段数。 */
const MAX_SNIPPETS = 2;

/** 上下文片段的左右保留字符数。 */
const SNIPPET_RADIUS = 22;

/** 历史快照来源（复用 repo 既有白名单里的 'manual'）。 */
const REVISION_SOURCE = 'manual';

/**
 * 统计 query 在 text 中出现的次数（非重叠、区分大小写、纯字面量）。
 * query 为空串 / 非字符串 / text 非字符串时返回 0。
 * @param {unknown} text
 * @param {unknown} query
 * @returns {number}
 */
export function countOccurrences(text, query) {
  if (typeof text !== 'string' || typeof query !== 'string' || query === '') return 0;
  if (text === '') return 0;
  let count = 0;
  let index = text.indexOf(query);
  while (index !== -1) {
    count += 1;
    index = text.indexOf(query, index + query.length);
  }
  return count;
}

/**
 * 只替换正文中的字面量 query（全部非重叠命中），不做正则解释。
 * @param {unknown} text
 * @param {unknown} query
 * @param {unknown} replacement
 * @returns {string}
 */
export function applyReplacement(text, query, replacement) {
  const source = typeof text === 'string' ? text : '';
  if (typeof query !== 'string' || query === '') return source;
  const next = typeof replacement === 'string' ? replacement : '';
  return source.split(query).join(next);
}

/**
 * 把空白（含换行）压成单个空格，便于在紧凑的行内展示上下文。
 * @param {string} value
 * @returns {string}
 */
function squash(value) {
  return value.replace(/\s+/g, ' ');
}

/**
 * 为一处正文生成若干上下文片段：{ before, match, after }，命中词单独返回便于高亮。
 * 片段两端被裁掉时补省略号「…」。
 * @param {string} content
 * @param {string} query
 * @param {number} [limit] 最多片段数
 * @returns {Array<{ before: string, match: string, after: string }>}
 */
export function buildSnippets(content, query, limit = MAX_SNIPPETS) {
  if (typeof content !== 'string' || typeof query !== 'string' || query === '') return [];
  const snippets = [];
  const max = Number.isInteger(limit) && limit > 0 ? limit : MAX_SNIPPETS;
  let index = content.indexOf(query);
  while (index !== -1 && snippets.length < max) {
    const start = Math.max(0, index - SNIPPET_RADIUS);
    const end = Math.min(content.length, index + query.length + SNIPPET_RADIUS);
    const beforeRaw = squash(content.slice(start, index));
    const afterRaw = squash(content.slice(index + query.length, end));
    snippets.push({
      before: (start > 0 ? '…' : '') + beforeRaw,
      match: query,
      after: afterRaw + (end < content.length ? '…' : ''),
    });
    index = content.indexOf(query, index + query.length);
  }
  return snippets;
}

/**
 * 标题兜底（与既有导出逻辑一致：空标题显示「未命名」）。
 * @param {unknown} title
 * @returns {string}
 */
function safeTitle(title) {
  return typeof title === 'string' && title.trim() !== '' ? title : '未命名';
}

/**
 * 把 seq 归一成 number|null。
 * @param {unknown} seq
 * @returns {number|null}
 */
function safeSeq(seq) {
  return typeof seq === 'number' ? seq : null;
}

/** 章节行 → 正文命中项（无命中返回 null）。 */
function toChapterContentItem(chapter, q) {
  const content = typeof chapter.content === 'string' ? chapter.content : '';
  const matches = countOccurrences(content, q);
  if (matches === 0) return null;
  return {
    chapterId: Number(chapter.id),
    seq: safeSeq(chapter.seq),
    title: safeTitle(chapter.title),
    matches,
    wordCount: Number(chapter.wordCount ?? 0),
  };
}

/** 章节标题命中项（无命中返回 null）。 */
function toChapterTitleItem(chapter, q) {
  const title = typeof chapter.title === 'string' ? chapter.title : '';
  const matches = countOccurrences(title, q);
  if (matches === 0) return null;
  return {
    chapterId: Number(chapter.id),
    seq: safeSeq(chapter.seq),
    title: safeTitle(title),
    matches,
  };
}

/** 大纲命中项（title + summary，无命中返回 null）。 */
function toOutlineItem(outline, q) {
  const title = typeof outline.title === 'string' ? outline.title : '';
  const summary = typeof outline.summary === 'string' ? outline.summary : '';
  const titleMatches = countOccurrences(title, q);
  const summaryMatches = countOccurrences(summary, q);
  const matches = titleMatches + summaryMatches;
  if (matches === 0) return null;
  return {
    outlineId: Number(outline.id),
    seq: safeSeq(outline.seq),
    title: safeTitle(title),
    titleMatches,
    summaryMatches,
    matches,
  };
}

/**
 * 设定集命中项（title + content + 逐个 aliases），无命中返回 null。
 * aliases 一律走 parseAliases 解析后逐个别名计数。
 */
function toBibleItem(entry, q) {
  const title = typeof entry.title === 'string' ? entry.title : '';
  const content = typeof entry.content === 'string' ? entry.content : '';
  const aliases = parseAliases(entry.aliases);
  const titleMatches = countOccurrences(title, q);
  const contentMatches = countOccurrences(content, q);
  let aliasMatches = 0;
  for (const alias of aliases) aliasMatches += countOccurrences(alias, q);
  const matches = titleMatches + contentMatches + aliasMatches;
  if (matches === 0) return null;
  return {
    bibleId: Number(entry.id),
    title: safeTitle(title),
    titleMatches,
    contentMatches,
    aliasMatches,
    matches,
  };
}

/** 概要列表按 seq/id 升序收集（list* 已排序，这里保持顺序）。 */
function collect(items, mapper, q) {
  const out = [];
  let total = 0;
  for (const item of items) {
    const mapped = mapper(item, q);
    if (mapped === null) continue;
    total += mapped.matches;
    out.push(mapped);
  }
  return { total, items: out };
}

/**
 * 预览：全书范围内 query 出现在正文 / 章节标题 / 大纲 / 设定集的哪些条目、
 * 各命中多少次、正文上下文片段。只读，不写任何表。
 *
 * 既有字段（totalMatches / chapterCount / chapters）语义不变：只统计正文。
 * @param {number|string} bookId
 * @param {string} query
 * @returns {{ query: string, totalMatches: number, chapterCount: number,
 *   chapters: Array<{ chapterId: number, seq: number|null, title: string, matches: number,
 *     wordCount: number, snippets: Array<{ before: string, match: string, after: string }> }>,
 *   chapterTitleMatches: number,
 *   chapterTitles: Array<{ chapterId: number, seq: number|null, title: string, matches: number }>,
 *   outlineMatches: number,
 *   outlines: Array<{ outlineId: number, seq: number|null, title: string,
 *     titleMatches: number, summaryMatches: number, matches: number }>,
 *   bibleMatches: number,
 *   bible: Array<{ bibleId: number, title: string, titleMatches: number,
 *     contentMatches: number, aliasMatches: number, matches: number }>,
 *   grandTotal: number }}
 */
export function previewBookReplace(bookId, query) {
  const q = typeof query === 'string' ? query : '';
  const chapters = listChapters(bookId);
  const items = [];
  let totalMatches = 0;

  for (const chapter of chapters) {
    const mapped = toChapterContentItem(chapter, q);
    if (mapped === null) continue;
    totalMatches += mapped.matches;
    const content = typeof chapter.content === 'string' ? chapter.content : '';
    items.push({ ...mapped, snippets: buildSnippets(content, q) });
  }

  const titles = collect(chapters, toChapterTitleItem, q);
  const outlineResult = collect(listOutlines(bookId), toOutlineItem, q);
  const bibleResult = collect(listBible(bookId), toBibleItem, q);

  return {
    query: q,
    totalMatches,
    chapterCount: items.length,
    chapters: items,
    chapterTitleMatches: titles.total,
    chapterTitles: titles.items,
    outlineMatches: outlineResult.total,
    outlines: outlineResult.items,
    bibleMatches: bibleResult.total,
    bible: bibleResult.items,
    grandTotal: totalMatches + titles.total + outlineResult.total + bibleResult.total,
  };
}

/**
 * 生成替换计划（纯读取，不写库）：正文 / 章节标题 / 大纲 / 设定集四类目标值。
 * 只有原值确实含 query 才进入计划；空 query 时计划必然为空。
 * @param {number|string} bookId
 * @param {string} query
 * @param {string} replacement
 * @returns {{ chapters: Array<object>, chapterTitles: Array<object>,
 *   outlines: Array<object>, bible: Array<object> }}
 */
function buildPlan(bookId, query, replacement) {
  const chapterPlan = [];
  const titlePlan = [];

  for (const chapter of listChapters(bookId)) {
    const content = typeof chapter.content === 'string' ? chapter.content : '';
    const matches = countOccurrences(content, query);
    if (matches > 0) {
      const replaced = applyReplacement(content, query, replacement);
      chapterPlan.push({
        chapterId: Number(chapter.id),
        seq: safeSeq(chapter.seq),
        title: safeTitle(chapter.title),
        matches,
        content,
        replaced,
        oldWordCount: countWords(content),
        newWordCount: countWords(replaced),
      });
    }
    const title = typeof chapter.title === 'string' ? chapter.title : '';
    const titleMatches = countOccurrences(title, query);
    if (titleMatches > 0) {
      titlePlan.push({
        chapterId: Number(chapter.id),
        seq: safeSeq(chapter.seq),
        title: safeTitle(title),
        matches: titleMatches,
        newTitle: applyReplacement(title, query, replacement),
      });
    }
  }

  const outlinePlan = [];
  for (const outline of listOutlines(bookId)) {
    const title = typeof outline.title === 'string' ? outline.title : '';
    const summary = typeof outline.summary === 'string' ? outline.summary : '';
    const titleMatches = countOccurrences(title, query);
    const summaryMatches = countOccurrences(summary, query);
    if (titleMatches + summaryMatches === 0) continue;
    outlinePlan.push({
      outlineId: Number(outline.id),
      seq: safeSeq(outline.seq),
      title: safeTitle(title),
      titleMatches,
      summaryMatches,
      matches: titleMatches + summaryMatches,
      newTitle: applyReplacement(title, query, replacement),
      newSummary: applyReplacement(summary, query, replacement),
    });
  }

  const biblePlan = [];
  for (const entry of listBible(bookId)) {
    const title = typeof entry.title === 'string' ? entry.title : '';
    const content = typeof entry.content === 'string' ? entry.content : '';
    const aliases = parseAliases(entry.aliases);
    const titleMatches = countOccurrences(title, query);
    const contentMatches = countOccurrences(content, query);
    let aliasMatches = 0;
    for (const alias of aliases) aliasMatches += countOccurrences(alias, query);
    if (titleMatches + contentMatches + aliasMatches === 0) continue;
    const newTitle = applyReplacement(title, query, replacement);
    const newAliases = replaceAliasList(aliases, query, replacement, newTitle.trim());
    biblePlan.push({
      bibleId: Number(entry.id),
      title: safeTitle(title),
      titleMatches,
      contentMatches,
      aliasMatches,
      matches: titleMatches + contentMatches + aliasMatches,
      newTitle,
      newContent: applyReplacement(content, query, replacement),
      newAliases: aliasesToColumn(newAliases) ?? '[]',
    });
  }

  return { chapters: chapterPlan, chapterTitles: titlePlan, outlines: outlinePlan, bible: biblePlan };
}

/**
 * 别名数组的整体替换口径：逐个 applyReplacement → trim → 去空 → 去重（保序）
 * → 剔除与替换后新标题相同的项（沿用 normalizeAliases 的口径）。
 * @param {string[]} aliases parseAliases 的结果
 * @param {string} query
 * @param {string} replacement
 * @param {string} newTitle 替换后的标题（已 trim）
 * @returns {string[]}
 */
function replaceAliasList(aliases, query, replacement, newTitle) {
  const next = [];
  for (const alias of aliases) {
    const replaced = applyReplacement(alias, query, replacement).trim();
    if (replaced === '') continue;
    if (newTitle !== '' && replaced === newTitle) continue;
    if (next.includes(replaced)) continue;
    next.push(replaced);
  }
  return next;
}

/**
 * 拼装替换结果文案：三个新区块都为 0 时与旧文案完全一致；
 * 否则在旧文案后追加「；另替换章节标题 A 处、大纲 B 处、设定 C 处」（只列非零项）。
 * @param {string} base
 * @param {{ chapterTitleMatches: number, outlineMatches: number, bibleMatches: number }} extra
 * @returns {string}
 */
function buildMessage(base, extra) {
  const parts = [];
  if (extra.chapterTitleMatches > 0) parts.push(`章节标题 ${extra.chapterTitleMatches} 处`);
  if (extra.outlineMatches > 0) parts.push(`大纲 ${extra.outlineMatches} 处`);
  if (extra.bibleMatches > 0) parts.push(`设定 ${extra.bibleMatches} 处`);
  return parts.length === 0 ? base : `${base}；另替换${parts.join('、')}`;
}

/**
 * 全书替换：原子地把 query 全部换成 replacement。
 *
 * 作用范围：章节正文、章节标题、大纲 title/summary、设定集 title/content/aliases。
 * 事务内对每个正文命中章节先写历史快照（旧正文），再更新正文 + 重算 word_count +
 * 刷新 updated_at；标题 / 大纲 / 设定集只更新对应列、不写 chapter_revisions。
 * 任一步抛错则整个事务回滚。
 *
 * @param {number|string} bookId
 * @param {{ query?: string, replacement?: string, onChapterUpdated?: (item: {
 *   chapterId: number, seq: number|null, title: string, matches: number,
 *   newWordCount: number, oldWordCount: number }) => void }} [options]
 *   onChapterUpdated：每成功更新一章正文后调用（事务内）。抛错即触发整体回滚，
 *   测试用它模拟中途异常；生产路径一般不需要。
 * @returns {{ query: string, replacement: string, totalMatches: number, chapterCount: number,
 *   wordCountDelta: number, message: string,
 *   chapters: Array<{ chapterId: number, seq: number|null, title: string, matches: number,
 *     wordCount: number, oldWordCount: number }>,
 *   chapterTitleMatches: number,
 *   chapterTitles: Array<{ chapterId: number, seq: number|null, title: string, matches: number }>,
 *   outlineMatches: number,
 *   outlines: Array<{ outlineId: number, seq: number|null, title: string,
 *     titleMatches: number, summaryMatches: number, matches: number }>,
 *   bibleMatches: number,
 *   bible: Array<{ bibleId: number, title: string, titleMatches: number,
 *     contentMatches: number, aliasMatches: number, matches: number }> }}
 * @throws {RangeError} query 为空时
 */
export function replaceBookText(bookId, { query, replacement = '', onChapterUpdated } = {}) {
  const q = typeof query === 'string' ? query : '';
  const next = typeof replacement === 'string' ? replacement : '';
  if (q === '') throw new RangeError('查找词不能为空');
  if (q === next) throw new RangeError('新词与查找词相同，无需替换');

  const db = getDb();
  const plan = buildPlan(bookId, q, next);
  const emptyExtras = { chapterTitleMatches: 0, outlineMatches: 0, bibleMatches: 0 };

  const totalPlanned =
    plan.chapters.length + plan.chapterTitles.length + plan.outlines.length + plan.bible.length;
  if (totalPlanned === 0) {
    return {
      query: q,
      replacement: next,
      totalMatches: 0,
      chapterCount: 0,
      wordCountDelta: 0,
      message: '共替换 0 处，涉及 0 章',
      chapters: [],
      ...emptyExtras,
      chapterTitles: [],
      outlines: [],
      bible: [],
    };
  }

  const insertRevision = db.prepare(
    `INSERT INTO chapter_revisions (id, chapter_id, content, word_count, source, created_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))`,
  );
  const updateChapterStmt = db.prepare(
    `UPDATE chapters
        SET content = ?, word_count = ?, updated_at = datetime('now'),
            version = COALESCE(version, 0) + 1
      WHERE id = ? AND book_id = ?`,
  );
  const updateChapterTitleStmt = db.prepare(
    'UPDATE chapters SET title = ?, version = COALESCE(version, 0) + 1 WHERE id = ? AND book_id = ?',
  );
  const updateOutlineStmt = db.prepare(
    'UPDATE outlines SET title = ?, summary = ? WHERE id = ? AND book_id = ?',
  );
  const updateBibleStmt = db.prepare(
    'UPDATE bible SET title = ?, content = ?, aliases = ? WHERE id = ? AND book_id = ?',
  );

  // 单一事务：正文快照 + 四类更新同生共死。
  const apply = db.transaction((fullPlan) => {
    const appliedChapters = [];
    for (const item of fullPlan.chapters) {
      // 1) 历史版本快照：存「替换前」正文，字数按旧正文重算。
      insertRevision.run(
        randomUUID(),
        item.chapterId,
        item.content,
        item.oldWordCount,
        REVISION_SOURCE,
      );
      // 2) 正文 + 字数 + updated_at 一起更新；影响行数异常视为致命错误。
      const info = updateChapterStmt.run(item.replaced, item.newWordCount, item.chapterId, bookId);
      if (!info || info.changes !== 1) {
        throw new Error(`章节 ${item.chapterId} 更新失败，已回滚本次全书替换`);
      }
      appliedChapters.push(item);
      if (typeof onChapterUpdated === 'function') {
        onChapterUpdated({
          chapterId: item.chapterId,
          seq: item.seq,
          title: item.title,
          matches: item.matches,
          oldWordCount: item.oldWordCount,
          newWordCount: item.newWordCount,
        });
      }
    }

    // 3) 章节标题：只改 title，不动 content / word_count / updated_at，也不写快照。
    const appliedTitles = [];
    for (const item of fullPlan.chapterTitles) {
      const info = updateChapterTitleStmt.run(item.newTitle, item.chapterId, bookId);
      if (!info || info.changes !== 1) {
        throw new Error(`章节 ${item.chapterId} 标题更新失败，已回滚本次全书替换`);
      }
      appliedTitles.push(item);
    }

    // 4) 大纲：title + summary。
    const appliedOutlines = [];
    for (const item of fullPlan.outlines) {
      const info = updateOutlineStmt.run(item.newTitle, item.newSummary, item.outlineId, bookId);
      if (!info || info.changes !== 1) {
        throw new Error(`大纲 ${item.outlineId} 更新失败，已回滚本次全书替换`);
      }
      appliedOutlines.push(item);
    }

    // 5) 设定集：title + content + aliases（aliases 落库为 JSON 数组字符串）。
    const appliedBible = [];
    for (const item of fullPlan.bible) {
      const info = updateBibleStmt.run(
        item.newTitle,
        item.newContent,
        item.newAliases,
        item.bibleId,
        bookId,
      );
      if (!info || info.changes !== 1) {
        throw new Error(`设定 ${item.bibleId} 更新失败，已回滚本次全书替换`);
      }
      appliedBible.push(item);
    }

    return { appliedChapters, appliedTitles, appliedOutlines, appliedBible };
  });

  const applied = apply(plan);
  const totalMatches = applied.appliedChapters.reduce((sum, item) => sum + item.matches, 0);
  const wordCountDelta = applied.appliedChapters.reduce(
    (sum, item) => sum + (item.newWordCount - item.oldWordCount),
    0,
  );
  const chapterTitleMatches = applied.appliedTitles.reduce((sum, item) => sum + item.matches, 0);
  const outlineMatches = applied.appliedOutlines.reduce((sum, item) => sum + item.matches, 0);
  const bibleMatches = applied.appliedBible.reduce((sum, item) => sum + item.matches, 0);
  const extras = { chapterTitleMatches, outlineMatches, bibleMatches };

  return {
    query: q,
    replacement: next,
    totalMatches,
    chapterCount: applied.appliedChapters.length,
    wordCountDelta,
    message: buildMessage(
      `共替换 ${totalMatches} 处，涉及 ${applied.appliedChapters.length} 章`,
      extras,
    ),
    chapters: applied.appliedChapters.map((item) => ({
      chapterId: item.chapterId,
      seq: item.seq,
      title: item.title,
      matches: item.matches,
      wordCount: item.newWordCount,
      oldWordCount: item.oldWordCount,
    })),
    ...extras,
    chapterTitles: applied.appliedTitles.map((item) => ({
      chapterId: item.chapterId,
      seq: item.seq,
      title: item.title,
      matches: item.matches,
    })),
    outlines: applied.appliedOutlines.map((item) => ({
      outlineId: item.outlineId,
      seq: item.seq,
      title: item.title,
      titleMatches: item.titleMatches,
      summaryMatches: item.summaryMatches,
      matches: item.matches,
    })),
    bible: applied.appliedBible.map((item) => ({
      bibleId: item.bibleId,
      title: item.title,
      titleMatches: item.titleMatches,
      contentMatches: item.contentMatches,
      aliasMatches: item.aliasMatches,
      matches: item.matches,
    })),
  };
}
