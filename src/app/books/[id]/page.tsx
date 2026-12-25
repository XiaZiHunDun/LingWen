'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { filterBibleEntries, collectBibleCategories } from '../../../lib/bible-filter.js';
import { formatVolumeStat, groupChaptersByVolume } from '../../../lib/volume-stats.js';
import { DIFF_LINE_LIMIT, diffLines } from '../../../lib/chapter-revision-diff.js';
import { filterRevisions } from '../../../lib/revision-filter.js';
import { filterChapters } from '../../../lib/chapter-filter.js';
import { filterOutlineEntries } from '../../../lib/outline-filter.js';
import { renderMarkdownPreview } from '../../../lib/markdown-preview.js';
import {
  CHARACTER_STATUSES,
  characterFormValues,
  characterStatusLabel,
  diffCharacterInput,
  normalizeCharacterInput,
} from '../../../lib/character-form.js';
import {
  characterNameIndex,
  diffRelationInput,
  filterRelationsByCharacters,
  normalizeRelationInput,
  relationEndpointName,
  relationFormValues,
  relationSummary,
} from '../../../lib/character-relation.js';
import { evaluateRollupCacheStatus } from '../../../lib/book-rollup.js';
import { buildCharacterAppearanceMap } from '../../../lib/character-appearance.js';
import {
  isBibleForeshadowResolved,
  isForeshadowBibleCategory,
} from '../../../lib/chapter-context-memory.js';

interface Book {
  id: number;
  title: string;
  genre: string | null;
  summary: string | null;
  style: string | null;
  updatedAt: string | null;
  rollupSummary?: string | null;
  rollupMeta?: string | null;
}

interface Outline {
  id: number;
  seq: number | null;
  title: string;
  summary: string | null;
}

/** 大纲区渲染用的行：id 为 null 表示本地新增、尚未落库的空白草稿。 */
interface OutlineRow {
  key: string;
  id: number | null;
  seq: number | null;
  title: string;
  summary: string;
}

interface Chapter {
  id: number;
  seq: number | null;
  title: string;
  content: string | null;
  /** 所属卷：自由文本，null 表示未分卷。 */
  volume?: string | null;
  wordCount: number | null;
  /** 章节摘要：接口返回，未生成时为 null。 */
  summary: string | null;
  /** 章节状态：'final' 定稿 / 'draft' 草稿（后端缺省按草稿展示）。 */
  status?: string | null;
  /** 乐观锁版本号：每次写入 +1，保存时随请求回传后端做并发校验。 */
  version?: number | null;
}

interface BibleItem {
  id: number;
  category: string | null;
  title: string | null;
  content: string | null;
  /** 别名：GET 返回数组（string[]），字段缺省时按 [] 处理（旧数据 / 未设置别名）。 */
  aliases?: string[];
  /** 伏笔类条目：true 表示已回收，不再进入结构化记忆的「未回收伏笔」。 */
  foreshadowResolved?: boolean;
}

/** 人物卡（GET /api/books/[id]/characters 的 characters 元素）。 */
interface Character {
  id: number;
  bookId: number;
  name: string;
  /** 逗号分隔文本，未设置为 null。 */
  aliases: string | null;
  role: string | null;
  description: string | null;
  /** 'active' 在场 / 'archived' 归档。 */
  status: string;
  createdAt: string | null;
  updatedAt: string | null;
}

/** 人物表单草稿（新增与行内编辑共用同一形状；aliases 是逗号分隔原文）。 */
interface CharacterDraft {
  name: string;
  aliases: string;
  role: string;
  description: string;
  status: string;
}

const EMPTY_CHARACTER_DRAFT: CharacterDraft = {
  name: '',
  aliases: '',
  role: '',
  description: '',
  status: 'active',
};

/**
 * 人物关系（GET /api/books/[id]/character-relations 的 relations 元素）。
 * 两端人物不可改写，PATCH 只支持 relationType / description。
 */
interface CharacterRelation {
  id: number;
  bookId: number;
  fromCharacterId: number;
  toCharacterId: number;
  relationType: string;
  description: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

/** 新增关系表单草稿：两端用下拉框，value 是字符串（提交前由 normalizeRelationInput 转数字）。 */
interface RelationCreateDraft {
  fromCharacterId: string;
  toCharacterId: string;
  relationType: string;
  description: string;
}

/** 关系行内编辑草稿：只有 PATCH 允许的两个字段。 */
interface RelationDraft {
  relationType: string;
  description: string;
}

const EMPTY_RELATION_CREATE_DRAFT: RelationCreateDraft = {
  fromCharacterId: '',
  toCharacterId: '',
  relationType: '',
  description: '',
};

interface CheckStats {
  chapterCount: number;
  totalWords: number;
  outlineCoverage: number;
  /** 至少在正文或大纲里出现过一次的设定条数（后端计算，前端不重算）。 */
  bibleUsed: number;
  /** 从未在正文和大纲里出现过的设定条数（后端计算）。 */
  bibleUnused: number;
  llmCalls: number;
}

/** 单条设定覆盖明细（GET /api/books/[id]/check 的 bibleCoverage 元素）。 */
interface BibleCoverageItem {
  id: number | string | null;
  title: string;
  category: string;
  occurrences: number;
  chapterCount: number;
  outlineCount: number;
}

/** 体检响应里设定覆盖明细最多回传多少条；超出说明后端截断过。 */
const MAX_BIBLE_COVERAGE = 100;

interface CheckIssue {
  level: string;
  message: string;
}

/** 单章 AI 检查的严重级别。 */
type ReviewLevel = 'error' | 'warn';

/** 单章 AI 检查返回的一条问题（与 /api/books/[id]/check 的 CheckIssue 无关）。 */
interface ReviewIssue {
  level: ReviewLevel;
  quote: string;
  suggestion: string;
}

/** 单章 AI 检查结果。 */
interface ReviewResult {
  issues: ReviewIssue[];
  summary: string;
}

type GenerateMode = 'append' | 'replace';

const DEFAULT_TARGET_WORDS = 1200;
const UNTITLED = '未命名';

/** 读取后端返回的 error 字段；响应体不是 JSON 时回退到状态码文案。 */
async function readErrorMessage(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: unknown };
    if (typeof data.error === 'string' && data.error.trim() !== '') return data.error;
  } catch {
    // 响应体不是 JSON，忽略
  }
  return `请求失败（HTTP ${res.status}）`;
}

/** GET 一个 JSON 接口：非 2xx 一律抛错，错误文本取后端 error 字段。 */
async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(await readErrorMessage(res));
  return (await res.json()) as T;
}

function toMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** 判断错误是否来自 AbortController.abort()（fetch / 流读取均可能抛）。 */
function isAbortError(err: unknown): boolean {
  if (err instanceof Error) return err.name === 'AbortError';
  if (typeof err === 'object' && err !== null && 'name' in err) {
    const name = (err as { name?: unknown }).name;
    return name === 'AbortError';
  }
  return false;
}

function seqLabel(seq: number | null): string {
  return seq === null ? '-' : String(seq);
}

/** 标题为空时统一落成「未命名」。 */
function normalizeTitle(value: string): string {
  const trimmed = value.trim();
  return trimmed === '' ? UNTITLED : trimmed;
}

/** 服务端大纲列表 → 可编辑行列表。 */
function outlineRowsFromItems(items: Outline[]): OutlineRow[] {
  return items.map((item) => ({
    key: `outline-${item.id}`,
    id: item.id,
    seq: item.seq,
    title: item.title,
    summary: item.summary ?? '',
  }));
}

/** 设定集条目正文截断到 80 字，列表里只做预览。 */
function bibleSnippet(content: string): string {
  const flat = content.replace(/\s+/g, ' ').trim();
  return flat.length > 80 ? `${flat.slice(0, 80)}…` : flat;
}

/** 设定集条目的「分类 · 标题」标题行。 */
function bibleHead(item: BibleItem): string {
  const parts: string[] = [];
  if (item.category !== null && item.category.trim() !== '') parts.push(item.category.trim());
  if (item.title !== null && item.title.trim() !== '') parts.push(item.title.trim());
  const head = parts.length === 0 ? '未命名设定' : parts.join(' · ');
  // aliases 后端保证是 string[]，但旧数据 / 异常数据里可能混入非字符串，先过滤再拼接。
  const aliases = (item.aliases ?? [])
    .filter((alias) => typeof alias === 'string' && alias.trim() !== '')
    .map((alias) => alias.trim());
  return aliases.length > 0 ? `${head}（别名：${aliases.join('、')}）` : head;
}

/** 覆盖率是 0~1 的小数，展示成百分比。 */
function formatCoverage(value: number): string {
  return `${Math.round(value * 100)}%`;
}

/** 自动保存状态：idle 空闲 / saving 保存中 / saved 已保存 / error 失败。 */
type AutoSaveState =
  | { status: 'idle' }
  | { status: 'saving' }
  | { status: 'saved'; at: string }
  | { status: 'error'; message: string };

/** 本地时间 HH:mm:ss（补零），用于自动保存提示。 */
function formatClockTime(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** 章节历史版本列表项：后端只回元信息 + 80 字预览，不含全文。 */
interface ChapterRevisionSummary {
  id: string;
  source: string;
  wordCount: number;
  createdAt: string;
  preview: string;
  note: string | null;
}

/** 章节历史版本详情：含全文，用于只读预览与恢复。 */
interface ChapterRevisionDetail {
  id: string;
  chapterId: number | string;
  content: string | null;
  wordCount: number | null;
  source: string;
  createdAt: string;
  note: string | null;
}

/** 版本来源 → 中文标签（manual / generate / restore / pre-restore）。 */
const REVISION_SOURCE_LABELS: Record<string, string> = {
  manual: '手动保存',
  generate: 'AI 生成',
  restore: '版本恢复',
  'pre-restore': '恢复前备份',
};

/** 版本历史来源筛选项（顺序固定；空串表示「全部来源」，不传 'all' 以免与来源白名单混淆）。 */
const REVISION_SOURCE_FILTER_OPTIONS = ['manual', 'generate', 'restore', 'pre-restore'] as const;

/** 来源不在白名单内时原样回显，避免静默丢信息。 */
function revisionSourceLabel(source: string): string {
  return REVISION_SOURCE_LABELS[source] ?? source;
}

/** 版本时间：库里存 UTC 'YYYY-MM-DD HH:MM:SS'，展示成本地 MM-DD HH:mm。 */
function formatRevisionTime(value: string): string {
  const matched = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(value.trim());
  if (matched === null) return value;
  const date = new Date(
    Date.UTC(
      Number(matched[1]),
      Number(matched[2]) - 1,
      Number(matched[3]),
      Number(matched[4]),
      Number(matched[5]),
      Number(matched[6]),
    ),
  );
  if (Number.isNaN(date.getTime())) return value;
  const pad = (value2: number): string => String(value2).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export default function BookDetailPage() {
  const params = useParams<{ id: string }>();
  const bookId = Number(params.id);

  const [book, setBook] = useState<Book | null>(null);
  const [outlines, setOutlines] = useState<Outline[]>([]);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [bible, setBible] = useState<BibleItem[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editContent, setEditContent] = useState('');
  /** 章节正文编辑器：编辑 / 仅预览 / 左右分栏。 */
  const [editorViewMode, setEditorViewMode] = useState<'edit' | 'preview' | 'split'>('edit');
  const [editVolume, setEditVolume] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const noticeTimer = useRef<number | null>(null);
  // 章节保存：已保存基线、已同步章节 id、自动保存计时器、串行保存队列、自动保存文案。
  const savedChapterRef = useRef<{ title: string; content: string; volume: string }>({
    title: '',
    content: '',
    volume: '',
  });
  const syncedChapterIdRef = useRef<number | null>(null);
  const autoSaveTimer = useRef<number | null>(null);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const selectedIdRef = useRef<number | null>(null);
  /** 当前章节的乐观锁版本号：来自接口返回值，保存时回传，保存成功后写回最新值。 */
  const chapterVersionRef = useRef<number | null>(null);
  const [autoSave, setAutoSave] = useState<AutoSaveState>({ status: 'idle' });
  // 底部状态栏：保存状态埋点（与现有自动保存 / 手动保存共用同一入口）+ 选区字数。
  const [saveState, setSaveState] = useState<'saved' | 'unsaved' | 'saving' | 'error'>('saved');
  /** 最近一次章节保存成功的时间（HH:MM:SS），null 表示本次会话尚未保存过。独立于 autoSave，仅用于编辑器顶部只读小字。 */
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [selectionCount, setSelectionCount] = useState(0);
  const editorTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const saveStateLabel =
    saveState === 'saved'
      ? '已保存'
      : saveState === 'unsaved'
        ? '未保存'
        : saveState === 'saving'
          ? '保存中'
          : '保存失败';
  // 选区字数与 charCount 同一口径：去掉空白后按字符计数。
  const syncSelectionCount = (textarea: HTMLTextAreaElement): void => {
    const start = textarea.selectionStart ?? 0;
    const end = textarea.selectionEnd ?? 0;
    if (end <= start) {
      setSelectionCount(0);
      return;
    }
    setSelectionCount(textarea.value.slice(start, end).replace(/\s/g, '').length);
  };

  // 章节历史版本：面板展开状态、版本列表、当前预览详情、加载/恢复进行中。
  const [showRevisions, setShowRevisions] = useState(false);
  const [revisions, setRevisions] = useState<ChapterRevisionSummary[]>([]);
  const [revisionPreview, setRevisionPreview] = useState<ChapterRevisionDetail | null>(null);
  const [revisionsLoading, setRevisionsLoading] = useState(false);
  const [restoringRevisionId, setRestoringRevisionId] = useState<string | null>(null);
  const [deletingRevisionId, setDeletingRevisionId] = useState<string | null>(null);
  // 是否处于「与当前正文对比」并排视图（仅前端口径，不落库）。
  const [revisionCompare, setRevisionCompare] = useState(false);
  // 版本备注编辑：输入草稿 + 保存中标记（只针对当前预览的那条版本）。
  const [revisionNoteDraft, setRevisionNoteDraft] = useState('');
  const [savingRevisionNote, setSavingRevisionNote] = useState(false);
  // 对比右栏目标：null = 编辑器当前正文；否则为另一条历史版本详情（A/B 对比）。
  const [compareTargetId, setCompareTargetId] = useState<string | null>(null);
  const [compareTarget, setCompareTarget] = useState<ChapterRevisionDetail | null>(null);
  const [compareTargetLoading, setCompareTargetLoading] = useState(false);
  // 版本历史筛选：备注关键词 + 来源（'' / 'all' 表示不过滤），纯展示层过滤，不改数据、不落库。
  const [revisionQuery, setRevisionQuery] = useState('');
  const [revisionSourceFilter, setRevisionSourceFilter] = useState('');
  const filteredRevisions = useMemo(
    () => filterRevisions(revisions, { query: revisionQuery, source: revisionSourceFilter }),
    [revisions, revisionQuery, revisionSourceFilter],
  );
  // 是否处于筛选态：用于区分「暂无快照」与「无匹配快照」并显示「清除筛选」。
  const revisionFilterActive =
    revisionQuery.trim() !== '' || revisionSourceFilter.trim() !== '';

  // 大纲：可编辑行 + 当前展开编辑的行 key 与草稿
  const [outlineRows, setOutlineRows] = useState<OutlineRow[]>([]);
  const [editingOutlineKey, setEditingOutlineKey] = useState<string | null>(null);
  const [draftOutlineTitle, setDraftOutlineTitle] = useState('');
  const [draftOutlineSummary, setDraftOutlineSummary] = useState('');
  const [savingOutlines, setSavingOutlines] = useState(false);
  const [outlineBusyKey, setOutlineBusyKey] = useState<string | null>(null);
  // 保存大纲时是否同步更新已建章节的标题（默认不勾；仅编辑已有大纲时可用）。
  const [syncChapterTitles, setSyncChapterTitles] = useState(false);
  // 大纲筛选：关键词 + 层级（大纲扁平列表，层级即条目序号 seq）
  const [outlineQuery, setOutlineQuery] = useState('');
  const [outlineFilterLevel, setOutlineFilterLevel] = useState('');
  const outlineDraftSeq = useRef(0);

  // 设定集：列表 + 新增表单
  const [bibleCategory, setBibleCategory] = useState('');
  const [bibleTitle, setBibleTitle] = useState('');
  const [bibleContent, setBibleContent] = useState('');
  // 新增表单的别名输入：逗号 / 中文逗号分隔的原始串，提交时原样交给后端解析。
  const [bibleAliases, setBibleAliases] = useState('');

  // 设定集：列表上方的搜索关键词与分类筛选（纯展示层过滤，不改数据）
  const [bibleQuery, setBibleQuery] = useState('');
  const [bibleFilterCategory, setBibleFilterCategory] = useState('');
  const [addingBible, setAddingBible] = useState(false);

  // 设定集：从本章提取的候选（默认全选，逐条确认后写入）
  type BibleCandidate = { category: string; title: string; content: string };
  const [bibleCandidates, setBibleCandidates] = useState<BibleCandidate[]>([]);
  const [candidatePicked, setCandidatePicked] = useState<boolean[]>([]);
  const [extractingBible, setExtractingBible] = useState(false);
  const [addingCandidates, setAddingCandidates] = useState(false);

  // 从本章提取设定候选：POST /api/chapters/[id]/extract-bible（只返回候选，不落库）
  const handleExtractBible = async () => {
    if (selectedId === null) {
      setActionError('请先选择章节');
      return;
    }
    setActionError(null);
    setExtractingBible(true);
    try {
      const res = await fetch(`/api/chapters/${selectedId}/extract-bible`, { method: 'POST' });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const data = (await res.json()) as { candidates?: BibleCandidate[] };
      const list = Array.isArray(data.candidates) ? data.candidates : [];
      setBibleCandidates(list);
      setCandidatePicked(list.map(() => true));
      if (list.length === 0) showNotice('本章没有新的设定');
    } catch (err) {
      setBibleCandidates([]);
      setCandidatePicked([]);
      setActionError(toMessage(err));
    } finally {
      setExtractingBible(false);
    }
  };

  const toggleCandidate = (index: number) => {
    setCandidatePicked((prev) => prev.map((picked, i) => (i === index ? !picked : picked)));
  };

  // 逐条写入设定集：POST /api/books/[id]/bible，全部成功后刷新列表并清空候选
  const handleAddCandidates = async () => {
    const picked = bibleCandidates.filter((_, index) => candidatePicked[index] === true);
    if (picked.length === 0) return;
    setActionError(null);
    setAddingCandidates(true);
    let added = 0;
    try {
      for (const candidate of picked) {
        const res = await fetch(`/api/books/${bookId}/bible`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            category: candidate.category,
            title: candidate.title,
            content: candidate.content,
          }),
        });
        if (!res.ok) throw new Error(await readErrorMessage(res));
        added += 1;
      }
      await refreshBible();
      setBibleCandidates([]);
      setCandidatePicked([]);
      showNotice(`已加入 ${added} 条`);
    } catch (err) {
      setActionError(toMessage(err));
      if (added > 0) {
        await refreshBible().catch(() => {});
      }
    } finally {
      setAddingCandidates(false);
    }
  };

  // 体检
  const [checkStats, setCheckStats] = useState<CheckStats | null>(null);
  const [checkIssues, setCheckIssues] = useState<CheckIssue[]>([]);
  /** 体检返回的设定覆盖明细（已按未使用优先排序）；null 表示还没体检过。 */
  const [bibleCoverage, setBibleCoverage] = useState<BibleCoverageItem[] | null>(null);
  const [checking, setChecking] = useState(false);

  // AI 生成
  const [instruction, setInstruction] = useState('');
  const [targetWords, setTargetWords] = useState(String(DEFAULT_TARGET_WORDS));
  // 整书导出的可选附录：默认都不勾选；勾选状态会拼进导出链接的 include 参数。
  const [includeOutline, setIncludeOutline] = useState(false);
  const [includeBible, setIncludeBible] = useState(false);
  const exportInclude = [includeOutline ? 'outline' : '', includeBible ? 'bible' : '']
    .filter((item) => item !== '')
    .join(',');
  const exportAppendixQuery = exportInclude === '' ? '' : `&include=${exportInclude}`;
  const [mode, setMode] = useState<GenerateMode>('append');
  const [genRunning, setGenRunning] = useState(false);
  // 章节摘要（手动生成 / 生成后自动补）与「本次上下文」预览
  const [summaryRunning, setSummaryRunning] = useState(false);
  const [rollupRunning, setRollupRunning] = useState(false);
  const [volumeRollupRunning, setVolumeRollupRunning] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [contextLoading, setContextLoading] = useState(false);
  const [contextError, setContextError] = useState<string | null>(null);
  const [contextPreview, setContextPreview] = useState<{
    totalChars: number;
    blocks: Array<{ key: string; label: string; chars: number }>;
    promptText: string;
    bibleStats: { bibleTotal: number; bibleIncluded: number; bibleMentioned: number };
    ftsStats: { hitCount: number; blockLines: number; query: string | null };
    rollupStats: {
      chapterCount: number;
      volumeChapterCount: number;
      usedCache: boolean;
      usedVolumeCache: boolean;
      bookCacheStale: boolean;
      volumeCacheStale: boolean;
      chars: number;
      omitted: boolean;
    };
    bibleItems: Array<{
      id: number;
      title: string;
      excluded: boolean;
      pinned: boolean;
      included: boolean;
      mentioned: boolean;
      ftsRecall: boolean;
      chars: number;
    }>;
    chapterItems: Array<{
      id: number;
      title: string;
      role: string;
      excluded: boolean;
      pinned: boolean;
      ftsRecall: boolean;
      included: boolean;
      chars: number;
    }>;
    budget: {
      limitChars: number;
      totalChars: number;
      remainingChars: number;
      overLimit: boolean;
      usedPercent: number;
      estimatedTokens: number;
      breakdown: Array<{ key: string; label: string; chars: number }>;
      trimmed: boolean;
      trimStepLabels: string[];
      exhausted: boolean;
    };
  } | null>(null);
  // 可排除块固定选项（key 与 chapter-context 的 EXCLUDABLE_BLOCK_KEYS 一致）。
  // 勾选框语义是「包含」：未勾选的 key 进 contextExclude，随预览 / 生成一起提交。
  const contextExcludeOptions: Array<{ key: string; label: string }> = [
    { key: 'book', label: '书籍信息' },
    { key: 'rollup', label: '滚动摘要' },
    { key: 'memory', label: '结构化记忆' },
    { key: 'bible', label: '设定集' },
    { key: 'previous', label: '前情提要' },
    { key: 'outline', label: '本章大纲' },
    { key: 'fts', label: '检索召回' },
    { key: 'existing', label: '衔接正文' },
  ];
  const [contextExclude, setContextExclude] = useState<string[]>([]);
  const [contextPinBible, setContextPinBible] = useState<number[]>([]);
  const [contextExcludeBible, setContextExcludeBible] = useState<number[]>([]);
  const [contextPinChapter, setContextPinChapter] = useState<number[]>([]);
  const [contextExcludeChapter, setContextExcludeChapter] = useState<number[]>([]);
  const contextAbortRef = useRef<AbortController | null>(null);
  const contextSeqRef = useRef(0);

  type ContextPreviewQuery = {
    exclude: string[];
    pinBible: number[];
    excludeBible: number[];
    pinChapter: number[];
    excludeChapter: number[];
  };

  const currentContextPreviewQuery = (): ContextPreviewQuery => ({
    exclude: contextExclude,
    pinBible: contextPinBible,
    excludeBible: contextExcludeBible,
    pinChapter: contextPinChapter,
    excludeChapter: contextExcludeChapter,
  });

  const joinIdParams = (params: URLSearchParams, key: string, ids: number[]) => {
    if (ids.length > 0) params.set(key, ids.join(','));
  };

  /**
   * 拉一次上下文预览（块级排除 + 设定/章节条目的置顶与排除）。
   * 请求期间再次触发会中止上一次请求并让旧响应失效（seq 校验），避免旧响应覆盖新响应。
   */
  const rollupBusy = rollupRunning || volumeRollupRunning;

  const refreshBookRollup = () => {
    const chapterId = selectedId;
    if (chapterId === null || rollupBusy) return;
    const ordered = chapters
      .slice()
      .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0) || a.id - b.id);
    const index = ordered.findIndex((item) => item.id === chapterId);
    const throughChapterId = index > 0 ? ordered[index - 1].id : null;
    if (throughChapterId === null) {
      showNotice('本书尚无前文章节，无法生成全书浓缩');
      return;
    }
    setRollupRunning(true);
    void fetch(`/api/books/${bookId}/rollup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentChapterId: chapterId, throughChapterId }),
    })
      .then(async (res) => ({
        ok: res.ok,
        data: (await res.json().catch(() => ({}))) as {
          rollupSummary?: string;
          rollupMeta?: string;
          error?: string;
        },
      }))
      .then(({ ok, data }) => {
        if (!ok || typeof data.rollupSummary !== 'string') {
          showNotice(`全书浓缩失败：${data.error ?? '未知错误'}`);
          return;
        }
        setBook((prev) =>
          prev === null
            ? prev
            : {
                ...prev,
                rollupSummary: data.rollupSummary,
                rollupMeta: data.rollupMeta ?? null,
              },
        );
        showNotice(`已更新全书浓缩（${data.rollupSummary.length} 字）`);
        if (contextOpen) loadContextPreview(currentContextPreviewQuery());
      })
      .catch(() => showNotice('全书浓缩失败，请稍后重试'))
      .finally(() => setRollupRunning(false));
  };

  const refreshVolumeRollup = () => {
    const chapterId = selectedId;
    if (chapterId === null || rollupBusy) return;
    const current = chapters.find((item) => item.id === chapterId);
    const volumeName =
      current?.volume !== null && current?.volume !== undefined && current.volume.trim() !== ''
        ? current.volume.trim()
        : '';
    if (volumeName === '') {
      showNotice('当前章节未设置卷名，无法刷新本卷浓缩');
      return;
    }
    setVolumeRollupRunning(true);
    void fetch(`/api/books/${bookId}/rollup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'volume', currentChapterId: chapterId }),
    })
      .then(async (res) => ({
        ok: res.ok,
        data: (await res.json().catch(() => ({}))) as {
          volumeRollupSummary?: string;
          rollupMeta?: string;
          error?: string;
        },
      }))
      .then(({ ok, data }) => {
        if (!ok || typeof data.volumeRollupSummary !== 'string') {
          showNotice(`本卷浓缩失败：${data.error ?? '未知错误'}`);
          return;
        }
        setBook((prev) =>
          prev === null
            ? prev
            : {
                ...prev,
                rollupMeta: data.rollupMeta ?? prev.rollupMeta ?? null,
              },
        );
        showNotice(`已更新「${volumeName}」卷浓缩（${data.volumeRollupSummary.length} 字）`);
        if (contextOpen) loadContextPreview(currentContextPreviewQuery());
      })
      .catch(() => showNotice('本卷浓缩失败，请稍后重试'))
      .finally(() => setVolumeRollupRunning(false));
  };

  const refreshBothRollup = () => {
    const chapterId = selectedId;
    if (chapterId === null || rollupBusy) return;
    if (!selectedChapterHasVolume) {
      showNotice('当前章节未设置卷名，无法同时刷新本卷浓缩');
      return;
    }
    const ordered = chapters
      .slice()
      .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0) || a.id - b.id);
    const index = ordered.findIndex((item) => item.id === chapterId);
    const throughChapterId = index > 0 ? ordered[index - 1].id : null;
    if (throughChapterId === null) {
      showNotice('本书尚无前文章节，无法生成全书浓缩');
      return;
    }
    setRollupRunning(true);
    void fetch(`/api/books/${bookId}/rollup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scope: 'both',
        currentChapterId: chapterId,
        throughChapterId,
      }),
    })
      .then(async (res) => ({
        ok: res.ok,
        data: (await res.json().catch(() => ({}))) as {
          rollupSummary?: string;
          volumeRollupSummary?: string;
          rollupMeta?: string;
          error?: string;
        },
      }))
      .then(({ ok, data }) => {
        if (!ok || typeof data.rollupSummary !== 'string') {
          showNotice(`浓缩失败：${data.error ?? '未知错误'}`);
          return;
        }
        if (typeof data.volumeRollupSummary !== 'string') {
          showNotice(`全书已更新，但本卷浓缩未完成：${data.error ?? '未知错误'}`);
        }
        setBook((prev) =>
          prev === null
            ? prev
            : {
                ...prev,
                rollupSummary: data.rollupSummary,
                rollupMeta: data.rollupMeta ?? prev.rollupMeta ?? null,
              },
        );
        const volumeNote =
          typeof data.volumeRollupSummary === 'string'
            ? `，本卷 ${data.volumeRollupSummary.length} 字`
            : '';
        showNotice(`已更新全书浓缩（${data.rollupSummary.length} 字${volumeNote}）`);
        if (contextOpen) loadContextPreview(currentContextPreviewQuery());
      })
      .catch(() => showNotice('浓缩失败，请稍后重试'))
      .finally(() => setRollupRunning(false));
  };

  const selectedChapterHasVolume =
    selectedId !== null &&
    (() => {
      const current = chapters.find((item) => item.id === selectedId);
      return (
        current?.volume !== null &&
        current?.volume !== undefined &&
        current.volume.trim() !== ''
      );
    })();

  const rollupCacheStatus = useMemo(() => {
    if (selectedId === null || book === null) {
      return {
        bookCacheStale: false,
        volumeCacheStale: false,
        hasBookCache: false,
        hasVolumeCache: false,
      };
    }
    const current = chapters.find((item) => item.id === selectedId) ?? null;
    return evaluateRollupCacheStatus(book, chapters, current);
  }, [book, chapters, selectedId]);

  const loadContextPreview = (query: ContextPreviewQuery) => {
    const chapterId = selectedId;
    if (chapterId === null) return;
    contextAbortRef.current?.abort();
    const controller = new AbortController();
    contextAbortRef.current = controller;
    const seq = contextSeqRef.current + 1;
    contextSeqRef.current = seq;
    setContextLoading(true);
    setContextError(null);
    const params = new URLSearchParams();
    params.set('targetWords', targetWords);
    params.set('mode', mode);
    if (instruction.trim() !== '') params.set('instruction', instruction.trim());
    if (query.exclude.length > 0) params.set('exclude', query.exclude.join(','));
    joinIdParams(params, 'pinBible', query.pinBible);
    joinIdParams(params, 'excludeBible', query.excludeBible);
    joinIdParams(params, 'pinChapter', query.pinChapter);
    joinIdParams(params, 'excludeChapter', query.excludeChapter);
    void fetch(`/api/chapters/${chapterId}/context?${params.toString()}`, {
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error('加载失败');
        return (await res.json()) as {
          blocks?: Array<{ key: string; label: string; chars: number }>;
          totalChars?: number;
          promptText?: string;
          budget?: {
            limitChars?: number;
            totalChars?: number;
            remainingChars?: number;
            overLimit?: boolean;
            usedPercent?: number;
            estimatedTokens?: number;
            breakdown?: Array<{ key?: string; label?: string; chars?: number }>;
            trimmed?: boolean;
            trimStepLabels?: string[];
            exhausted?: boolean;
          };
          stats?: {
            budgetTrim?: {
              trimmed?: boolean;
              stepLabels?: string[];
              exhausted?: boolean;
            };
            bibleTotal?: number;
            bibleIncluded?: number;
            bibleMentioned?: number;
            ftsRecall?: {
              hitCount?: number;
              blockLines?: number;
              query?: string | null;
            };
            rollup?: {
              chapterCount?: number;
              volumeChapterCount?: number;
              usedCache?: boolean;
              usedVolumeCache?: boolean;
              bookCacheStale?: boolean;
              volumeCacheStale?: boolean;
              chars?: number;
              omitted?: boolean;
            };
            bibleItems?: Array<{
              id?: number;
              title?: string;
              excluded?: boolean;
              pinned?: boolean;
              included?: boolean;
              mentioned?: boolean;
              ftsRecall?: boolean;
              chars?: number;
            }>;
            chapterItems?: Array<{
              id?: number;
              title?: string;
              role?: string;
              excluded?: boolean;
              pinned?: boolean;
              ftsRecall?: boolean;
              included?: boolean;
              chars?: number;
            }>;
          };
        };
      })
      .then((data) => {
        if (contextSeqRef.current !== seq) return;
        const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
        const bool = (value: unknown) => value === true;
        const mapBibleItems = () => {
          if (!Array.isArray(data.stats?.bibleItems)) return [];
          const out: Array<{
            id: number;
            title: string;
            excluded: boolean;
            pinned: boolean;
            included: boolean;
            mentioned: boolean;
            ftsRecall: boolean;
            chars: number;
          }> = [];
          for (const row of data.stats.bibleItems) {
            if (row === null || typeof row !== 'object') continue;
            const id = num(row.id);
            if (id <= 0) continue;
            out.push({
              id,
              title: typeof row.title === 'string' ? row.title : `设定 ${id}`,
              excluded: bool(row.excluded),
              pinned: bool(row.pinned),
              included: bool(row.included),
              mentioned: bool(row.mentioned),
              ftsRecall: bool(row.ftsRecall),
              chars: num(row.chars),
            });
          }
          return out;
        };
        const mapChapterItems = () => {
          if (!Array.isArray(data.stats?.chapterItems)) return [];
          const out: Array<{
            id: number;
            title: string;
            role: string;
            excluded: boolean;
            pinned: boolean;
            ftsRecall: boolean;
            included: boolean;
            chars: number;
          }> = [];
          for (const row of data.stats.chapterItems) {
            if (row === null || typeof row !== 'object') continue;
            const id = num(row.id);
            if (id <= 0) continue;
            out.push({
              id,
              title: typeof row.title === 'string' ? row.title : `章节 ${id}`,
              role: typeof row.role === 'string' ? row.role : 'omitted',
              excluded: bool(row.excluded),
              pinned: bool(row.pinned),
              ftsRecall: bool(row.ftsRecall),
              included: bool(row.included),
              chars: num(row.chars),
            });
          }
          return out;
        };
        const mapRollupStats = () => {
          const raw = data.stats?.rollup;
          if (raw === null || typeof raw !== 'object') {
            return {
              chapterCount: 0,
              volumeChapterCount: 0,
              usedCache: false,
              usedVolumeCache: false,
              bookCacheStale: false,
              volumeCacheStale: false,
              chars: 0,
              omitted: false,
            };
          }
          return {
            chapterCount: num(raw.chapterCount),
            volumeChapterCount: num(raw.volumeChapterCount),
            usedCache: raw.usedCache === true,
            usedVolumeCache: raw.usedVolumeCache === true,
            bookCacheStale: raw.bookCacheStale === true,
            volumeCacheStale: raw.volumeCacheStale === true,
            chars: num(raw.chars),
            omitted: raw.omitted === true,
          };
        };
        const mapFtsStats = () => {
          const raw = data.stats?.ftsRecall;
          if (raw === null || typeof raw !== 'object') {
            return { hitCount: 0, blockLines: 0, query: null };
          }
          return {
            hitCount: num(raw.hitCount),
            blockLines: num(raw.blockLines),
            query: typeof raw.query === 'string' ? raw.query : null,
          };
        };
        const mapBudget = () => {
          const raw = data.budget;
          if (raw === null || typeof raw !== 'object') {
            return {
              limitChars: 0,
              totalChars: 0,
              remainingChars: 0,
              overLimit: false,
              usedPercent: 0,
              estimatedTokens: 0,
              breakdown: [],
              trimmed: false,
              trimStepLabels: [],
              exhausted: false,
            };
          }
          const trimLabels = Array.isArray(raw.trimStepLabels)
            ? raw.trimStepLabels.filter((item): item is string => typeof item === 'string')
            : [];
          const statsLabels = Array.isArray(data.stats?.budgetTrim?.stepLabels)
            ? data.stats.budgetTrim.stepLabels.filter((item): item is string => typeof item === 'string')
            : [];
          const breakdown: Array<{ key: string; label: string; chars: number }> = [];
          if (Array.isArray(raw.breakdown)) {
            for (const row of raw.breakdown) {
              if (row === null || typeof row !== 'object') continue;
              breakdown.push({
                key: typeof row.key === 'string' ? row.key : '',
                label: typeof row.label === 'string' ? row.label : '',
                chars: num(row.chars),
              });
            }
          }
          return {
            limitChars: num(raw.limitChars),
            totalChars: num(raw.totalChars),
            remainingChars: num(raw.remainingChars),
            overLimit: raw.overLimit === true,
            usedPercent: num(raw.usedPercent),
            estimatedTokens: num(raw.estimatedTokens),
            breakdown,
            trimmed: raw.trimmed === true || data.stats?.budgetTrim?.trimmed === true,
            trimStepLabels: trimLabels.length > 0 ? trimLabels : statsLabels,
            exhausted: raw.exhausted === true || data.stats?.budgetTrim?.exhausted === true,
          };
        };
        setContextPreview({
          totalChars: typeof data.totalChars === 'number' ? data.totalChars : 0,
          blocks: Array.isArray(data.blocks) ? data.blocks : [],
          promptText: typeof data.promptText === 'string' ? data.promptText : '',
          bibleStats: {
            bibleTotal: num(data.stats?.bibleTotal),
            bibleIncluded: num(data.stats?.bibleIncluded),
            bibleMentioned: num(data.stats?.bibleMentioned),
          },
          ftsStats: mapFtsStats(),
          rollupStats: mapRollupStats(),
          bibleItems: mapBibleItems(),
          chapterItems: mapChapterItems(),
          budget: mapBudget(),
        });
      })
      .catch(() => {
        if (contextSeqRef.current !== seq || controller.signal.aborted) return;
        setContextError('上下文加载失败，请稍后重试');
      })
      .finally(() => {
        if (contextSeqRef.current === seq) setContextLoading(false);
      });
  };

  useEffect(() => {
    setContextPinBible([]);
    setContextExcludeBible([]);
    setContextPinChapter([]);
    setContextExcludeChapter([]);
    setContextPreview(null);
  }, [selectedId]);

  const applyContextBiblePin = (id: number, nextPinned: boolean) => {
    const query = currentContextPreviewQuery();
    const pinBible = nextPinned
      ? [...query.pinBible.filter((item) => item !== id), id]
      : query.pinBible.filter((item) => item !== id);
    const excludeBible = query.excludeBible.filter((item) => item !== id);
    setContextPinBible(pinBible);
    setContextExcludeBible(excludeBible);
    loadContextPreview({ ...query, pinBible, excludeBible });
  };

  const applyContextBibleExclude = (id: number, nextExcluded: boolean) => {
    const query = currentContextPreviewQuery();
    const excludeBible = nextExcluded
      ? [...query.excludeBible.filter((item) => item !== id), id]
      : query.excludeBible.filter((item) => item !== id);
    const pinBible = query.pinBible.filter((item) => item !== id);
    setContextExcludeBible(excludeBible);
    setContextPinBible(pinBible);
    loadContextPreview({ ...query, pinBible, excludeBible });
  };

  const applyContextChapterPin = (id: number, nextPinned: boolean) => {
    const query = currentContextPreviewQuery();
    const pinChapter = nextPinned
      ? [...query.pinChapter.filter((item) => item !== id), id]
      : query.pinChapter.filter((item) => item !== id);
    const excludeChapter = query.excludeChapter.filter((item) => item !== id);
    setContextPinChapter(pinChapter);
    setContextExcludeChapter(excludeChapter);
    loadContextPreview({ ...query, pinChapter, excludeChapter });
  };

  const applyContextChapterExclude = (id: number, nextExcluded: boolean) => {
    const query = currentContextPreviewQuery();
    const excludeChapter = nextExcluded
      ? [...query.excludeChapter.filter((item) => item !== id), id]
      : query.excludeChapter.filter((item) => item !== id);
    const pinChapter = query.pinChapter.filter((item) => item !== id);
    setContextExcludeChapter(excludeChapter);
    setContextPinChapter(pinChapter);
    loadContextPreview({ ...query, pinChapter, excludeChapter });
  };

  const genRunningRef = useRef(false);
  const lastAutoSummaryRef = useRef<number | null>(null);

  // 生成结束（流结束、正文落库后）自动补一次摘要：fire-and-forget，失败静默，不阻塞正文与保存。
  useEffect(() => {
    const wasRunning = genRunningRef.current;
    genRunningRef.current = genRunning;
    if (!wasRunning || genRunning) return;
    const chapterId = selectedId;
    if (chapterId === null || lastAutoSummaryRef.current === chapterId) return;
    lastAutoSummaryRef.current = chapterId;
    void fetch(`/api/chapters/${chapterId}/summary`, { method: 'POST' })
      .then(async (res) => (res.ok ? ((await res.json()) as { summary?: string }) : null))
      .then((data) => {
        const summary = typeof data?.summary === 'string' ? data.summary : '';
        if (summary === '') return;
        // 成功后把本地章节列表里的 summary 刷新掉。
        setChapters((prev) =>
          prev.map((item) => (item.id === chapterId ? { ...item, summary } : item)),
        );
      })
      .catch(() => undefined);
  }, [genRunning, selectedId]);

  // 一键续写接下来 N 章：章节数输入、运行中标记、当前章节进度、错误、中止句柄。
  const [batchCount, setBatchCount] = useState('1');
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ title: string; chars: number } | null>(null);
  const [batchError, setBatchError] = useState<string | null>(null);
  const batchAbort = useRef<AbortController | null>(null);

  // 章节润色（流式预览 → 应用 → 撤销）
  const [polishMode, setPolishMode] = useState<'polish' | 'condense' | 'expand'>('polish');
  const [polishInstruction, setPolishInstruction] = useState('');
  const [polishRunning, setPolishRunning] = useState(false);
  const [polishOutput, setPolishOutput] = useState('');
  const [polishError, setPolishError] = useState<string | null>(null);
  const [polishApplying, setPolishApplying] = useState(false);
  const [polishApplied, setPolishApplied] = useState(false);
  const polishAbort = useRef<AbortController | null>(null);

  // 单章 AI 检查
  const [reviewing, setReviewing] = useState(false);
  const [reviewIssues, setReviewIssues] = useState<ReviewIssue[]>([]);
  const [reviewSummary, setReviewSummary] = useState<string | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const generateAbort = useRef<AbortController | null>(null);
  // 创作助手：消息列表 + 输入 + 运行状态
  type AssistMessage = { role: 'user' | 'assistant'; content: string };
  const [assistMessages, setAssistMessages] = useState<AssistMessage[]>([]);
  const [assistInput, setAssistInput] = useState('');
  const [assistRunning, setAssistRunning] = useState(false);
  const [assistError, setAssistError] = useState<string | null>(null);

  // 书籍设置（内联面板）：展开状态、编辑态、保存中。
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [bookTitle, setBookTitle] = useState('');
  const [bookGenre, setBookGenre] = useState('');
  const [bookSummary, setBookSummary] = useState('');
  const [bookStyle, setBookStyle] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);
  // 章节排序 / 删除进行中：避免重复点击。
  const [orderBusy, setOrderBusy] = useState(false);

  // 批量操作：勾选的章节 id / 用于建章的大纲 id / 批量请求进行中标记。
  const [selectedChapterIds, setSelectedChapterIds] = useState<Set<number>>(new Set());
  const [selectedOutlineIds, setSelectedOutlineIds] = useState<Set<number>>(new Set());
  const [batchBusy, setBatchBusy] = useState(false);

  // 阅读模式：全屏只读覆盖层开关（纯前端状态，不写库、不改动编辑态）。
  const [readerOpen, setReaderOpen] = useState(false);

  // 章节目录筛选：只看未定稿（status !== 'final'）+ 按标题 / 卷名关键词，两者同时生效。
  const [onlyUnfinished, setOnlyUnfinished] = useState(false);
  const [chapterQuery, setChapterQuery] = useState('');
  const visibleChapters = useMemo(
    () => filterChapters(chapters, { query: chapterQuery, onlyDraft: onlyUnfinished }),
    [chapters, chapterQuery, onlyUnfinished],
  );
  // 是否有生效中的目录筛选：决定空结果时提示「无匹配章节」还是回退兜底。
  const chapterFilterActive = onlyUnfinished || chapterQuery.trim() !== '';
  // 章节目录的卷分组：有卷按「卷名首次出现」顺序，未分卷（空串 / 纯空白 / null）恒排最后。
  // 纯展示层排序，不写库、不改 chapters 本身顺序（上移/下移仍按 visibleChapters 的全局下标）。
  const visibleVolumeGroups = useMemo(
    () => groupChaptersByVolume(visibleChapters),
    [visibleChapters],
  );
  // 章节 id → 在 visibleChapters 里的下标：分组渲染后仍用它判断上移/下移是否可点。
  const visibleChapterIndex = useMemo(() => {
    const map = new Map<number, number>();
    visibleChapters.forEach((item, index) => map.set(item.id, index));
    return map;
  }, [visibleChapters]);

  // 当前章节始终从完整 chapters 里取：被筛掉时也保留选中态与编辑器内容。
  const selectedChapter = chapters.find((item) => item.id === selectedId) ?? null;

  // 人物列表状态在此声明（早于下方 characterAppearanceMap）：避免「先用后声明」的 TDZ。
  // 其余人物相关状态（加载态 / 错误 / 表单草稿）仍留在人物卡区块内。
  const [characters, setCharacters] = useState<Character[]>([]);

  const characterAppearanceMap = useMemo(
    () => buildCharacterAppearanceMap(characters, chapters, selectedChapter),
    [characters, chapters, selectedChapter],
  );
  const charCount = editContent.replace(/\s/g, '').length;
  const markdownPreviewHtml = useMemo(
    () => renderMarkdownPreview(editContent),
    [editContent],
  );
  const canReview = selectedChapter !== null && editContent.trim() !== '';
  const hasReviewResult = reviewSummary !== null && reviewError === null;
  // 未保存修改：标题或正文与「已保存基线」不一致。
  const isDirty =
    selectedId !== null &&
    (editTitle !== savedChapterRef.current.title ||
      editContent !== savedChapterRef.current.content ||
      editVolume !== savedChapterRef.current.volume);
  const autoSaveText =
    autoSave.status === 'saving'
      ? '自动保存中…'
      : autoSave.status === 'saved'
        ? `已自动保存 ${autoSave.at}`
        : null;

  const showNotice = useCallback((text: string) => {
    setNotice(text);
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 3000);
  }, []);

  useEffect(
    () => () => {
      if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
      generateAbort.current?.abort();
      batchAbort.current?.abort();
    },
    [],
  );

  // 首屏：并行拉书籍 / 大纲 / 章节 / 设定集。
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setLoadError(null);
      try {
        const [bookData, outlineData, chapterData, bibleData] = await Promise.all([
          getJson<{ book: Book }>(`/api/books/${bookId}`),
          getJson<{ outlines: Outline[] }>(`/api/books/${bookId}/outline`),
          getJson<{ chapters: Chapter[] }>(`/api/books/${bookId}/chapters`),
          getJson<{ items: BibleItem[] }>(`/api/books/${bookId}/bible`),
        ]);
        if (cancelled) return;
        setBook(bookData.book);
        setOutlines(outlineData.outlines);
        setChapters(chapterData.chapters);
        setBible(bibleData.items);
      } catch (err) {
        if (!cancelled) setLoadError(toMessage(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [bookId, reloadKey]);

  // 从全局搜索跳转过来时（?chapter=<id>）：首屏数据就绪后一次性选中目标章节。
  // 用 ref 标记「已处理」，之后章节数据刷新不会再覆盖用户的手动选择。
  const chapterDeepLinkDone = useRef(false);
  useEffect(() => {
    if (chapterDeepLinkDone.current) return;
    if (loading || chapters.length === 0) return;
    chapterDeepLinkDone.current = true;
    const matched = /[?&]chapter=(\d+)/.exec(window.location.search);
    if (matched === null) return;
    const targetId = Number(matched[1]);
    if (!Number.isFinite(targetId)) return;
    if (chapters.some((item) => item.id === targetId)) setSelectedId(targetId);
  }, [loading, chapters]);

  // 服务端大纲变化时重建可编辑行（本地新增的空白草稿随刷新丢弃）。
  useEffect(() => {
    setOutlineRows(outlineRowsFromItems(outlines));
  }, [outlines]);

  // 切换选中章节时同步编辑态，避免串内容。
  // 同一章节的列表刷新（保存后 refreshChapters）不再覆盖编辑区，避免打断输入/光标跳动。
  useEffect(() => {
    if (selectedChapter === null) {
      syncedChapterIdRef.current = null;
      chapterVersionRef.current = null;
      savedChapterRef.current = { title: '', content: '', volume: '' };
      setEditTitle('');
      setEditContent('');
      setEditVolume('');
      return;
    }
    if (syncedChapterIdRef.current === selectedChapter.id) return;
    syncedChapterIdRef.current = selectedChapter.id;
    // 切换章节时同步乐观锁版本号：保存时回传后端，保存成功后写回最新值。
    chapterVersionRef.current =
      typeof selectedChapter.version === 'number' ? selectedChapter.version : null;
    savedChapterRef.current = {
      title: selectedChapter.title,
      content: selectedChapter.content ?? '',
      volume: selectedChapter.volume ?? '',
    };
    setEditTitle(selectedChapter.title);
    setEditVolume(selectedChapter.volume ?? '');
    setEditContent(selectedChapter.content ?? '');
  }, [selectedChapter]);

  // 切换章节时清空单章 AI 检查结果（其它 setSelectedId 路径也会覆盖到）。
  useEffect(() => {
    setReviewIssues([]);
    setReviewSummary(null);
    setReviewError(null);
  }, [selectedId]);

  // 切换章节时收起历史版本面板并清空旧章节的版本数据，避免串内容。
  useEffect(() => {
    setShowRevisions(false);
    setRevisions([]);
    setRevisionPreview(null);
    setRestoringRevisionId(null);
    setRevisionCompare(false);
    setCompareTargetId(null);
    setCompareTarget(null);
    setCompareTargetLoading(false);
  }, [selectedId]);

  const refreshOutlines = useCallback(async () => {
    const data = await getJson<{ outlines: Outline[] }>(`/api/books/${bookId}/outline`);
    setOutlines(data.outlines);
  }, [bookId]);

  const refreshChapters = useCallback(async () => {
    const data = await getJson<{ chapters: Chapter[] }>(`/api/books/${bookId}/chapters`);
    setChapters(data.chapters);
    return data.chapters;
  }, [bookId]);

  const refreshBible = useCallback(async () => {
    const data = await getJson<{ items: BibleItem[] }>(`/api/books/${bookId}/bible`);
    setBible(data.items);
  }, [bookId]);

  // 供异步保存回写时判断章节是否已被切换。
  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  /**
   * 统一章节保存入口：保存按钮 / 自动保存 / Cmd(Ctrl)+S 共用。
   * silent 模式只刷新章节列表并更新自动保存文案，不切全屏 loading、不弹全局 toast。
   * 成功后不把服务端返回值回写到编辑器，只更新「已保存基线」，避免打断输入与光标跳动。
   */
  const saveChapter = useCallback(
    async (options?: { silent?: boolean }): Promise<void> => {
      const silent = options?.silent === true;
      const chapterId = selectedId;
      if (chapterId === null) return;
      const title = editTitle;
      const content = editContent;
      const volume = editVolume;

      const run = async (): Promise<void> => {
        setSaveState('saving');
        if (silent) {
          setAutoSave({ status: 'saving' });
        } else {
          setSaving(true);
          setActionError(null);
        }
        try {
          const sendSave = (version: number | null): Promise<Response> =>
            fetch(`/api/chapters/${chapterId}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              // 乐观锁：带上本地读到的版本号，服务端版本不一致会返回 409 + 当前章节。
              body: JSON.stringify({ title, content, volume, version }),
            });
          // 版本冲突处理：绝不覆盖服务端内容 —— 用响应里的当前章节刷新本地显示与版本号，
          // 并把冲突提示同时写进全局错误条与自动保存文案。
          const applyConflict = (data: {
            error?: unknown;
            chapter?: Partial<Chapter>;
          }): void => {
            const message =
              typeof data.error === 'string' && data.error.trim() !== ''
                ? data.error
                : '章节已被其他页面更新，请刷新后再保存';
            setSaveState('error');
            setActionError(message);
            if (silent) setAutoSave({ status: 'error', message });
            const current = data.chapter ?? null;
            if (current === null || selectedIdRef.current !== chapterId) return;
            const nextTitle = current.title ?? '';
            const nextContent = current.content ?? '';
            const nextVolume = current.volume ?? '';
            chapterVersionRef.current =
              typeof current.version === 'number' ? current.version : null;
            savedChapterRef.current = {
              title: nextTitle,
              content: nextContent,
              volume: nextVolume,
            };
            setEditTitle(nextTitle);
            setEditContent(nextContent);
            setEditVolume(nextVolume);
            setChapters((prev) =>
              prev.map((item) =>
                item.id === chapterId ? ({ ...item, ...current, id: chapterId } as Chapter) : item,
              ),
            );
          };
          let res = await sendSave(chapterVersionRef.current);
          if (res.status === 409) {
            const conflict = (await res.json().catch(() => ({}))) as {
              error?: unknown;
              chapter?: Partial<Chapter>;
            };
            const current = conflict.chapter ?? null;
            const baseline = savedChapterRef.current;
            // 服务端标题/正文/卷与本页基线完全一致 → 版本号只是被本页的元数据写入
            //（章节上移下移、切状态等）推高：采用新版本静默重试一次，不打扰用户。
            if (
              current !== null &&
              typeof current.version === 'number' &&
              (current.title ?? '') === baseline.title &&
              (current.content ?? '') === baseline.content &&
              (current.volume ?? '') === baseline.volume
            ) {
              chapterVersionRef.current = current.version;
              res = await sendSave(current.version);
            } else {
              applyConflict(conflict);
              return;
            }
          }
          if (res.status === 409) {
            applyConflict(
              (await res.json().catch(() => ({}))) as {
                error?: unknown;
                chapter?: Partial<Chapter>;
              },
            );
            return;
          }
          if (!res.ok) throw new Error(await readErrorMessage(res));
          // 保存成功：把服务端返回的最新版本号写回本地，供下一次保存做乐观锁校验。
          const savedBody = (await res.json().catch(() => ({}))) as {
            chapter?: Partial<Chapter>;
          };
          if (typeof savedBody.chapter?.version === 'number') {
            chapterVersionRef.current = savedBody.chapter.version;
          }
          setSaveState('saved');
          // 手动保存与静默自动保存共用此成功分支，两条路径都要刷新「最后保存」时间。
          setLastSavedAt(formatClockTime(new Date()));
          await refreshChapters();
          if (selectedIdRef.current !== chapterId) return;
          savedChapterRef.current = { title, content, volume };
          if (silent) {
            setAutoSave({ status: 'saved', at: formatClockTime(new Date()) });
          } else {
            showNotice('已保存');
          }
        } catch (err) {
          const message = toMessage(err);
          setSaveState('error');
          if (silent) {
            setAutoSave({ status: 'error', message });
          } else {
            setActionError(message);
          }
        } finally {
          if (!silent) setSaving(false);
        }
      };

      // 串行化保存请求，避免并发 PATCH 乱序覆盖服务端内容。
      saveQueueRef.current = saveQueueRef.current.then(run, run);
      await saveQueueRef.current;
    },
    [editContent, editTitle, editVolume, refreshChapters, selectedId, showNotice],
  );

  /** 自动保存：编辑停顿 1.5s 后静默保存；仅在选中章节且内容与基线不一致时触发。 */
  useEffect(() => {
    if (selectedId === null) return undefined;
    const baseline = savedChapterRef.current;
    if (
      editTitle === baseline.title &&
      editContent === baseline.content &&
      editVolume === baseline.volume
    ) {
      return undefined;
    }
    if (autoSaveTimer.current !== null) window.clearTimeout(autoSaveTimer.current);
    autoSaveTimer.current = window.setTimeout(() => {
      autoSaveTimer.current = null;
      void saveChapter({ silent: true });
    }, 1500);
    return () => {
      if (autoSaveTimer.current !== null) {
        window.clearTimeout(autoSaveTimer.current);
        autoSaveTimer.current = null;
      }
    };
  }, [editContent, editTitle, editVolume, saveChapter, selectedId]);

  /** 切换章节：清掉自动保存 timer 并重置自动保存文案。 */
  useEffect(() => {
    if (autoSaveTimer.current !== null) {
      window.clearTimeout(autoSaveTimer.current);
      autoSaveTimer.current = null;
    }
    setAutoSave({ status: 'idle' });
  }, [selectedId]);

  /** Cmd/Ctrl + S：拦截浏览器保存对话框，改为手动保存。 */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        void saveChapter();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [saveChapter]);

  /** 有未保存修改时拦截页面关闭；保存成功后 isDirty 变 false 自动解除。 */
  useEffect(() => {
    if (!isDirty) return undefined;
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDirty]);

  /**
   * 切换章节：有未保存正文时先确认，避免误丢草稿。
   * 返回是否真的切换了章节（false = 取消 / 同章），供阅读模式等调用方判断。
   * 返回值可忽略，原有调用方（章节列表等）签名保持向后兼容。
   */
  const handleSelectChapter = (chapterId: number): boolean => {
    if (chapterId === selectedId) return false;
    // 与自动保存共用同一份「已保存基线」，避免自动保存成功后仍被误判为未保存。
    if (isDirty && !window.confirm('有未保存修改，切换将丢失，继续？')) return false;
    setSelectedId(chapterId);
    return true;
  };

  /** 阅读模式在「完整 chapters」（原始顺序，不经过 visibleChapters 筛选）里的位置。 */
  const readerIndex =
    selectedId === null ? -1 : chapters.findIndex((item) => item.id === selectedId);
  const readerPrev = readerIndex > 0 ? chapters[readerIndex - 1] : null;
  const readerNext =
    readerIndex >= 0 && readerIndex < chapters.length - 1 ? chapters[readerIndex + 1] : null;

  /** 进入阅读模式（覆盖层只在选中章节时渲染，按钮也只在选中章节时出现）。 */
  const handleOpenReader = () => {
    if (selectedChapter === null) return;
    setReaderOpen(true);
  };

  /** 关闭阅读模式：只关开关，editContent / selectedId 等编辑态原样保留。 */
  const handleCloseReader = () => {
    setReaderOpen(false);
  };

  /**
   * 复制当前编辑中的正文到系统剪贴板（取 editContent，含未保存改动）。
   * 复用 showNotice 提示：成功「已复制正文」，失败（无剪贴板权限 / 非安全上下文等）「复制失败」。
   */
  const handleCopyContent = async () => {
    try {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        throw new Error('clipboard unavailable');
      }
      await navigator.clipboard.writeText(editContent);
      showNotice('已复制正文');
    } catch {
      showNotice('复制失败');
    }
  };

  /**
   * 阅读模式内上一章 / 下一章：复用统一入口 handleSelectChapter，
   * 保留未保存草稿的 window.confirm 保护；用户点「取消」时完全不切换（selectedId 与编辑器内容都不变，阅读模式保持打开）。
   * 切换成功后编辑器状态由「切换选中章节时同步编辑态」的既有 effect 同步为新章节内容，
   * 阅读模式正文取 editContent，因此覆盖层会直接替换为新章正文，不会残留旧章文本。
   */
  const handleReaderGoTo = (chapterId: number) => {
    handleSelectChapter(chapterId);
  };

  /**
   * 阅读模式正文 / 标题：默认取编辑器状态（含未保存改动）。
   * 切章瞬间编辑器态由 effect 在绘制后同步，此时若仍用 editContent 会短暂显示旧章残留文本，
   * 因此在「已同步章节 id」尚未追上选中章节时回退到新章节的服务端内容，保证不串章。
   */
  const readerEditorSynced = selectedChapter !== null && syncedChapterIdRef.current === selectedChapter.id;
  const readerContent = readerEditorSynced ? editContent : (selectedChapter?.content ?? '');
  const readerTitle = readerEditorSynced ? editTitle : (selectedChapter?.title ?? '');

  // 阅读模式：Esc 关闭。
  useEffect(() => {
    if (!readerOpen) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setReaderOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [readerOpen]);

  const handleGenerateOutline = async () => {
    setGenerating(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/books/${bookId}/outline`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ generate: true, chapters: 8 }),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const data = (await res.json().catch(() => ({}))) as { detachedChapters?: number };
      await refreshOutlines();
      const detachedChapters =
        typeof data.detachedChapters === 'number' ? data.detachedChapters : 0;
      // 生成大纲会整体覆盖旧大纲，可能解除了旧条目的章节关联，需要回读章节列表。
      if (detachedChapters > 0) {
        await refreshChapters();
        showNotice(`大纲已生成，已解除 ${detachedChapters} 章的大纲关联`);
      }
    } catch (err) {
      setActionError(toMessage(err));
    } finally {
      setGenerating(false);
    }
  };

  // 大纲筛选：下拉里可选的层级（当前大纲已有条目的 seq，去重升序）。
  const outlineLevelOptions = useMemo(() => {
    const seqs = new Set<number>();
    for (const row of outlineRows) {
      if (typeof row.seq === 'number' && Number.isInteger(row.seq) && row.seq > 0) {
        seqs.add(row.seq);
      }
    }
    return [...seqs].sort((a, b) => a - b);
  }, [outlineRows]);

  // 大纲筛选：搜索 + 层级叠加，正在编辑的那条始终保留（只影响展示，不动保存 / 删除 / 建章）。
  const outlineFilterMatched = useMemo(
    () => filterOutlineEntries(outlineRows, { query: outlineQuery, level: outlineFilterLevel }),
    [outlineRows, outlineQuery, outlineFilterLevel],
  );
  const filteredOutlineRows = useMemo(() => {
    if (editingOutlineKey === null) return outlineFilterMatched;
    if (outlineFilterMatched.some((row) => row.key === editingOutlineKey)) return outlineFilterMatched;
    const editing = outlineRows.find((row) => row.key === editingOutlineKey);
    return editing === undefined ? outlineFilterMatched : [...outlineFilterMatched, editing];
  }, [outlineRows, outlineFilterMatched, editingOutlineKey]);
  // 编辑中的条目是否因不匹配筛选而被「钉住」（用于给一句提示）。
  const outlineEditingPinned =
    editingOutlineKey !== null &&
    !outlineFilterMatched.some((row) => row.key === editingOutlineKey);

  /** 进入某条大纲的编辑态，把当前值拷进草稿。 */
  const handleStartEditOutline = (row: OutlineRow) => {
    setEditingOutlineKey(row.key);
    setDraftOutlineTitle(row.title);
    setDraftOutlineSummary(row.summary);
    // 每次进入编辑态都重置勾选（默认不勾）。
    setSyncChapterTitles(false);
  };

  /** 取消编辑：丢弃草稿；本地新增的空白草稿行一并移除。 */
  const handleCancelEditOutline = () => {
    const key = editingOutlineKey;
    setEditingOutlineKey(null);
    setDraftOutlineTitle('');
    setDraftOutlineSummary('');
    if (key === null) return;
    setOutlineRows((prev) =>
      prev.filter((row) => !(row.id === null && row.key === key)),
    );
  };

  /** 底部「新建大纲条目」：本地追加一条空白草稿并立刻进入编辑态。 */
  const handleAddOutlineDraft = () => {
    outlineDraftSeq.current += 1;
    const key = `outline-draft-${outlineDraftSeq.current}`;
    setOutlineRows((prev) => [
      ...prev,
      { key, id: null, seq: prev.length + 1, title: '', summary: '' },
    ]);
    setEditingOutlineKey(key);
    setDraftOutlineTitle('');
    setDraftOutlineSummary('');
  };

  /**
   * 保存大纲：把当前草稿并回行列表，按顺序 seq = 1..N 一次性整体覆盖后端大纲。
   * 标题为空时写成「未命名」，成功后刷新并退出编辑态。
   */
  const handleSaveOutlines = async () => {
    const key = editingOutlineKey;
    const merged = outlineRows.map((row) => {
      const isEditing = key !== null && row.key === key;
      return {
        // 已有大纲行带上真实 id，让后端原地 UPDATE，保住 chapters.outline_id 关联；
        // 本地新增行 id 为 null，后端按新增处理。
        id: row.id,
        title: normalizeTitle(isEditing ? draftOutlineTitle : row.title),
        summary: (isEditing ? draftOutlineSummary : row.summary).trim(),
      };
    });
    if (merged.length === 0) {
      setEditingOutlineKey(null);
      return;
    }

    setSavingOutlines(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/books/${bookId}/outline`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          outlines: merged.map((row, index) => ({
            id: row.id ?? null,
            seq: index + 1,
            title: row.title,
            summary: row.summary,
          })),
          // 勾选「同时更新已建章节的标题」时才请求后端联动，缺省不发送（等同 false）。
          syncChapterTitles,
        }),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const data = (await res.json().catch(() => ({}))) as {
        syncedChapters?: number;
        detachedChapters?: number;
      };
      await refreshOutlines();
      setEditingOutlineKey(null);
      setDraftOutlineTitle('');
      setDraftOutlineSummary('');
      setSyncChapterTitles(false);
      const syncedChapters = typeof data.syncedChapters === 'number' ? data.syncedChapters : 0;
      const detachedChapters =
        typeof data.detachedChapters === 'number' ? data.detachedChapters : 0;
      // 标题联动或大纲关联解除都会改动章节行，命中任一项就回读章节列表。
      if (syncedChapters > 0 || detachedChapters > 0) {
        await refreshChapters();
      }
      const parts: string[] = [];
      if (syncedChapters > 0) parts.push(`已更新 ${syncedChapters} 章标题`);
      if (detachedChapters > 0) parts.push(`已解除 ${detachedChapters} 章的大纲关联`);
      showNotice(parts.length > 0 ? `大纲已保存，${parts.join('，')}` : '大纲已保存');
    } catch (err) {
      setActionError(toMessage(err));
    } finally {
      setSavingOutlines(false);
    }
  };

  /** 据此建章：POST /api/books/[id]/chapters，成功后刷新列表并选中新章节。 */
  const handleCreateChapterFromOutline = async (row: OutlineRow) => {
    setOutlineBusyKey(row.key);
    setActionError(null);
    try {
      const res = await fetch(`/api/books/${bookId}/chapters`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: normalizeTitle(row.title),
          summary: row.summary,
          outlineId: row.id,
          volume: editVolume.trim() === '' ? null : editVolume.trim(),
        }),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const data = (await res.json()) as { chapter?: Chapter };
      const list = await refreshChapters();
      const createdId = data.chapter?.id;
      if (typeof createdId === 'number') {
        setSelectedId(createdId);
      } else if (list.length > 0) {
        // 兜底：取刷新后列表中 id 最大者
        setSelectedId(list.reduce((max, item) => (item.id > max ? item.id : max), list[0].id));
      }
      showNotice('已按大纲建章');
    } catch (err) {
      setActionError(toMessage(err));
    } finally {
      setOutlineBusyKey(null);
    }
  };

  const handleCreateChapter = async () => {
    setCreating(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/books/${bookId}/chapters`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: '新章节', volume: editVolume.trim() === '' ? null : editVolume.trim() }),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const data = (await res.json()) as { chapter?: Chapter };
      const list = await refreshChapters();
      const createdId = data.chapter?.id;
      if (typeof createdId === 'number') {
        setSelectedId(createdId);
      } else if (list.length > 0) {
        // 兜底：取刷新后列表中 id 最大者
        setSelectedId(list.reduce((max, item) => (item.id > max ? item.id : max), list[0].id));
      }
    } catch (err) {
      setActionError(toMessage(err));
    } finally {
      setCreating(false);
    }
  };

  // 人物卡：列表（声明在上方 characterAppearanceMap 之前）/ 新增表单 / 行内编辑草稿 / 进行中标记 / 区块内错误。
  const [charactersLoading, setCharactersLoading] = useState(false);
  const [characterError, setCharacterError] = useState<string | null>(null);
  const [newCharacter, setNewCharacter] = useState<CharacterDraft>(EMPTY_CHARACTER_DRAFT);
  const [addingCharacter, setAddingCharacter] = useState(false);
  const [editingCharacterId, setEditingCharacterId] = useState<number | null>(null);
  const [characterDraft, setCharacterDraft] = useState<CharacterDraft>(EMPTY_CHARACTER_DRAFT);
  const [savingCharacterId, setSavingCharacterId] = useState<number | null>(null);
  const [deletingCharacterId, setDeletingCharacterId] = useState<number | null>(null);

  /** 重新拉取本书人物列表（新增 / 删除失败时也可用来对齐服务端）。 */
  const refreshCharacters = useCallback(async () => {
    const data = await getJson<{ characters: Character[] }>(`/api/books/${bookId}/characters`);
    setCharacters(Array.isArray(data.characters) ? data.characters : []);
  }, [bookId]);

  // 进入页面（以及整书刷新）时拉一次人物列表；失败只在「人物」区块内提示，不影响整页。
  useEffect(() => {
    let cancelled = false;
    setCharactersLoading(true);
    void getJson<{ characters: Character[] }>(`/api/books/${bookId}/characters`)
      .then((data) => {
        if (cancelled) return;
        setCharacters(Array.isArray(data.characters) ? data.characters : []);
        setCharacterError(null);
      })
      .catch((err) => {
        if (!cancelled) setCharacterError(toMessage(err));
      })
      .finally(() => {
        if (!cancelled) setCharactersLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bookId, reloadKey]);

  /** 新增人物：前端先归一校验，POST 成功后把返回行插入本地列表并清空表单。 */
  const handleAddCharacter = async () => {
    const normalized = normalizeCharacterInput(newCharacter);
    if (!normalized.ok) {
      setCharacterError(normalized.error);
      return;
    }
    setCharacterError(null);
    setAddingCharacter(true);
    try {
      const res = await fetch(`/api/books/${bookId}/characters`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(normalized.value),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const data = (await res.json()) as { character?: Character };
      const created = data.character;
      if (created !== undefined && created !== null) {
        setCharacters((prev) => [...prev, created]);
      }
      setNewCharacter(EMPTY_CHARACTER_DRAFT);
      showNotice('人物已添加');
    } catch (err) {
      setCharacterError(toMessage(err));
    } finally {
      setAddingCharacter(false);
    }
  };

  /** 进入某个人物的编辑态，把服务端当前值填进草稿。 */
  const startEditCharacter = (row: Character) => {
    setCharacterError(null);
    setEditingCharacterId(row.id);
    setCharacterDraft(characterFormValues(row));
  };

  /** 保存行内编辑：只把真正改动的字段 PATCH 上去。 */
  const handleSaveCharacter = async (row: Character) => {
    const normalized = normalizeCharacterInput(characterDraft);
    if (!normalized.ok) {
      setCharacterError(normalized.error);
      return;
    }
    const patch = diffCharacterInput(characterFormValues(row), characterDraft);
    if (Object.keys(patch).length === 0) {
      setEditingCharacterId(null);
      setCharacterError(null);
      showNotice('人物没有改动');
      return;
    }
    setCharacterError(null);
    setSavingCharacterId(row.id);
    try {
      const res = await fetch(`/api/characters/${row.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const data = (await res.json()) as { character?: Character };
      const updated = data.character;
      if (updated !== undefined && updated !== null) {
        setCharacters((prev) => prev.map((item) => (item.id === row.id ? updated : item)));
      }
      setEditingCharacterId(null);
      showNotice('人物已保存');
    } catch (err) {
      setCharacterError(toMessage(err));
    } finally {
      setSavingCharacterId(null);
    }
  };

  /** 删除人物：先二次确认，DELETE 成功后从本地列表移除。 */
  const handleDeleteCharacter = async (row: Character) => {
    const confirmed = window.confirm(`确定删除人物「${row.name}」吗？删除后不可恢复。`);
    if (!confirmed) return;
    setCharacterError(null);
    setDeletingCharacterId(row.id);
    try {
      const res = await fetch(`/api/characters/${row.id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      setCharacters((prev) => prev.filter((item) => item.id !== row.id));
      if (editingCharacterId === row.id) setEditingCharacterId(null);
      showNotice('人物已删除');
    } catch (err) {
      setCharacterError(toMessage(err));
    } finally {
      setDeletingCharacterId(null);
    }
  };

  // 人物关系：列表 / 新增表单 / 行内编辑草稿 / 进行中标记 / 子区块内错误。
  const [relations, setRelations] = useState<CharacterRelation[]>([]);
  const [relationsLoading, setRelationsLoading] = useState(false);
  const [relationError, setRelationError] = useState<string | null>(null);
  const [newRelation, setNewRelation] = useState<RelationCreateDraft>(
    EMPTY_RELATION_CREATE_DRAFT,
  );
  const [addingRelation, setAddingRelation] = useState(false);
  const [editingRelationId, setEditingRelationId] = useState<number | null>(null);
  const [relationDraft, setRelationDraft] = useState<RelationDraft>({
    relationType: '',
    description: '',
  });
  const [savingRelationId, setSavingRelationId] = useState<number | null>(null);
  const [deletingRelationId, setDeletingRelationId] = useState<number | null>(null);

  /** 重新拉取本书人物关系（删除人物 / 失败后对齐服务端用）。 */
  const refreshRelations = useCallback(async () => {
    const data = await getJson<{ relations: CharacterRelation[] }>(
      `/api/books/${bookId}/character-relations`,
    );
    setRelations(Array.isArray(data.relations) ? data.relations : []);
  }, [bookId]);

  // 进入页面（以及整书刷新）时拉一次关系列表（与人物列表并行）；
  // 先清空本地关系与编辑态，避免切书 / 刷新时上一本书的数据串进来。
  // 失败只在「人物关系」子区块内提示，不影响整页。
  useEffect(() => {
    let cancelled = false;
    setRelations([]);
    setRelationError(null);
    setEditingRelationId(null);
    setRelationsLoading(true);
    void getJson<{ relations: CharacterRelation[] }>(`/api/books/${bookId}/character-relations`)
      .then((data) => {
        if (cancelled) return;
        setRelations(Array.isArray(data.relations) ? data.relations : []);
        setRelationError(null);
      })
      .catch((err) => {
        if (!cancelled) setRelationError(toMessage(err));
      })
      .finally(() => {
        if (!cancelled) setRelationsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bookId, reloadKey]);

  /** 人物 id → 姓名查找表：关系行渲染时把端点 id 映射成人名（找不到回退 #id）。 */
  const characterNames = useMemo(() => characterNameIndex(characters), [characters]);

  // 切换到另一本书时清空「新增关系」表单，避免把上一本书选中的两端 id 带到新书。
  useEffect(() => {
    setNewRelation(EMPTY_RELATION_CREATE_DRAFT);
  }, [bookId]);
  /** 端点人物已不存在的关系不渲染：人物删除后关系立即从列表消失。 */
  const visibleRelations = useMemo(
    () => filterRelationsByCharacters(relations, characters),
    [relations, characters],
  );

  /** 新增人物关系：前端先校验归一，POST 成功后把返回行插入本地列表并清空表单。 */
  const handleAddRelation = async () => {
    const normalized = normalizeRelationInput({
      fromCharacterId: newRelation.fromCharacterId,
      toCharacterId: newRelation.toCharacterId,
      relationType: newRelation.relationType,
      description: newRelation.description,
    });
    if (!normalized.ok) {
      setRelationError(normalized.error);
      return;
    }
    setRelationError(null);
    setAddingRelation(true);
    try {
      const res = await fetch(`/api/books/${bookId}/character-relations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(normalized.value),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const data = (await res.json()) as { relation?: CharacterRelation };
      const created = data.relation;
      if (created !== undefined && created !== null) {
        setRelations((prev) => [...prev, created]);
      }
      setNewRelation(EMPTY_RELATION_CREATE_DRAFT);
      showNotice('人物关系已添加');
    } catch (err) {
      setRelationError(toMessage(err));
    } finally {
      setAddingRelation(false);
    }
  };

  /** 进入某条关系的编辑态，把服务端当前值填进草稿。 */
  const startEditRelation = (row: CharacterRelation) => {
    setRelationError(null);
    setEditingRelationId(row.id);
    setRelationDraft(relationFormValues(row));
  };

  /** 保存关系行内编辑：只把真正改动的 relationType / description PATCH 上去。 */
  const handleSaveRelation = async (row: CharacterRelation) => {
    if (relationDraft.relationType.trim() === '') {
      setRelationError('关系类型不能为空');
      return;
    }
    const patch = diffRelationInput(relationFormValues(row), relationDraft);
    if (Object.keys(patch).length === 0) {
      setEditingRelationId(null);
      setRelationError(null);
      showNotice('人物关系没有改动');
      return;
    }
    setRelationError(null);
    setSavingRelationId(row.id);
    try {
      const res = await fetch(`/api/character-relations/${row.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const data = (await res.json()) as { relation?: CharacterRelation };
      const updated = data.relation;
      if (updated !== undefined && updated !== null) {
        setRelations((prev) => prev.map((item) => (item.id === row.id ? updated : item)));
      }
      setEditingRelationId(null);
      showNotice('人物关系已保存');
    } catch (err) {
      setRelationError(toMessage(err));
    } finally {
      setSavingRelationId(null);
    }
  };

  /** 删除人物关系：先二次确认，DELETE 成功后从本地列表移除。 */
  const handleDeleteRelation = async (row: CharacterRelation) => {
    const summary = relationSummary(row, characterNames);
    const confirmed = window.confirm(`确定删除关系「${summary}」吗？删除后不可恢复。`);
    if (!confirmed) return;
    setRelationError(null);
    setDeletingRelationId(row.id);
    try {
      const res = await fetch(`/api/character-relations/${row.id}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      setRelations((prev) => prev.filter((item) => item.id !== row.id));
      if (editingRelationId === row.id) setEditingRelationId(null);
      showNotice('人物关系已删除');
    } catch (err) {
      setRelationError(toMessage(err));
    } finally {
      setDeletingRelationId(null);
    }
  };

  // 新增设定集条目：成功后清空表单并刷新列表。
  const handleAddBible = async () => {
    setAddingBible(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/books/${bookId}/bible`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          category: bibleCategory.trim(),
          title: bibleTitle.trim(),
          content: bibleContent,
          aliases: bibleAliases,
        }),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      setBibleCategory('');
      setBibleTitle('');
      setBibleContent('');
      setBibleAliases('');
      await refreshBible();
      showNotice('设定已添加');
    } catch (err) {
      setActionError(toMessage(err));
    } finally {
      setAddingBible(false);
    }
  };

  // 删除设定集条目：DELETE /api/bible/[id] 后刷新列表。
  const handleDeleteBible = async (itemId: number) => {
    setActionError(null);
    try {
      const res = await fetch(`/api/bible/${itemId}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      await refreshBible();
      showNotice('设定已删除');
    } catch (err) {
      setActionError(toMessage(err));
    }
  };

  // 设定集条目就地编辑：编辑态、草稿与保存/取消。
  const [editingBibleId, setEditingBibleId] = useState<number | null>(null);
  const [bibleEditCategory, setBibleEditCategory] = useState('');
  const [bibleEditTitle, setBibleEditTitle] = useState('');
  const [bibleEditContent, setBibleEditContent] = useState('');
  // 编辑态的别名输入：回填时用「，」把 aliases 数组拼成一串，保存时原样交给后端解析。
  const [bibleEditAliases, setBibleEditAliases] = useState('');
  const [savingBibleEdit, setSavingBibleEdit] = useState(false);
  // 改名同步：记住编辑开始时的原标题，并记录是否勾选「同时替换全书正文与大纲」。
  const [bibleOriginalTitle, setBibleOriginalTitle] = useState('');
  const [bibleReplaceInBook, setBibleReplaceInBook] = useState(false);
  const [bibleEditForeshadowResolved, setBibleEditForeshadowResolved] = useState(false);
  const [togglingForeshadowId, setTogglingForeshadowId] = useState<number | null>(null);

  // 设定集筛选：搜索 + 分类叠加，正在编辑的那条始终保留（只影响展示）
  const bibleCategories = useMemo(() => collectBibleCategories(bible), [bible]);
  const filteredBible = useMemo(() => {
    const matched = filterBibleEntries(bible, {
      query: bibleQuery,
      category: bibleFilterCategory,
    });
    if (editingBibleId === null) return matched;
    if (matched.some((item) => item.id === editingBibleId)) return matched;
    const editing = bible.find((item) => item.id === editingBibleId);
    return editing === undefined ? matched : [...matched, editing];
  }, [bible, bibleQuery, bibleFilterCategory, editingBibleId]);

  const startBibleEdit = (item: BibleItem) => {
    setActionError(null);
    setEditingBibleId(item.id);
    setBibleEditCategory(item.category ?? '');
    setBibleEditTitle(item.title ?? '');
    setBibleEditContent(item.content ?? '');
    setBibleEditAliases((item.aliases ?? []).join('，'));
    setBibleOriginalTitle(item.title ?? '');
    setBibleReplaceInBook(false);
    setBibleEditForeshadowResolved(isBibleForeshadowResolved(item));
  };

  const cancelBibleEdit = () => {
    setEditingBibleId(null);
    setBibleEditCategory('');
    setBibleEditTitle('');
    setBibleEditContent('');
    setBibleEditAliases('');
    setBibleOriginalTitle('');
    setBibleReplaceInBook(false);
    setBibleEditForeshadowResolved(false);
  };

  const handleToggleForeshadowResolved = async (item: BibleItem) => {
    if (!isForeshadowBibleCategory(item.category)) return;
    setActionError(null);
    setTogglingForeshadowId(item.id);
    try {
      const next = !isBibleForeshadowResolved(item);
      const res = await fetch(`/api/bible/${item.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ foreshadowResolved: next }),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      await refreshBible();
      showNotice(next ? '伏笔已标记为已回收' : '伏笔已标记为未回收');
    } catch (err) {
      setActionError(toMessage(err));
    } finally {
      setTogglingForeshadowId(null);
    }
  };

  // 保存设定集条目：PATCH /api/bible/[id]，成功后刷新列表；标题为空时前端先拦一道。
  const handleSaveBible = async (itemId: number) => {
    setActionError(null);
    const nextTitle = bibleEditTitle.trim();
    if (nextTitle === '') {
      setActionError('标题不能为空');
      return;
    }
    // 只有标题确实变了才可能触发全书替换（勾选框也只在这种情况下出现）。
    const titleChanged = nextTitle !== bibleOriginalTitle.trim();
    setSavingBibleEdit(true);
    try {
      const res = await fetch(`/api/bible/${itemId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          category: bibleEditCategory.trim(),
          title: nextTitle,
          content: bibleEditContent,
          aliases: bibleEditAliases,
          replaceInBook: titleChanged && bibleReplaceInBook,
          ...(isForeshadowBibleCategory(bibleEditCategory)
            ? { foreshadowResolved: bibleEditForeshadowResolved }
            : {}),
        }),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const data = (await res.json().catch(() => ({}))) as {
        replaced?: { occurrences?: number; chapterIds?: number[] };
      };
      const occurrences = Number(data.replaced?.occurrences ?? 0);
      // 服务端报告「哪些章节被改动」，用于显式回写编辑器。
      const chapterIds = Array.isArray(data.replaced?.chapterIds)
        ? data.replaced.chapterIds.filter((id): id is number => typeof id === 'number')
        : [];
      await refreshBible();
      if (occurrences > 0) {
        // 章节列表与大纲行都有内容被替换，两者都要刷新（大纲由既有 effect 重建 outlineRows）。
        const list = await refreshChapters();
        await refreshOutlines();
        // 章节 id 没变，「切换章节 effect」不会触发，必须显式回写服务端最新值，
        // 让 isDirty 归 false，避免旧正文被自动保存写回覆盖改名结果。
        if (selectedId !== null && chapterIds.includes(selectedId)) {
          if (autoSaveTimer.current !== null) {
            window.clearTimeout(autoSaveTimer.current);
            autoSaveTimer.current = null;
          }
          const target = list.find((item) => item.id === selectedId);
          if (target !== undefined) {
            const title = target.title;
            const content = target.content ?? '';
            const volume = target.volume ?? '';
            // 替换是服务端写入，版本号已变：同步到本地，免得下一次保存先白撞一次 409。
            if (typeof target.version === 'number') chapterVersionRef.current = target.version;
            savedChapterRef.current = { title, content, volume };
            setEditTitle(title);
            setEditContent(content);
            setEditVolume(volume);
            setSaveState('saved');
            setAutoSave({ status: 'idle' });
          }
        }
      }
      setEditingBibleId(null);
      setBibleOriginalTitle('');
      setBibleReplaceInBook(false);
      showNotice(occurrences > 0 ? `已保存，替换 ${occurrences} 处` : '已保存');
    } catch (err) {
      setActionError(toMessage(err));
    } finally {
      setSavingBibleEdit(false);
    }
  };

  // 书籍设置：展开时用 book 当前值初始化编辑态。
  const openBookSettings = () => {
    setBookTitle(book?.title ?? '');
    setBookGenre(book?.genre ?? '');
    setBookSummary(book?.summary ?? '');
    setBookStyle(book?.style ?? '');
    setSettingsOpen(true);
  };

  // 取消：收起面板并丢弃编辑值。
  const cancelBookSettings = () => {
    setSettingsOpen(false);
    setBookTitle(book?.title ?? '');
    setBookGenre(book?.genre ?? '');
    setBookSummary(book?.summary ?? '');
    setBookStyle(book?.style ?? '');
  };

  // 保存书籍设置：PATCH /api/books/[id]，成功后更新 book 状态、收起面板并提示「已保存」。
  const saveBookSettings = async () => {
    const title = bookTitle.trim();
    if (title === '') {
      setActionError('书名不能为空');
      return;
    }
    const genre = bookGenre.trim();
    const summary = bookSummary;
    const style = bookStyle;
    setSavingSettings(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/books/${bookId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, genre, summary, style }),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const payload: unknown = await res.json().catch(() => null);
      const updated =
        payload !== null && typeof payload === 'object' && 'book' in payload
          ? (payload as { book?: Book }).book
          : undefined;
      setBook((prev) => {
        const base = updated ?? prev;
        if (base === null) return prev;
        return {
          ...base,
          title,
          genre: genre === '' ? null : genre,
          summary: summary.trim() === '' ? null : summary,
          style: style.trim() === '' ? null : style,
        };
      });
      setSettingsOpen(false);
      showNotice('已保存');
    } catch (err) {
      setActionError(toMessage(err));
    } finally {
      setSavingSettings(false);
    }
  };

  // 章节上移 / 下移：本地交换位置，新顺序 seq 依次设为 1..N，仅对 seq 变化的章节 PATCH。
  const handleMoveChapter = async (chapterId: number, offset: -1 | 1) => {
    if (orderBusy) return;
    const from = chapters.findIndex((item) => item.id === chapterId);
    const to = from + offset;
    if (from < 0 || to < 0 || to >= chapters.length) return;
    const previousSeq = new Map<number, number | null>();
    chapters.forEach((item) => {
      previousSeq.set(item.id, item.seq);
    });
    const next = chapters.slice();
    const moved = next[from];
    next.splice(from, 1);
    next.splice(to, 0, moved);
    const reordered = next.map((item, index) => ({ ...item, seq: index + 1 }));
    const changed = reordered.filter(
      (item) => (previousSeq.get(item.id) ?? null) !== item.seq,
    );
    setOrderBusy(true);
    setActionError(null);
    setChapters(reordered);
    try {
      for (const item of changed) {
        const res = await fetch(`/api/chapters/${item.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ seq: item.seq }),
        });
        if (!res.ok) throw new Error(await readErrorMessage(res));
      }
      await refreshChapters();
      showNotice('章节顺序已更新');
    } catch (err) {
      setActionError(toMessage(err));
      await refreshChapters();
    } finally {
      setOrderBusy(false);
    }
  };

  // 已有章节引用到的 outlineId 集合：这些大纲已建章，批量建章时不可勾选。
  const builtOutlineIdSet = new Set<number>();
  for (const item of chapters) {
    const raw = (item as unknown as { outlineId?: unknown }).outlineId;
    if (typeof raw === 'number' && Number.isFinite(raw)) builtOutlineIdSet.add(raw);
  }
  const allChaptersSelected =
    chapters.length > 0 && chapters.every((item) => selectedChapterIds.has(item.id));

  // 勾选 / 取消勾选单个章节。
  const toggleChapterSelected = (chapterId: number) => {
    setSelectedChapterIds((prev) => {
      const next = new Set(prev);
      if (next.has(chapterId)) next.delete(chapterId);
      else next.add(chapterId);
      return next;
    });
  };

  // 全选 / 取消全选章节。
  const toggleSelectAllChapters = () => {
    setSelectedChapterIds(allChaptersSelected ? new Set<number>() : new Set(chapters.map((item) => item.id)));
  };

  // 勾选 / 取消勾选单条大纲（尚未落库或已建章的大纲不可勾选）。
  const toggleOutlineSelected = (outlineId: number | null) => {
    if (outlineId === null || builtOutlineIdSet.has(outlineId)) return;
    setSelectedOutlineIds((prev) => {
      const next = new Set(prev);
      if (next.has(outlineId)) next.delete(outlineId);
      else next.add(outlineId);
      return next;
    });
  };

  // 批量删除章节：confirm 后 POST /api/books/[id]/chapters/batch（action='delete'）。
  // 成功后清空勾选并刷新章节列表；失败时保留勾选便于重试。
  const handleBatchDeleteChapters = async () => {
    const ids = Array.from(selectedChapterIds);
    if (ids.length === 0) {
      setActionError('请先勾选要删除的章节');
      return;
    }
    if (batchBusy || orderBusy) return;
    if (!window.confirm(`确定删除选中的 ${ids.length} 个章节吗？该操作不可撤销。`)) return;
    setBatchBusy(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/books/${bookId}/chapters/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete', chapterIds: ids }),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const payload = (await res.json().catch(() => ({}))) as {
        deleted?: number;
        skipped?: number;
      };
      const deleted = typeof payload.deleted === 'number' ? payload.deleted : 0;
      const skipped = typeof payload.skipped === 'number' ? payload.skipped : 0;
      // 当前编辑中的章节被删掉时清空编辑器（与单章删除口径一致）。
      const currentId = selectedIdRef.current ?? selectedId;
      if (currentId !== null && ids.includes(currentId)) {
        setSelectedId(null);
        setEditTitle('');
        setEditContent('');
        savedChapterRef.current = { title: '', content: '', volume: '' };
        syncedChapterIdRef.current = null;
      }
      setSelectedChapterIds(new Set());
      await refreshChapters();
      showNotice(skipped > 0 ? `已删除 ${deleted} 个章节，跳过 ${skipped} 个` : `已删除 ${deleted} 个章节`);
    } catch (err) {
      setActionError(toMessage(err));
    } finally {
      setBatchBusy(false);
    }
  };

  // 批量设卷：POST /api/books/[id]/chapters/batch（action='set-volume'）。
  // 留空表示清除卷；当前编辑中的章节命中时同步编辑区与保存基线，避免旧卷被自动保存写回。
  const handleBatchSetVolume = async () => {
    const ids = Array.from(selectedChapterIds);
    if (ids.length === 0) {
      setActionError('请先勾选要设置卷的章节');
      return;
    }
    if (batchBusy || orderBusy) return;
    const input = window.prompt(`把选中的 ${ids.length} 个章节归入哪个卷？（留空=清除卷）`, editVolume);
    if (input === null) return;
    const volume = input.trim() === '' ? null : input.trim();
    setBatchBusy(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/books/${bookId}/chapters/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'set-volume', chapterIds: ids, volume }),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const payload = (await res.json().catch(() => ({}))) as {
        updated?: number;
        skipped?: number;
      };
      const updated = typeof payload.updated === 'number' ? payload.updated : 0;
      const skipped = typeof payload.skipped === 'number' ? payload.skipped : 0;
      const list = await refreshChapters();
      const currentId = selectedIdRef.current ?? selectedId;
      if (currentId !== null && ids.includes(currentId)) {
        const current = list.find((item) => item.id === currentId);
        const nextVolume = current?.volume ?? '';
        setEditVolume(nextVolume);
        savedChapterRef.current = { ...savedChapterRef.current, volume: nextVolume };
        setSaveState('saved');
      }
      showNotice(
        skipped > 0
          ? `已设置 ${updated} 个章节的卷，跳过 ${skipped} 个`
          : `已设置 ${updated} 个章节的卷`,
      );
    } catch (err) {
      setActionError(toMessage(err));
    } finally {
      setBatchBusy(false);
    }
  };

  // 整书卷重命名：PATCH /api/books/[id]/volumes；留空=清除该卷。
  const handleRenameVolume = async (from: string) => {
    const source = from.trim();
    if (source === '' || batchBusy || orderBusy) return;
    const input = window.prompt(`把卷「${source}」重命名为：（留空=清除卷）`, source);
    if (input === null) return;
    const next = input.trim();
    if (next === '' && !window.confirm(`确定清除卷「${source}」吗？该卷下的章节会变为未分卷。`)) {
      return;
    }
    setBatchBusy(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/books/${bookId}/volumes`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: source, to: next === '' ? null : next }),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const payload = (await res.json().catch(() => ({}))) as { updated?: number };
      const updated = typeof payload.updated === 'number' ? payload.updated : 0;
      const list = await refreshChapters();
      const currentId = selectedIdRef.current ?? selectedId;
      if (currentId !== null) {
        const current = list.find((item) => item.id === currentId);
        if (current !== undefined) {
          const nextVolume = current.volume ?? '';
          setEditVolume(nextVolume);
          savedChapterRef.current = { ...savedChapterRef.current, volume: nextVolume };
        }
      }
      showNotice(next === '' ? `已清除卷「${source}」（${updated} 章）` : `卷已重命名（${updated} 章）`);
    } catch (err) {
      setActionError(toMessage(err));
    } finally {
      setBatchBusy(false);
    }
  };

  // 批量建章：POST /api/books/[id]/chapters/batch（action='create-from-outline'）。
  // 成功后刷新章节列表与大纲列表（大纲的「已建章」状态依赖章节数据）。
  const handleBatchCreateFromOutline = async () => {
    const ids = Array.from(selectedOutlineIds);
    if (ids.length === 0) {
      setActionError('请先勾选要建章的大纲');
      return;
    }
    if (batchBusy) return;
    setBatchBusy(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/books/${bookId}/chapters/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'create-from-outline', outlineIds: ids }),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const payload = (await res.json().catch(() => ({}))) as {
        created?: number;
        skipped?: number;
      };
      const created = typeof payload.created === 'number' ? payload.created : 0;
      const skipped = typeof payload.skipped === 'number' ? payload.skipped : 0;
      setSelectedOutlineIds(new Set());
      await refreshChapters();
      setReloadKey((key) => key + 1);
      showNotice(skipped > 0 ? `已创建 ${created} 个章节，跳过 ${skipped} 个` : `已创建 ${created} 个章节`);
    } catch (err) {
      setActionError(toMessage(err));
    } finally {
      setBatchBusy(false);
    }
  };

  // 章节删除：confirm 后 DELETE /api/chapters/[id]；删的是当前选中章节则清空编辑器。
  const handleDeleteChapter = async (chapterId: number, chapterTitle: string) => {
    if (orderBusy) return;
    const label = chapterTitle === '' ? UNTITLED : chapterTitle;
    if (!window.confirm(`确定删除章节「${label}」吗？`)) return;
    setOrderBusy(true);
    setActionError(null);
    try {
      const res = await fetch(`/api/chapters/${chapterId}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      if (selectedIdRef.current === chapterId || selectedId === chapterId) {
        setSelectedId(null);
        setEditTitle('');
        setEditContent('');
        savedChapterRef.current = { title: '', content: '', volume: '' };
        syncedChapterIdRef.current = null;
      }
      await refreshChapters();
      showNotice('章节已删除');
    } catch (err) {
      setActionError(toMessage(err));
    } finally {
      setOrderBusy(false);
    }
  };

  // 体检：GET /api/books/[id]/check，返回 { stats, issues, bibleCoverage }。
  const handleCheck = async () => {
    setChecking(true);
    setActionError(null);
    try {
      const data = await getJson<{
        stats: CheckStats;
        issues: CheckIssue[];
        bibleCoverage?: BibleCoverageItem[];
      }>(`/api/books/${bookId}/check`);
      setCheckStats(data.stats);
      setCheckIssues(Array.isArray(data.issues) ? data.issues : []);
      // 设定覆盖明细：后端最多回传 MAX_BIBLE_COVERAGE 条，超出部分前端不再渲染。
      setBibleCoverage(Array.isArray(data.bibleCoverage) ? data.bibleCoverage : []);
    } catch (err) {
      setActionError(toMessage(err));
    } finally {
      setChecking(false);
    }
  };

  // 单章 AI 检查：POST /api/chapters/[id]/review，返回 { issues, summary }。
  const handleReview = async () => {
    if (selectedChapter === null) return;
    const chapterId = selectedChapter.id;
    setReviewing(true);
    setReviewError(null);
    try {
      const res = await fetch(`/api/chapters/${chapterId}/review`, { method: 'POST' });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const data = (await res.json()) as ReviewResult;
      setReviewIssues(Array.isArray(data.issues) ? data.issues : []);
      setReviewSummary(typeof data.summary === 'string' ? data.summary : null);
    } catch (err) {
      setReviewIssues([]);
      setReviewSummary(null);
      setReviewError(toMessage(err));
    } finally {
      setReviewing(false);
    }
  };

  /** 停止正在进行的 AI 生成（已流入编辑器的内容保留）。 */
  const handleStopGenerate = () => {
    generateAbort.current?.abort();
  };

  // 一键续写的 NDJSON 事件（与 generate-batch 路由输出一一对应）。
  type BatchEvent =
    | { type: 'start'; chapterId: number; title: string }
    | { type: 'delta'; chapterId: number; text: string }
    | { type: 'chapter-done'; chapterId: number; wordCount: number }
    | { type: 'done'; created: number; reason?: string }
    | { type: 'error'; message: string };

  /** 取消一键续写：中止流读取，已生成并落库的章节保留。 */
  const handleCancelBatch = () => {
    batchAbort.current?.abort();
  };

  // 一键续写接下来 N 章：POST /api/books/[id]/chapters/generate-batch，按 NDJSON 行解析事件。
  const handleGenerateBatch = async () => {
    if (batchRunning) return;
    const parsedCount = Number(batchCount);
    const count =
      Number.isFinite(parsedCount) && parsedCount > 0
        ? Math.min(5, Math.max(1, Math.round(parsedCount)))
        : 1;

    const controller = new AbortController();
    batchAbort.current = controller;
    setBatchRunning(true);
    setBatchError(null);
    setBatchProgress(null);

    let buffer = '';
    let createdTotal = 0;
    // abort 后 reader.read() 往往以 { done: true } 正常结束而不抛错，
    // 因此额外记录“取消已提示”标记，保证取消提示只出现一次。
    let cancelNotified = false;

    try {
      const res = await fetch(`/api/books/${bookId}/chapters/generate-batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ count }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));

      const reader = res.body?.getReader();
      if (reader !== undefined) {
        const decoder = new TextDecoder();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value === undefined) continue;
          buffer += decoder.decode(value, { stream: true });
          const parts = buffer.split('\n');
          buffer = parts.pop() ?? '';
          for (const part of parts) {
            const line = part.trim();
            if (line === '') continue;
            let event: BatchEvent;
            try {
              event = JSON.parse(line) as BatchEvent;
            } catch {
              continue;
            }
            if (event.type === 'start') {
              setBatchProgress({ title: event.title, chars: 0 });
            } else if (event.type === 'delta') {
              const chars = event.text.replace(/\s/g, '').length;
              setBatchProgress((prev) =>
                prev === null ? prev : { ...prev, chars: prev.chars + chars },
              );
            } else if (event.type === 'chapter-done') {
              createdTotal += 1;
              setBatchProgress((prev) =>
                prev === null ? prev : { ...prev, chars: event.wordCount },
              );
            } else if (event.type === 'error') {
              // 用户已主动取消时不要再写入错误态，统一由取消提示兜底。
              if (!controller.signal.aborted) setBatchError(event.message);
            } else if (event.type === 'done') {
              createdTotal = event.created;
              if (event.created === 0 && event.reason !== undefined) {
                showNotice(event.reason);
              }
            }
          }
        }
      }

      if (controller.signal.aborted) {
        // 用户主动取消：abort 后读取循环通常会以 { done: true } 正常结束（不抛错），
        // 所以必须在循环结束后显式判断取消状态，否则取消提示永远不会出现。
        // 用 cancelNotified 去重，保证同一轮取消只弹一次提示。
        if (!cancelNotified) {
          cancelNotified = true;
          await refreshChapters();
          showNotice('已取消续写（已生成的章节已保存）');
        }
        return;
      }

      await refreshChapters();
      if (createdTotal > 0) showNotice(`一键续写完成，共 ${createdTotal} 章`);
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err)) {
        // 兜底：取消时 reader.read()/fetch 可能抛 TypeError: Failed to fetch（并非 AbortError），
        // 因此以 signal.aborted 作为主判据；cancelNotified 保证同一轮取消只提示一次。
        if (!cancelNotified) {
          cancelNotified = true;
          // 用户主动取消：已生成的章节已在服务端落库，刷新列表即可看到。
          await refreshChapters();
          showNotice('已取消续写（已生成的章节已保存）');
        }
      } else {
        setBatchError(toMessage(err));
      }
    } finally {
      if (batchAbort.current === controller) batchAbort.current = null;
      setBatchRunning(false);
      setBatchProgress(null);
    }
  };

  // AI 生成正文：流式读取，边收边写进编辑区；结束后回读章节同步字数与列表。
  const handleGenerateChapter = async () => {
    // 一键续写进行中时禁止单章生成，避免并发写同一本书。
    if (selectedChapter === null || batchRunning) return;
    const chapterId = selectedChapter.id;
    const parsedWords = Number(targetWords);
    const body = {
      instruction: instruction.trim(),
      targetWords:
        Number.isFinite(parsedWords) && parsedWords > 0
          ? Math.round(parsedWords)
          : DEFAULT_TARGET_WORDS,
      mode,
    };

    const controller = new AbortController();
    generateAbort.current = controller;

    setGenRunning(true);
    setActionError(null);
    if (mode === 'replace') setEditContent('');

    try {
      const res = await fetch(`/api/chapters/${chapterId}/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...body,
          exclude: contextExclude,
          pinBible: contextPinBible,
          excludeBible: contextExcludeBible,
          pinChapter: contextPinChapter,
          excludeChapter: contextExcludeChapter,
        }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));

      const reader = res.body?.getReader();
      if (reader !== undefined) {
        const decoder = new TextDecoder();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value === undefined) continue;
          const chunk = decoder.decode(value);
          if (chunk === '') continue;
          setEditContent((prev) => prev + chunk);
        }
      }

      const detail = await getJson<{ chapter: Chapter }>(`/api/chapters/${chapterId}`);
      await refreshChapters();
      // AI 生成落库后版本号已变：同步本地基线，否则下一次保存会先撞 409。
      if (typeof detail.chapter.version === 'number') chapterVersionRef.current = detail.chapter.version;
      savedChapterRef.current = {
        title: detail.chapter.title,
        content: detail.chapter.content ?? '',
        volume: detail.chapter.volume ?? '',
      };
      setEditTitle(detail.chapter.title);
      setEditContent(detail.chapter.content ?? '');
      showNotice(`生成完成，字数 ${detail.chapter.wordCount ?? 0}`);
    } catch (err) {
      if (isAbortError(err)) {
        // 用户主动停止：保留已流入编辑器的增量内容，不回读、不刷新。
        showNotice('已停止生成（已收到的内容保留在编辑器，记得保存）');
      } else {
        setActionError(toMessage(err));
      }
    } finally {
      if (generateAbort.current === controller) generateAbort.current = null;
      setGenRunning(false);
    }
  };

  /** 拉取当前章节的历史版本列表：只在有选中章节时才发请求。 */  /** 取消润色：中止 fetch 并清空预览状态（不动正文）。 */
  const handleCancelPolish = () => {
    polishAbort.current?.abort();
  };

  // 章节润色：POST /api/chapters/[id]/polish，流式逐块追加到预览面板；不落库。
  const handleStartPolish = async () => {
    if (selectedChapter === null || polishRunning) return;
    const chapterId = selectedChapter.id;
    const controller = new AbortController();
    polishAbort.current = controller;
    setPolishRunning(true);
    setPolishError(null);
    setPolishOutput('');
    setPolishApplied(false);

    try {
      const res = await fetch(`/api/chapters/${chapterId}/polish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          (() => {
            // 有选区 → 片段模式：带上选中文本与前后各 500 字上下文；无选区仍走整章。
            const editor = document.querySelector<HTMLTextAreaElement>('textarea.editor-textarea');
            const value = editor?.value ?? '';
            const start = editor?.selectionStart ?? 0;
            const end = editor?.selectionEnd ?? 0;
            const picked = start < end ? value.slice(start, end) : '';
            const base = { mode: polishMode, instruction: polishInstruction.trim() };
            if (picked.trim() === '') return base;
            // 记住区间，供「应用」时替换回当前正文。
            if (editor) {
              editor.dataset.polishStart = String(start);
              editor.dataset.polishEnd = String(end);
              editor.dataset.polishText = picked;
            }
            return {
              ...base,
              selection: picked,
              before: value.slice(Math.max(0, start - 500), start),
              after: value.slice(end, end + 500),
            };
          })(),
        ),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));

      const reader = res.body?.getReader();
      if (reader !== undefined) {
        const decoder = new TextDecoder();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value === undefined) continue;
          const chunk = decoder.decode(value);
          if (chunk === '') continue;
          setPolishOutput((prev) => prev + chunk);
        }
      }
    } catch (err) {
      if (isAbortError(err)) {
        setPolishOutput('');
        showNotice('已取消润色');
      } else {
        setPolishError(toMessage(err));
      }
    } finally {
      if (polishAbort.current === controller) polishAbort.current = null;
      setPolishRunning(false);
    }
  };

  // 应用润色结果：PATCH /api/chapters/[id]（服务端自动快照旧正文），成功后显示「撤销」。
  const handleApplyPolish = async () => {
    const chapterId = selectedId;
    if (chapterId === null || polishRunning || polishApplying) return;
    // 片段模式：把预览结果替换回记住的区间，区间外一个字不动；区间失效则拒绝应用。
    let nextContent = polishOutput;
    const polishEditor = document.querySelector<HTMLTextAreaElement>('textarea.editor-textarea');
    const selStart = Number(polishEditor?.dataset.polishStart);
    const selEnd = Number(polishEditor?.dataset.polishEnd);
    const selText = polishEditor?.dataset.polishText ?? '';
    if (Number.isInteger(selStart) && Number.isInteger(selEnd) && selText !== '') {
      if (selStart < 0 || selEnd > editContent.length || selStart >= selEnd) {
        showNotice('正文已变化，请重新选择后再试');
        return;
      }
      if (editContent.slice(selStart, selEnd) !== selText) {
        showNotice('正文已变化，请重新选择后再试');
        return;
      }
      nextContent = editContent.slice(0, selStart) + polishOutput.trim() + editContent.slice(selEnd);
      if (polishEditor) {
        delete polishEditor.dataset.polishStart;
        delete polishEditor.dataset.polishEnd;
        delete polishEditor.dataset.polishText;
      }
    }
    if (nextContent.trim() === '') return;
    setPolishApplying(true);
    setPolishError(null);
    try {
      const res = await fetch(`/api/chapters/${chapterId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: nextContent }),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const data = (await res.json()) as { chapter: Chapter };
      if (selectedIdRef.current !== chapterId) return;
      const savedContent = data.chapter.content ?? nextContent;
      setEditContent(savedContent);
      // 润色落库后版本号已变：同步本地基线。
      if (typeof data.chapter.version === 'number') chapterVersionRef.current = data.chapter.version;
      savedChapterRef.current = { title: data.chapter.title, content: savedContent, volume: data.chapter.volume ?? '' };
      setAutoSave({ status: 'saved', at: formatClockTime(new Date()) });
      setPolishOutput(savedContent);
      setPolishApplied(true);
      showNotice(`润色结果已应用，字数 ${data.chapter.wordCount ?? savedContent.length}`);
      await loadRevisions();
      await refreshChapters();
    } catch (err) {
      setPolishError(toMessage(err));
    } finally {
      setPolishApplying(false);
    }
  };

  // 撤销润色：恢复当前章节 revisions 最新一条（复用现有 handleRestoreRevision）。
  const handleUndoPolish = async () => {
    const chapterId = selectedId;
    if (chapterId === null || polishApplying) return;
    setPolishApplying(true);
    setPolishError(null);
    try {
      const data = await getJson<{ revisions: ChapterRevisionSummary[] }>(
        `/api/chapters/${chapterId}/revisions`,
      );
      if (selectedIdRef.current !== chapterId) return;
      const latest = data.revisions[0];
      if (latest === undefined) {
        setPolishError('没有可撤销的历史版本');
        return;
      }
      await handleRestoreRevision(latest);
      setPolishApplied(false);
      setPolishOutput('');
    } catch (err) {
      setPolishError(toMessage(err));
    } finally {
      setPolishApplying(false);
    }
  };


  const loadRevisions = useCallback(async () => {
    if (selectedId === null) {
      setRevisions([]);
      return;
    }
    const chapterId = selectedId;
    setRevisionsLoading(true);
    try {
      const data = await getJson<{ revisions: ChapterRevisionSummary[] }>(
        `/api/chapters/${chapterId}/revisions`,
      );
      if (selectedIdRef.current !== chapterId) return;
      setRevisions(data.revisions);
    } catch (err) {
      setActionError(toMessage(err));
    } finally {
      setRevisionsLoading(false);
    }
  }, [selectedId]);

  /**
   * 保存当前预览版本的备注：PATCH 该版本，成功后就地更新预览与列表里的 note。
   * 输入先 trim；后端按 50 字截断并回传结果，前端以返回值回写草稿。
   */
  const handleSaveRevisionNote = async () => {
    const chapterId = selectedId;
    const target = revisionPreview;
    if (chapterId === null || target === null) return;
    setActionError(null);
    setSavingRevisionNote(true);
    try {
      const res = await fetch(`/api/chapters/${chapterId}/revisions/${target.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note: revisionNoteDraft }),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const data = (await res.json()) as { revision: ChapterRevisionDetail };
      if (selectedIdRef.current !== chapterId) return;
      const savedNote = data.revision.note ?? null;
      setRevisionPreview((prev) => (prev === null ? prev : { ...prev, note: savedNote }));
      setRevisions((prev) =>
        prev.map((item) => (item.id === target.id ? { ...item, note: savedNote } : item)),
      );
      setRevisionNoteDraft(savedNote ?? '');
    } catch (err) {
      setActionError(toMessage(err));
    } finally {
      setSavingRevisionNote(false);
    }
  };

  /** 点开某条历史版本：GET 详情拿全文，放进只读预览。 */
  const handleOpenRevision = async (revision: ChapterRevisionSummary) => {
    const chapterId = selectedId;
    if (chapterId === null) return;
    setActionError(null);
    try {
      const data = await getJson<{ revision: ChapterRevisionDetail }>(
        `/api/chapters/${chapterId}/revisions/${revision.id}`,
      );
      if (selectedIdRef.current !== chapterId) return;
      setRevisionPreview(data.revision);
      setRevisionNoteDraft(data.revision.note ?? '');
      setRevisionCompare(false);
      setCompareTargetId(null);
      setCompareTarget(null);
      setCompareTargetLoading(false);
    } catch (err) {
      setActionError(toMessage(err));
    }
  };

  /**
   * 切换对比右栏目标：传 null 回到「当前正文」，否则拉取该条历史版本详情做 A/B 对比。
   * 拉取期间保持旧内容并展示「加载中…」，失败回退到当前正文并提示错误。
   */
  const handleCompareTargetChange = async (targetId: string | null) => {
    const chapterId = selectedId;
    if (chapterId === null) return;
    if (targetId === null) {
      setCompareTargetId(null);
      setCompareTarget(null);
      setCompareTargetLoading(false);
      return;
    }
    setCompareTargetId(targetId);
    setCompareTargetLoading(true);
    setActionError(null);
    try {
      const data = await getJson<{ revision: ChapterRevisionDetail }>(
        `/api/chapters/${chapterId}/revisions/${targetId}`,
      );
      if (selectedIdRef.current !== chapterId) return;
      setCompareTarget(data.revision);
    } catch (err) {
      setActionError(toMessage(err));
      setCompareTargetId(null);
      setCompareTarget(null);
    } finally {
      setCompareTargetLoading(false);
    }
  };

  /**
   * 恢复历史版本：window.confirm 二次确认 → POST .../restore
   * → 用返回的 chapter.content/title 回填编辑器，并同步「已保存基线」（与 saveChapter 同一机制，
   *   因此不会触发自动保存，也不会被未保存拦截误伤）→ 清空预览、刷新版本列表与章节列表。
   */
  const handleRestoreRevision = async (revision: { id: string; createdAt: string }) => {
    const chapterId = selectedId;
    if (chapterId === null) return;
    const confirmed = window.confirm(
      `确定恢复到 ${formatRevisionTime(revision.createdAt)} 的版本？当前正文会先备份为历史版本。`,
    );
    if (!confirmed) return;
    setRestoringRevisionId(revision.id);
    setActionError(null);
    try {
      const res = await fetch(`/api/chapters/${chapterId}/revisions/${revision.id}/restore`, {
        method: 'POST',
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const data = (await res.json()) as { chapter: Chapter };
      if (selectedIdRef.current !== chapterId) return;
      const nextTitle = data.chapter.title;
      const nextContent = data.chapter.content ?? '';
      setEditTitle(nextTitle);
      setEditContent(nextContent);
      // 回滚落库后版本号已变：同步本地基线。
      if (typeof data.chapter.version === 'number') chapterVersionRef.current = data.chapter.version;
      savedChapterRef.current = { title: nextTitle, content: nextContent, volume: data.chapter.volume ?? '' };
      setAutoSave({ status: 'saved', at: formatClockTime(new Date()) });
      setRevisionPreview(null);
      setRevisionCompare(false);
      setCompareTargetId(null);
      setCompareTarget(null);
      setCompareTargetLoading(false);
      showNotice('已恢复历史版本');
      await loadRevisions();
      await refreshChapters();
    } catch (err) {
      setActionError(toMessage(err));
    } finally {
      setRestoringRevisionId(null);
    }
  };

  /**
   * 导出当前预览的版本快照为 Markdown：直接用预览全文生成 Blob 下载，
   * 文件名含章节标题与版本时间（非法字符替换为 '-'）。
   */
  const handleExportRevision = (revision: { id: string; createdAt: string; content?: string | null }) => {
    const titlePart = (selectedChapter?.title ?? '').trim().replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '');
    const timePart = revision.createdAt.trim().replace(/[^0-9A-Za-z]+/g, '-').replace(/^-+|-+$/g, '');
    const filename = `${titlePart === '' ? '未命名章节' : titlePart}-${timePart === '' ? revision.id : timePart}.md`;
    const blob = new Blob([revision.content ?? ''], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showNotice('已导出该版本 Markdown');
  };

  /**
   * 删除历史版本：window.confirm 二次确认 → DELETE .../revisions/[revisionId]。
   * 成功后刷新版本列表；若预览的正是被删版本则一并关闭预览与对比。
   */
  const handleDeleteRevision = async (revision: { id: string; createdAt: string }) => {
    const chapterId = selectedId;
    if (chapterId === null) return;
    const confirmed = window.confirm(
      `确定删除 ${formatRevisionTime(revision.createdAt)} 的历史版本吗？删除后不可恢复。`,
    );
    if (!confirmed) return;
    setDeletingRevisionId(revision.id);
    setActionError(null);
    try {
      const res = await fetch(`/api/chapters/${chapterId}/revisions/${revision.id}`, {
        method: 'DELETE',
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      if (selectedIdRef.current !== chapterId) return;
      if (revisionPreview?.id === revision.id) {
        setRevisionPreview(null);
        setRevisionCompare(false);
        setCompareTargetId(null);
        setCompareTarget(null);
        setCompareTargetLoading(false);
      }
      if (compareTarget?.id === revision.id) {
        setCompareTargetId(null);
        setCompareTarget(null);
        setCompareTargetLoading(false);
      }
      showNotice('已删除历史版本');
      await loadRevisions();
    } catch (err) {
      setActionError(toMessage(err));
    } finally {
      setDeletingRevisionId(null);
    }
  };

  // 创作助手：POST /api/books/[id]/assist，流式 text/plain 累加到末尾的助手消息。
  const handleAssistSend = async () => {
    const question = assistInput.trim();
    if (question === '' || assistRunning) return;
    setAssistInput('');
    setAssistError(null);
    setAssistRunning(true);
    setAssistMessages((prev) =>
      prev.concat([
        { role: 'user', content: question },
        { role: 'assistant', content: '' },
      ]),
    );
    // 按索引更新末尾的助手气泡：函数式 setState，避免闭包拿到旧的 messages。
    const appendToLastAssistant = (chunk: string) => {
      setAssistMessages((prev) => {
        const targetIndex = prev.length - 1;
        const target = prev[targetIndex];
        if (target === undefined || target.role !== 'assistant') return prev;
        return prev.map((message, index): AssistMessage =>
          index === targetIndex ? { role: 'assistant', content: message.content + chunk } : message,
        );
      });
    };
    try {
      const res = await fetch(`/api/books/${bookId}/assist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question, chapterId: selectedChapter?.id ?? null }),
      });
      if (!res.ok) throw new Error(await readErrorMessage(res));
      const reader = res.body?.getReader();
      if (reader !== undefined) {
        const decoder = new TextDecoder();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value === undefined) continue;
          const chunk = decoder.decode(value, { stream: true });
          if (chunk === '') continue;
          appendToLastAssistant(chunk);
        }
      }
    } catch (err) {
      setAssistError(toMessage(err));
      // 失败时移除末尾仍未产出内容的占位气泡
      setAssistMessages((prev) => {
        const last = prev[prev.length - 1];
        if (last !== undefined && last.role === 'assistant' && last.content === '') {
          return prev.slice(0, -1);
        }
        return prev;
      });
    } finally {
      setAssistRunning(false);
    }
  };

  // —— 窄屏工作台：面板切换（仅 ≤900px 生效，桌面端三栏始终全显示） ——
  type PanelKey = 'outline' | 'editor' | 'bible';
  interface EditorPrefs {
    fontSize: 14 | 16 | 18;
    lineHeight: 1.6 | 1.8 | 2;
    focusMode: boolean;
  }

  const EDITOR_PREFS_KEY = 'lingwen.editor.prefs';
  const DEFAULT_EDITOR_PREFS: EditorPrefs = { fontSize: 16, lineHeight: 1.8, focusMode: false };
  const FONT_SIZE_OPTIONS: Array<EditorPrefs['fontSize']> = [14, 16, 18];
  const LINE_HEIGHT_OPTIONS: Array<EditorPrefs['lineHeight']> = [1.6, 1.8, 2];
  const PANEL_TABS: Array<{ key: PanelKey; label: string }> = [
    { key: 'outline', label: '大纲' },
    { key: 'editor', label: '编辑' },
    { key: 'bible', label: '设定' },
  ];

  const [activePanel, setActivePanel] = useState<PanelKey>('editor');
  const [editorPrefs, setEditorPrefs] = useState<EditorPrefs>(DEFAULT_EDITOR_PREFS);

  // 在 useEffect 中读取 localStorage：首屏渲染默认排版，避免 SSR 与客户端水合不一致。
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(EDITOR_PREFS_KEY);
      if (raw === null) return;
      const parsed: unknown = JSON.parse(raw);
      if (parsed === null || typeof parsed !== 'object') return;
      const source = parsed as Record<string, unknown>;
      const fontSize = source.fontSize;
      const lineHeight = source.lineHeight;
      const focusMode = source.focusMode;
      setEditorPrefs({
        fontSize:
          fontSize === 14 || fontSize === 16 || fontSize === 18
            ? fontSize
            : DEFAULT_EDITOR_PREFS.fontSize,
        lineHeight:
          lineHeight === 1.6 || lineHeight === 1.8 || lineHeight === 2
            ? lineHeight
            : DEFAULT_EDITOR_PREFS.lineHeight,
        focusMode: typeof focusMode === 'boolean' ? focusMode : DEFAULT_EDITOR_PREFS.focusMode,
      });
    } catch {
      // 读取失败（隐私模式 / 脏数据）时退回默认排版，不影响编辑。
    }
  }, []);

  // 更新排版偏好并同步写入 localStorage（key 固定为 lingwen.editor.prefs）。
  const updateEditorPrefs = useCallback((patch: Partial<EditorPrefs>): void => {
    setEditorPrefs((prev) => {
      const next: EditorPrefs = { ...prev, ...patch };
      try {
        window.localStorage.setItem(EDITOR_PREFS_KEY, JSON.stringify(next));
      } catch {
        // 忽略写入失败。
      }
      return next;
    });
  }, []);

  // 面板显隐类：panel-hidden 只在 @media (max-width:900px) 中生效，桌面端三栏照常全显示。
  function panelClassName(key: PanelKey): string {
    return activePanel === key ? 'panel-visible' : 'panel-hidden';
  }

  // 全局命令面板：显隐、搜索词、选中项索引、搜索框 ref（⌘/Ctrl+K 开关，Esc 关闭）。
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState('');
  const [paletteIndex, setPaletteIndex] = useState(0);
  const paletteInputRef = useRef<HTMLInputElement | null>(null);
  const router = useRouter();

  /** 命令项：label 展示；keywords 参与过滤；run 一律复用页面已有处理函数（不新增请求）。 */
  type PaletteCommand = {
    id: string;
    label: string;
    keywords: string;
    disabled: boolean;
    run: () => void;
  };

  // 无选中章节时，依赖章节的命令统一置灰。
  const paletteHasChapter = selectedChapter !== null;
  // 有选区时润色只针对选中文本，否则整章（决策文案给命令项标题用）。
  const palettePolishLabel = selectionCount > 0 ? '润色（仅选中）' : '润色（全文）';

  // 命令面板里用到的处理函数多为「非 useCallback 的普通闭包」（每渲染一个新身份），
  // 全部塞进同一个 ref，每次渲染刷新，useMemo 只依赖这个稳定 ref，避免每渲染重算命令数组。
  const paletteHandlersRef = useRef({
    createChapter: handleCreateChapter,
    saveChapter,
    review: handleReview,
    startPolish: handleStartPolish,
    openReader: handleOpenReader,
    openBookSettings,
    cancelBookSettings,
  });
  paletteHandlersRef.current = {
    createChapter: handleCreateChapter,
    saveChapter,
    review: handleReview,
    startPolish: handleStartPolish,
    openReader: handleOpenReader,
    openBookSettings,
    cancelBookSettings,
  };

  const paletteCommands = useMemo<PaletteCommand[]>(() => {
    const noChapter = !paletteHasChapter;
    // 通过 ref 读取最新处理函数，命令数组只依赖下面这些真正影响内容的稳定值。
    const handlers = paletteHandlersRef.current;
    return [
      {
        id: 'create-chapter',
        label: '新建章节',
        keywords: '新建 章节 添加 create new chapter',
        disabled: false,
        run: () => {
          void handlers.createChapter();
        },
      },
      {
        id: 'save-chapter',
        label: '保存当前章',
        keywords: '保存 chapter save 存档',
        disabled: noChapter,
        run: () => {
          void handlers.saveChapter();
        },
      },
      {
        id: 'revisions',
        label: '历史版本',
        keywords: '历史 版本 快照 revision history',
        disabled: noChapter,
        run: () => {
          setShowRevisions(true);
        },
      },
      {
        id: 'review',
        label: 'AI 检查',
        keywords: 'ai 检查 审阅 review 质检',
        disabled: noChapter,
        run: () => {
          void handlers.review();
        },
      },
      {
        id: 'polish',
        label: palettePolishLabel,
        keywords: '润色 优化 polish 改写',
        disabled: noChapter,
        run: () => {
          void handlers.startPolish();
        },
      },
      {
        id: 'export-chapter',
        label: '导出本章',
        keywords: '导出 章节 下载 export chapter markdown',
        disabled: noChapter,
        run: () => {
          if (selectedChapter === null) return;
          window.location.href = `/api/chapters/${selectedChapter.id}/export?format=md`;
        },
      },
      {
        id: 'export-book-json',
        label: '导出作品 JSON',
        keywords: '导出 作品 json 备份 export book',
        disabled: false,
        run: () => {
          window.location.href = `/api/books/${bookId}/export/json`;
        },
      },
      {
        id: 'reader',
        label: '阅读模式',
        keywords: '阅读 reader 只读 全屏',
        disabled: noChapter,
        run: () => {
          handlers.openReader();
        },
      },
      {
        id: 'focus-mode',
        label: editorPrefs.focusMode ? '专注模式：关闭' : '专注模式：开启',
        keywords: '专注 focus 排版 模式',
        disabled: false,
        run: () => {
          updateEditorPrefs({ focusMode: !editorPrefs.focusMode });
        },
      },
      {
        id: 'book-settings',
        label: '书籍设置',
        keywords: '设置 书籍 settings 书名 简介',
        disabled: false,
        run: () => {
          if (settingsOpen) {
            handlers.cancelBookSettings();
            return;
          }
          handlers.openBookSettings();
        },
      },
      {
        id: 'stats',
        label: '写作统计页',
        keywords: '统计 写作 stats 数据',
        disabled: false,
        run: () => {
          router.push('/stats');
        },
      },
      {
        id: 'back-to-shelf',
        label: '返回书架',
        keywords: '返回 书架 列表 home shelf',
        disabled: false,
        run: () => {
          router.push('/');
        },
      },
    ];
  }, [
    // 只保留真正影响命令内容/置灰状态的稳定值；处理函数统一走 paletteHandlersRef，不再作为依赖。
    // 依赖数组收敛后，输入搜索词不会导致整份命令数组重新构建。
    bookId,
    editorPrefs.focusMode,
    paletteHasChapter,
    palettePolishLabel,
    router,
    selectedChapter,
    settingsOpen,
    updateEditorPrefs,
  ]);

  // 按名称 / 关键词实时过滤命令。
  const paletteFiltered = useMemo<PaletteCommand[]>(() => {
    const keyword = paletteQuery.trim().toLowerCase();
    if (keyword === '') return paletteCommands;
    return paletteCommands.filter((item) =>
      `${item.label} ${item.keywords}`.toLowerCase().includes(keyword),
    );
  }, [paletteCommands, paletteQuery]);

  const openPalette = () => {
    setPaletteQuery('');
    setPaletteIndex(0);
    setPaletteOpen(true);
  };

  const closePalette = () => {
    setPaletteOpen(false);
  };

  /** 执行命令：先关浮层再跑处理函数，避免遮罩挡住后续交互；置灰项直接忽略。 */
  const runPaletteCommand = (command: PaletteCommand): void => {
    if (command.disabled) return;
    setPaletteOpen(false);
    command.run();
  };

  /** 命令面板键位：Esc 关闭、↑↓ 移动选中项（不越界）、Enter 执行选中项。 */
  const handlePaletteKey = (key: string): void => {
    if (key === 'Escape') {
      setPaletteOpen(false);
      return;
    }
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      if (paletteFiltered.length === 0) return;
      const step = key === 'ArrowDown' ? 1 : -1;
      setPaletteIndex((prev) => Math.min(Math.max(prev + step, 0), paletteFiltered.length - 1));
      return;
    }
    if (key === 'Enter') {
      const command = paletteFiltered[paletteIndex];
      if (command !== undefined) runPaletteCommand(command);
    }
  };

  /** Cmd/Ctrl + K 打开 / 关闭命令面板；面板打开时 Esc 也关闭（不影响既有 ⌘S 保存、阅读模式 Esc）。 */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (paletteOpen) {
          closePalette();
          return;
        }
        openPalette();
        return;
      }
      if (event.key === 'Escape' && paletteOpen) {
        event.preventDefault();
        closePalette();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [paletteOpen]);

  // 打开后把焦点放到搜索框。
  useEffect(() => {
    if (!paletteOpen) return undefined;
    paletteInputRef.current?.focus();
    return undefined;
  }, [paletteOpen]);

  // 仅当面板打开或搜索词变化时，把选中项重置为第一个可执行项（没有可执行项时归零）。
  // 注意：依赖里不能放 paletteFiltered —— 它每次渲染都可能是新数组，会让 ↑↓ 刚设置的索引被立刻覆盖。
  useEffect(() => {
    if (!paletteOpen) return undefined;
    const firstEnabled = paletteFiltered.findIndex((item) => !item.disabled);
    setPaletteIndex(firstEnabled >= 0 ? firstEnabled : 0);
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paletteOpen, paletteQuery]);

  if (loadError !== null) {
    return (
      <div className="workspace">
        <div className="toolbar">
          <Link href="/">我的书架</Link>
        </div>
        <div className="panel">
          <div className="issue-error">{loadError}</div>
          <div className="toolbar" style={{ marginTop: '0.75rem', justifyContent: 'flex-start' }}>
            <button
              type="button"
              className="btn"
              onClick={() => setReloadKey((key) => key + 1)}
            >
              重试
            </button>
            <Link className="btn btn-ghost" href="/">
              返回书架
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="workspace">
        <div className="panel">
          <p className="muted">加载中…</p>
        </div>
      </div>
    );
  }

  return (
    <div className="workspace">
      {notice !== null ? <div className="notice">{notice}</div> : null}
      <div className="toolbar">
        <div className="stack" style={{ gap: '0.35rem' }}>
          <Link href="/">我的书架</Link>
          <h1 className="page-title">{book === null ? '书籍' : book.title}</h1>
        </div>
        <div className="toolbar-actions">
          <button
            type="button"
            className="btn btn-ghost"
            aria-expanded={paletteOpen}
            title="命令面板（⌘/Ctrl + K）"
            onClick={() => {
              openPalette();
            }}
          >
            命令
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              void handleCheck();
            }}
            disabled={checking}
          >
            {checking ? '检查中…' : '开始检查'}
          </button>
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              maxWidth: '100%',
              boxSizing: 'border-box',
              fontSize: 13,
            }}
          >
            <input
              type="checkbox"
              checked={includeOutline}
              onChange={(event) => {
                setIncludeOutline(event.target.checked);
              }}
            />
            含大纲附录
          </label>
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              maxWidth: '100%',
              boxSizing: 'border-box',
              fontSize: 13,
            }}
          >
            <input
              type="checkbox"
              checked={includeBible}
              onChange={(event) => {
                setIncludeBible(event.target.checked);
              }}
            />
            含设定集附录
          </label>
          <a
            className="btn btn-ghost"
            href={`/api/books/${bookId}/export?format=md${exportAppendixQuery}`}
            target="_blank"
            rel="noreferrer"
          >
            导出 MD
          </a>
          <a
            className="btn btn-ghost"
            href={`/api/books/${bookId}/export?format=txt${exportAppendixQuery}`}
            target="_blank"
            rel="noreferrer"
          >
            导出 TXT
          </a>
          <a
            className="btn btn-ghost"
            href={`/api/books/${bookId}/export?format=docx${exportAppendixQuery}`}
            target="_blank"
            rel="noreferrer"
          >
            导出 Word
          </a>
          <a
            className="btn btn-ghost"
            href={`/api/books/${bookId}/export?format=epub${exportAppendixQuery}`}
            target="_blank"
            rel="noreferrer"
          >
            导出 EPUB
          </a>
          <a
            className="btn btn-ghost"
            href={`/api/books/${bookId}/export/bundle?format=zip${exportAppendixQuery}`}
            target="_blank"
            rel="noreferrer"
            title="导出整本书为多文件 Markdown 包（ZIP：README 索引 + 每章独立 .md，含所选附录）"
          >
            导出 MD 包（ZIP）
          </a>
          <a className="btn btn-ghost" href={`/api/books/${bookId}/export/json`} download>
            导出 JSON
          </a>
          <button
            type="button"
            className="btn btn-ghost"
            title="导出整本书为 Markdown，文件名由服务端给出（含书名）"
            onClick={() => {
              // 直接触发浏览器下载；Content-Disposition 由服务端设置，文件名含书名。
              window.location.href = `/api/books/${bookId}/export?format=md${exportAppendixQuery}`;
            }}
          >
            导出整书
          </button>
          <Link className="btn btn-ghost" href={`/books/${bookId}/find-replace`}>
            查找替换
          </Link>
          <button
            type="button"
            className="btn btn-ghost"
            aria-expanded={settingsOpen}
            onClick={() => {
              if (settingsOpen) {
                cancelBookSettings();
                return;
              }
              openBookSettings();
            }}
          >
            书籍设置
          </button>
          <span className="badge">{book?.genre ?? '未分类'}</span>
        </div>
      </div>

      {actionError !== null ? <div className="issue-error">{actionError}</div> : null}

      {/* 全局命令面板：半透明遮罩 + 浮层，点击遮罩关闭，点击面板本体不关闭。 */}
      {paletteOpen ? (
        <div
          className="palette-overlay"
          role="presentation"
          onClick={() => {
            closePalette();
          }}
        >
          <div
            className="palette"
            role="dialog"
            aria-modal="true"
            aria-label="命令面板"
            onClick={(event) => {
              // 面板本体上的点击不再冒泡到遮罩，避免误关。
              event.stopPropagation();
            }}
            onKeyDown={(event) => {
              // 面板内按键不冒泡到编辑器 / 全局快捷键。
              event.stopPropagation();
              if (
                event.key === 'Escape' ||
                event.key === 'ArrowDown' ||
                event.key === 'ArrowUp' ||
                event.key === 'Enter'
              ) {
                event.preventDefault();
              }
              handlePaletteKey(event.key);
            }}
          >
            <input
              ref={paletteInputRef}
              className="palette-search"
              type="text"
              value={paletteQuery}
              aria-label="搜索命令"
              placeholder="搜索命令…（↑↓ 选择，Enter 执行，Esc 关闭）"
              onChange={(event) => {
                setPaletteQuery(event.target.value);
              }}
              onKeyDown={(event) => {
                // 搜索框内按键全部就地处理，不冒泡触发编辑器 / 全局快捷键。
                event.stopPropagation();
                if (
                  event.key === 'Escape' ||
                  event.key === 'ArrowDown' ||
                  event.key === 'ArrowUp' ||
                  event.key === 'Enter'
                ) {
                  event.preventDefault();
                }
                handlePaletteKey(event.key);
              }}
            />
            {paletteFiltered.length === 0 ? (
              <p className="palette-empty">未找到命令</p>
            ) : (
              <ul className="palette-list" role="listbox" aria-label="命令列表">
                {paletteFiltered.map((command, index) => (
                  <li key={command.id}>
                    <button
                      type="button"
                      role="option"
                      aria-selected={index === paletteIndex}
                      className={index === paletteIndex ? 'palette-item active' : 'palette-item'}
                      disabled={command.disabled}
                      onMouseDown={(event) => {
                        // 鼠标点击不抢走搜索框焦点，Enter 始终作用于选中项。
                        event.preventDefault();
                      }}
                      onMouseEnter={() => {
                        setPaletteIndex(index);
                      }}
                      onClick={() => {
                        runPaletteCommand(command);
                      }}
                    >
                      {command.label}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}

      {settingsOpen ? (
        <div className="panel stack">
          <h2>书籍设置</h2>
          <div className="field">
            <label htmlFor="book-title">书名</label>
            <input
              id="book-title"
              className="input"
              value={bookTitle}
              onChange={(event) => setBookTitle(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="book-genre">题材</label>
            <input
              id="book-genre"
              className="input"
              value={bookGenre}
              onChange={(event) => setBookGenre(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="book-summary">简介</label>
            <textarea
              id="book-summary"
              className="textarea"
              rows={4}
              value={bookSummary}
              onChange={(event) => setBookSummary(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="book-style">风格</label>
            <textarea
              id="book-style"
              className="textarea"
              rows={3}
              value={bookStyle}
              onChange={(event) => setBookStyle(event.target.value)}
            />
          </div>
          <div className="toolbar">
            <button
              type="button"
              className="btn"
              onClick={() => {
                void saveBookSettings();
              }}
              disabled={savingSettings}
            >
              {savingSettings ? '保存中…' : '保存'}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={cancelBookSettings}
              disabled={savingSettings}
            >
              取消
            </button>
          </div>
        </div>
      ) : null}

      <div className="panel-switch" role="tablist" aria-label="工作台面板切换">
        {PANEL_TABS.map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={activePanel === tab.key}
            className={activePanel === tab.key ? 'seg-btn active' : 'seg-btn'}
            onClick={() => setActivePanel(tab.key)}
          >
            {tab.label}
          </button>
        ))}
        {editorPrefs.focusMode ? (
          <button
            type="button"
            className="seg-btn active"
            onClick={() => updateEditorPrefs({ focusMode: false })}
          >
            退出专注
          </button>
        ) : null}
      </div>

      <div className={editorPrefs.focusMode ? 'workspace-grid focus-mode' : 'workspace-grid'}>
        <div
          className={`panel stack workspace-column ${panelClassName('outline')}${
            editorPrefs.focusMode ? ' panel-focus-hidden' : ''
          }`}
        >
          <h2>大纲</h2>
          <div className="outline-item stack">
            <div className="outline-row">
              <div className="outline-main">一键续写接下来</div>
              <div className="outline-actions">
                <input
                  type="number"
                  className="input"
                  style={{ maxWidth: '80px' }}
                  min={1}
                  max={5}
                  step={1}
                  aria-label="一键续写的章节数（1-5）"
                  value={batchCount}
                  disabled={batchRunning}
                  onChange={(event) => setBatchCount(event.target.value)}
                />
                <span className="muted">章</span>
                {batchRunning ? (
                  <button type="button" className="btn btn-ghost" onClick={handleCancelBatch}>
                    取消
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      void handleGenerateBatch();
                    }}
                  >
                    开始续写
                  </button>
                )}
              </div>
            </div>
            {batchRunning ? (
              <p className="muted">
                {batchProgress === null || batchProgress.title === ''
                  ? '续写中…'
                  : `正在续写：${batchProgress.title}（已生成约 ${batchProgress.chars} 字）`}
              </p>
            ) : null}
            {batchError !== null ? <p className="muted">续写出错：{batchError}</p> : null}
          </div>
          {outlineRows.length > 0 ? (
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 8,
                alignItems: 'center',
                minWidth: 0,
                maxWidth: '100%',
              }}
            >
              <input
                className="input"
                type="search"
                aria-label="搜索大纲"
                placeholder="搜索标题 / 摘要"
                value={outlineQuery}
                onChange={(e) => setOutlineQuery(e.target.value)}
                style={{ flex: '1 1 160px', minWidth: 0, maxWidth: '100%', boxSizing: 'border-box' }}
              />
              <select
                className="input"
                aria-label="按层级筛选大纲"
                value={outlineFilterLevel}
                onChange={(e) => setOutlineFilterLevel(e.target.value)}
                style={{ flex: '0 1 150px', minWidth: 0, maxWidth: '100%', boxSizing: 'border-box' }}
              >
                <option value="">全部层级</option>
                <optgroup label="指定层级">
                  {outlineLevelOptions.map((seq) => (
                    <option key={`exact-${seq}`} value={String(seq)}>
                      {`第 ${seq} 条`}
                    </option>
                  ))}
                </optgroup>
                {outlineLevelOptions.some((seq) => seq > 1) ? (
                  <optgroup label="最小层级（阈值）">
                    {outlineLevelOptions
                      .filter((seq) => seq > 1)
                      .map((seq) => (
                        <option key={`min-${seq}`} value={`>=${seq}`}>
                          {`第 ${seq} 条及之后`}
                        </option>
                      ))}
                  </optgroup>
                ) : null}
              </select>
              <span className="muted" style={{ fontSize: 13 }}>
                {`显示 ${filteredOutlineRows.length} / ${outlineRows.length} 条`}
              </span>
              {outlineEditingPinned ? (
                <span className="muted" style={{ fontSize: 13 }}>
                  正在编辑的条目始终展示
                </span>
              ) : null}
            </div>
          ) : null}
          {outlineRows.length === 0 ? (
            <p className="empty">还没有大纲</p>
          ) : filteredOutlineRows.length === 0 ? (
            <div className="stack">
              <p className="empty">
                {`无匹配大纲：没有找到符合当前筛选条件的大纲条目（共 ${outlineRows.length} 条）`}
              </p>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setOutlineQuery('');
                  setOutlineFilterLevel('');
                }}
              >
                清空筛选
              </button>
            </div>
          ) : (
            <div className="stack">
              {filteredOutlineRows.map((row) => (
                <div className="outline-item" key={row.key}>
                  <div className="toolbar" style={{ justifyContent: 'flex-start' }}>
                    <input
                      type="checkbox"
                      aria-label={`选择大纲 ${row.title === '' ? UNTITLED : row.title}`}
                      title={
                        row.id === null
                          ? '未落库的大纲不能批量建章'
                          : builtOutlineIdSet.has(row.id)
                            ? '该大纲已建章'
                            : '勾选后可批量建章'
                      }
                      checked={row.id !== null && selectedOutlineIds.has(row.id)}
                      disabled={row.id === null || builtOutlineIdSet.has(row.id) || batchBusy}
                      onChange={() => toggleOutlineSelected(row.id)}
                    />
                    <span className="muted">
                      {row.id === null
                        ? '未保存'
                        : builtOutlineIdSet.has(row.id)
                          ? '已建章'
                          : '选择'}
                    </span>
                  </div>
                  <div className="outline-row">
                    <div className="outline-main">
                      {seqLabel(row.seq)}. {row.title === '' ? UNTITLED : row.title}
                    </div>
                    <div className="outline-actions">
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() => handleStartEditOutline(row)}
                        disabled={savingOutlines || outlineBusyKey !== null}
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() => {
                          // 已落库行：确认后仅从本地列表移除，点「保存大纲」时才真正落库；
                          // 后端会解除已建章节的大纲关联，正文保留。
                          if (row.id !== null) {
                            const label = row.title === '' ? UNTITLED : row.title;
                            const ok = window.confirm(
                              `确定删除大纲「${label}」吗？点击「保存大纲」后生效；已建章节会解除大纲关联，正文保留。`,
                            );
                            if (!ok) return;
                          }
                          // 草稿行直接移除，不弹确认；剩余行 seq 重排为 1..N。
                          setOutlineRows((prev) =>
                            prev
                              .filter((item) => item.key !== row.key)
                              .map((item, index) => ({ ...item, seq: index + 1 })),
                          );
                          // 正在编辑该行则退出编辑态并清空草稿。
                          if (editingOutlineKey === row.key) {
                            setEditingOutlineKey(null);
                            setDraftOutlineTitle('');
                            setDraftOutlineSummary('');
                          }
                        }}
                        disabled={savingOutlines || outlineBusyKey !== null}
                      >
                        删除
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          void handleCreateChapterFromOutline(row);
                        }}
                        disabled={outlineBusyKey !== null || savingOutlines}
                      >
                        {outlineBusyKey === row.key ? '建章中…' : '据此建章'}
                      </button>
                    </div>
                  </div>
                  {row.summary !== '' ? <p className="muted">{row.summary}</p> : null}
                  {editingOutlineKey === row.key ? (
                    <div className="outline-editor stack">
                      <div className="field">
                        <label htmlFor={`outline-title-${row.key}`}>标题</label>
                        <input
                          id={`outline-title-${row.key}`}
                          className="input"
                          value={draftOutlineTitle}
                          placeholder={UNTITLED}
                          onChange={(event) => setDraftOutlineTitle(event.target.value)}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor={`outline-summary-${row.key}`}>摘要</label>
                        <textarea
                          id={`outline-summary-${row.key}`}
                          className="textarea"
                          rows={3}
                          value={draftOutlineSummary}
                          onChange={(event) => setDraftOutlineSummary(event.target.value)}
                        />
                      </div>
                      <label
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          minWidth: 0,
                          flexWrap: 'wrap',
                        }}
                        title={
                          row.id === null
                            ? '未落库的新增大纲还没有章节，暂不能同步标题'
                            : '把新标题同步到已建章节'
                        }
                      >
                        <input
                          type="checkbox"
                          checked={syncChapterTitles && row.id !== null}
                          disabled={row.id === null || savingOutlines}
                          onChange={(event) => setSyncChapterTitles(event.target.checked)}
                        />
                        <span style={{ minWidth: 0 }}>同时更新已建章节的标题</span>
                      </label>
                      <div className="toolbar" style={{ justifyContent: 'flex-start' }}>
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() => {
                            void handleSaveOutlines();
                          }}
                          disabled={savingOutlines}
                        >
                          {savingOutlines ? '保存中…' : '保存'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          onClick={handleCancelEditOutline}
                          disabled={savingOutlines}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          )}
          <button
            type="button"
            className="btn btn-ghost"
            onClick={handleAddOutlineDraft}
            disabled={savingOutlines}
          >
            新建大纲条目
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              void handleGenerateOutline();
            }}
            disabled={generating}
          >
            {generating ? '生成中…' : 'AI 生成大纲'}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              void handleBatchCreateFromOutline();
            }}
            disabled={selectedOutlineIds.size === 0 || batchBusy || batchRunning}
          >
            {batchBusy ? '处理中…' : `批量建章（已选 ${selectedOutlineIds.size}）`}
          </button>

          <h2>章节</h2>
          <div className="toolbar" style={{ justifyContent: 'flex-start' }}>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={toggleSelectAllChapters}
              disabled={chapters.length === 0 || batchBusy}
            >
              {allChaptersSelected
                ? `取消全选（已选 ${selectedChapterIds.size}）`
                : `全选（已选 ${selectedChapterIds.size}）`}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                void handleBatchDeleteChapters();
              }}
              disabled={selectedChapterIds.size === 0 || batchBusy || batchRunning}
            >
              {batchBusy ? '处理中…' : `批量删除（已选 ${selectedChapterIds.size}）`}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                void handleBatchSetVolume();
              }}
              disabled={selectedChapterIds.size === 0 || batchBusy || batchRunning}
            >
              {batchBusy ? '处理中…' : `批量设卷（已选 ${selectedChapterIds.size}）`}
            </button>
            <button
              type="button"
              className={onlyUnfinished ? 'btn' : 'btn btn-ghost'}
              aria-pressed={onlyUnfinished}
              onClick={() => setOnlyUnfinished((prev) => !prev)}
              title="只显示尚未定稿的章节"
            >
              只看未定稿
            </button>
          </div>
          {chapters.length === 0 ? null : (
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 8,
                alignItems: 'center',
                minWidth: 0,
                maxWidth: '100%',
              }}
            >
              <input
                className="input"
                type="search"
                aria-label="筛选章节标题或卷名"
                placeholder="搜索章节标题 / 卷名"
                value={chapterQuery}
                onChange={(e) => setChapterQuery(e.target.value)}
                style={{ flex: '1 1 140px', minWidth: 0, maxWidth: '100%', boxSizing: 'border-box' }}
              />
              <span className="muted" style={{ fontSize: 13 }}>
                {`显示 ${visibleChapters.length} / ${chapters.length} 章`}
              </span>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setChapterQuery('');
                  setOnlyUnfinished(false);
                }}
                disabled={!chapterFilterActive}
                title="清空关键词并取消只看未定稿"
              >
                清除筛选
              </button>
            </div>
          )}
          {chapters.length === 0 ? (
            <p className="empty">还没有章节</p>
          ) : visibleChapters.length === 0 ? (
            <div className="stack">
              <p className="empty">
                {onlyUnfinished && chapterQuery.trim() !== ''
                  ? `无匹配章节：没有找到标题 / 卷名含「${chapterQuery.trim()}」且未定稿的章节（共 ${chapters.length} 章）`
                  : onlyUnfinished
                    ? `无匹配章节：所有章节均已定稿（共 ${chapters.length} 章）`
                    : `无匹配章节：没有找到标题 / 卷名含「${chapterQuery.trim()}」的章节（共 ${chapters.length} 章）`}
              </p>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setChapterQuery('');
                  setOnlyUnfinished(false);
                }}
              >
                清除筛选
              </button>
            </div>
          ) : (
            <ul className="list-clean stack">
              {visibleVolumeGroups.map((group) => (
                <Fragment key={group.volume === '' ? '__ungrouped__' : `volume-${group.volume}`}>
                  <li className="volume-heading">
                    <span>
                      {group.label}
                      {/* 卷级统计：该卷章节数 + 字数之和（null 按 0）。 */}
                      <span className="volume-stat">{formatVolumeStat(group)}</span>
                    </span>
                    {group.volume === '' ? null : (
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon"
                        aria-label={`重命名卷 ${group.volume}`}
                        title="重命名本卷"
                        disabled={batchBusy}
                        onClick={(event) => {
                          event.stopPropagation();
                          void handleRenameVolume(group.volume);
                        }}
                      >
                        改名
                      </button>
                    )}
                  </li>
                  {group.chapters.map((item) => {
                    const index = visibleChapterIndex.get(item.id) ?? 0;
                    return (
                <li key={item.id}>
                  <div
                    className={
                      item.id === selectedId ? 'chapter-item active' : 'chapter-item'
                    }
                    role="button"
                    tabIndex={0}
                    onClick={() => handleSelectChapter(item.id)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        handleSelectChapter(item.id);
                      }
                    }}
                  >
                    <input
                      type="checkbox"
                      aria-label={`选择章节 ${item.title}`}
                      title="勾选后可批量删除"
                      checked={selectedChapterIds.has(item.id)}
                      disabled={batchBusy}
                      onClick={(event) => event.stopPropagation()}
                      onChange={() => toggleChapterSelected(item.id)}
                    />
                    <div>
                      {seqLabel(item.seq)}. {item.title}
                    </div>
                    <p className="muted">
                      字数 {item.wordCount ?? 0}
                      {item.summary === null || item.summary === '' ? (
                        <span className="badge" style={{ marginLeft: 6, fontSize: 12 }}>
                          无摘要
                        </span>
                      ) : null}
                    </p>
                    {/* 状态徽章：点击在 定稿/草稿 间切换；stopPropagation 避免触发切换章节。 */}
                    <button
                      type="button"
                      className="badge"
                      aria-label={`章节状态：${item.status === 'final' ? '定稿' : '草稿'}，点击切换`}
                      title="点击切换 定稿 / 草稿"
                      onClick={(event) => {
                        event.stopPropagation();
                        const next = item.status === 'final' ? 'draft' : 'final';
                        void (async () => {
                          try {
                            const res = await fetch(`/api/chapters/${item.id}`, {
                              method: 'PATCH',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ status: next }),
                            });
                            if (!res.ok) throw new Error(await readErrorMessage(res));
                            // 就地替换该章 status；selectedChapter 由 chapters 派生，当前章节状态随之同步。
                            setChapters((prev) =>
                              prev.map((chapter) =>
                                chapter.id === item.id ? { ...chapter, status: next } : chapter,
                              ),
                            );
                            showNotice(next === 'final' ? '已标记为定稿' : '已标记为草稿');
                          } catch (err) {
                            showNotice(`状态切换失败：${toMessage(err)}`);
                          }
                        })();
                      }}
                    >
                      {item.status === 'final' ? '定稿' : '草稿'}
                    </button>
                    <div className="chapter-actions">
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon"
                        aria-label={`上移 ${item.title}`}
                        title="上移"
                        disabled={index === 0 || orderBusy}
                        onClick={(event) => {
                          event.stopPropagation();
                          void handleMoveChapter(item.id, -1);
                        }}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon"
                        aria-label={`下移 ${item.title}`}
                        title="下移"
                        disabled={index === visibleChapters.length - 1 || orderBusy}
                        onClick={(event) => {
                          event.stopPropagation();
                          void handleMoveChapter(item.id, 1);
                        }}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon"
                        aria-label={`删除 ${item.title}`}
                        title="删除"
                        disabled={orderBusy}
                        onClick={(event) => {
                          event.stopPropagation();
                          void handleDeleteChapter(item.id, item.title);
                        }}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                </li>
                    );
                  })}
                </Fragment>
              ))}
            </ul>
          )}
          <button
            type="button"
            className="btn"
            onClick={() => {
              void handleCreateChapter();
            }}
            disabled={creating}
          >
            {creating ? '创建中…' : '新建章节'}
          </button>
        </div>

        <div
          className={`panel stack workspace-column ${
            editorPrefs.focusMode ? 'panel-focus-visible' : panelClassName('editor')
          }`}
        >
          {/* 编辑器区域最顶部：最近一次保存成功的只读小字（未保存过时不显示「最后保存」前缀）。 */}
          <p className="text-xs text-gray-500" aria-live="polite">
            {lastSavedAt === null ? '尚未保存' : `最后保存：${lastSavedAt}`}
          </p>
          <div className="editor-prefs" role="group" aria-label="排版">
            <div className="editor-prefs-row">
              <span className="editor-prefs-label">字号</span>
              <div className="segmented">
                {FONT_SIZE_OPTIONS.map((size) => (
                  <button
                    key={size}
                    type="button"
                    className={editorPrefs.fontSize === size ? 'seg-btn active' : 'seg-btn'}
                    aria-pressed={editorPrefs.fontSize === size}
                    onClick={() => updateEditorPrefs({ fontSize: size })}
                  >
                    {size}px
                  </button>
                ))}
              </div>
            </div>
            <div className="editor-prefs-row">
              <span className="editor-prefs-label">行距</span>
              <div className="segmented">
                {LINE_HEIGHT_OPTIONS.map((option) => (
                  <button
                    key={option}
                    type="button"
                    className={editorPrefs.lineHeight === option ? 'seg-btn active' : 'seg-btn'}
                    aria-pressed={editorPrefs.lineHeight === option}
                    onClick={() => updateEditorPrefs({ lineHeight: option })}
                  >
                    {option.toFixed(1)}
                  </button>
                ))}
              </div>
            </div>
            <div className="editor-prefs-row">
              <span className="editor-prefs-label">专注</span>
              <button
                type="button"
                className={editorPrefs.focusMode ? 'seg-btn active' : 'seg-btn'}
                aria-pressed={editorPrefs.focusMode}
                onClick={() => updateEditorPrefs({ focusMode: !editorPrefs.focusMode })}
              >
                {editorPrefs.focusMode ? '专注模式：开（点击退出）' : '专注模式：关'}
              </button>
            </div>
            <div className="editor-prefs-row">
              <span className="editor-prefs-label">视图</span>
              <div className="segmented" role="group" aria-label="编辑器视图">
                <button
                  type="button"
                  className={editorViewMode === 'edit' ? 'seg-btn active' : 'seg-btn'}
                  aria-pressed={editorViewMode === 'edit'}
                  onClick={() => setEditorViewMode('edit')}
                >
                  编辑
                </button>
                <button
                  type="button"
                  className={editorViewMode === 'preview' ? 'seg-btn active' : 'seg-btn'}
                  aria-pressed={editorViewMode === 'preview'}
                  onClick={() => setEditorViewMode('preview')}
                >
                  预览
                </button>
                <button
                  type="button"
                  className={editorViewMode === 'split' ? 'seg-btn active' : 'seg-btn'}
                  aria-pressed={editorViewMode === 'split'}
                  onClick={() => setEditorViewMode('split')}
                >
                  分栏
                </button>
              </div>
            </div>
          </div>
          {selectedChapter === null ? (
            <p className="empty">从左侧选择或新建章节</p>
          ) : (
            <>
              <div className="field">
                <label htmlFor="chapter-title">章节标题</label>
                <input
                  id="chapter-title"
                  className="input"
                  value={editTitle}
                  onChange={(event) => setEditTitle(event.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="chapter-volume">所属卷</label>
                <input
                  id="chapter-volume"
                  className="input"
                  value={editVolume}
                  placeholder="可留空，例如 第一卷"
                  onChange={(event) => setEditVolume(event.target.value)}
                />
              </div>
              <div
                className={
                  editorViewMode === 'split' ? 'editor-body editor-body-split' : 'editor-body'
                }
              >
                {editorViewMode !== 'preview' ? (
                  <textarea
                    className="textarea editor-textarea"
                    rows={18}
                    style={{
                      fontSize: `${editorPrefs.fontSize}px`,
                      lineHeight: editorPrefs.lineHeight,
                    }}
                    ref={editorTextareaRef}
                    value={editContent}
                    onChange={(event) => {
                      setEditContent(event.target.value);
                      setSaveState('unsaved');
                      // 受控 textarea：onChange 后立刻读一次 selection，避免选区字数滞后。
                      syncSelectionCount(event.currentTarget);
                    }}
                    onSelect={(event) => syncSelectionCount(event.currentTarget)}
                    onKeyUp={(event) => syncSelectionCount(event.currentTarget)}
                    onMouseUp={(event) => syncSelectionCount(event.currentTarget)}
                    aria-label="章节正文"
                  />
                ) : null}
                {editorViewMode !== 'edit' ? (
                  <div
                    className="markdown-preview-pane"
                    style={{
                      fontSize: `${editorPrefs.fontSize}px`,
                      lineHeight: editorPrefs.lineHeight,
                    }}
                    // 预览 HTML 由 renderMarkdownPreview 先转义用户文本再插入有限标签。
                    dangerouslySetInnerHTML={{ __html: markdownPreviewHtml }}
                    aria-label="Markdown 预览"
                  />
                ) : null}
              </div>
              <div className="toolbar">
                <span className="muted">字数 {charCount}</span>
                {/* 版本号：读 selectedChapter.version，缺省按 1。 */}
                <span className="muted">{`版本 v${selectedChapter.version ?? 1}`}</span>
                {/* 状态徽标：读 selectedChapter.status，final 显示「定稿」，其余按草稿展示。 */}
                <span className="badge">
                  {selectedChapter.status === 'final' ? '定稿' : '草稿'}
                </span>
                {autoSaveText !== null ? <span className="muted">{autoSaveText}</span> : null}
              </div>
              {autoSave.status === 'error' ? (
                <div className="issue-error">自动保存失败：{autoSave.message}</div>
              ) : null}
              <div className="toolbar" style={{ justifyContent: 'flex-start' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    void saveChapter();
                  }}
                  disabled={saving}
                >
                  {saving ? '保存中…' : '保存'}
                </button>
                {/* 导出本章：仅选中章节时渲染（处于 selectedChapter !== null 分支内），点击直接下载 `# <章节标题>` 开头的 Markdown。 */}
                <button
                  type="button"
                  className="btn btn-ghost"
                  title="导出当前章节为 Markdown 文件（<章节标题>.md）"
                  onClick={() => {
                    window.location.href = `/api/chapters/${selectedChapter.id}/export?format=md`;
                  }}
                >
                  导出本章
                </button>
                {/* 阅读模式：全屏只读预览当前编辑器正文（含未保存改动）。 */}
                <button type="button" className="btn btn-ghost" onClick={handleOpenReader}>
                  阅读模式
                </button>
                {/* 复制正文：把编辑中的 editContent 写入系统剪贴板，结果用 showNotice 提示。 */}
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => {
                    void handleCopyContent();
                  }}
                >
                  复制正文
                </button>
              </div>
              <div className="stack">
                <div className="toolbar" style={{ justifyContent: 'flex-start' }}>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      void handleReview();
                    }}
                    disabled={!canReview || genRunning || reviewing}
                  >
                    {reviewing ? '检查中…' : 'AI 检查'}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      const next = !showRevisions;
                      setShowRevisions(next);
                      if (next) void loadRevisions();
                    }}
                    disabled={selectedId === null || revisionsLoading}
                  >
                    {showRevisions ? '收起历史版本' : '历史版本'}
                  </button>
                </div>
                {reviewing ? <p className="muted">检查中…</p> : null}
                {reviewError !== null ? <div className="issue-error">{reviewError}</div> : null}
                {hasReviewResult ? (
                  <>
                    {reviewSummary !== null && reviewSummary !== '' ? (
                      <p className="muted">{reviewSummary}</p>
                    ) : null}
                    {reviewIssues.length === 0 ? (
                      <p className="muted">未发现问题</p>
                    ) : (
                      reviewIssues.map((issue, index) => (
                        <div
                          className={issue.level === 'error' ? 'issue-error' : 'issue-warn'}
                          key={`review-${issue.level}-${index}`}
                        >
                          <p className="review-quote">「{issue.quote}」</p>
                          <p>{issue.suggestion}</p>
                        </div>
                      ))
                    )}
                  </>
                ) : null}
              </div>

              {showRevisions ? (
                <div className="panel stack">
                  <div className="toolbar" style={{ justifyContent: 'space-between' }}>
                    <h2 style={{ margin: 0 }}>历史版本</h2>
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        void loadRevisions();
                      }}
                      disabled={revisionsLoading}
                    >
                      {revisionsLoading ? '刷新中…' : '刷新'}
                    </button>
                  </div>
                  {revisions.length === 0 ? (
                    <p className="muted">{revisionsLoading ? '加载中…' : '暂无历史版本'}</p>
                  ) : (
                    <>
                      {/* 筛选条：备注关键词 + 来源，纯展示层过滤（不改数据、不影响预览/对比/恢复/删除/导出）。 */}
                      <div
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          gap: 8,
                          alignItems: 'center',
                          minWidth: 0,
                          maxWidth: '100%',
                        }}
                      >
                        <input
                          className="input"
                          type="search"
                          aria-label="按备注关键词筛选版本"
                          placeholder="搜索备注关键词"
                          value={revisionQuery}
                          onChange={(event) => setRevisionQuery(event.target.value)}
                          style={{
                            flex: '1 1 160px',
                            minWidth: 0,
                            maxWidth: '100%',
                            boxSizing: 'border-box',
                          }}
                        />
                        <select
                          className="input"
                          aria-label="按来源筛选版本"
                          value={revisionSourceFilter}
                          onChange={(event) => setRevisionSourceFilter(event.target.value)}
                          style={{
                            flex: '0 1 150px',
                            minWidth: 0,
                            maxWidth: '100%',
                            boxSizing: 'border-box',
                          }}
                        >
                          <option value="">全部来源</option>
                          {REVISION_SOURCE_FILTER_OPTIONS.map((source) => (
                            <option key={`revision-source-${source}`} value={source}>
                              {revisionSourceLabel(source)}
                            </option>
                          ))}
                        </select>
                        <span className="muted" style={{ fontSize: 13 }}>
                          {`显示 ${filteredRevisions.length} / ${revisions.length} 条`}
                        </span>
                        {revisionFilterActive ? (
                          <button
                            type="button"
                            className="btn btn-ghost"
                            onClick={() => {
                              setRevisionQuery('');
                              setRevisionSourceFilter('');
                            }}
                          >
                            清除筛选
                          </button>
                        ) : null}
                      </div>
                      {filteredRevisions.length === 0 ? (
                        <p className="muted">
                          无匹配快照：没有符合当前筛选条件的历史版本（共 {revisions.length} 条）
                        </p>
                      ) : (
                        filteredRevisions.map((revision) => (
                          <div
                            key={`revision-${revision.id}`}
                            style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}
                          >
                            <button
                              type="button"
                              className="btn"
                              onClick={() => {
                                void handleOpenRevision(revision);
                              }}
                              style={{ display: 'block', flex: 1, minWidth: 0, textAlign: 'left' }}
                            >
                              <span className="muted">
                                {formatRevisionTime(revision.createdAt)}
                              </span>
                              <span className="badge">{revisionSourceLabel(revision.source)}</span>
                              <span className="muted">{revision.wordCount} 字</span>
                              {revision.note !== null ? (
                                <span className="muted" style={{ display: 'block' }}>
                                  备注：{revision.note}
                                </span>
                              ) : null}
                              {revision.preview !== '' ? (
                                <span className="muted" style={{ display: 'block' }}>
                                  {revision.preview}
                                </span>
                              ) : null}
                            </button>
                            <button
                              type="button"
                              className="btn"
                              onClick={() => {
                                void handleDeleteRevision(revision);
                              }}
                              disabled={deletingRevisionId !== null || restoringRevisionId !== null}
                              aria-label={`删除 ${formatRevisionTime(revision.createdAt)} 的版本`}
                            >
                              {deletingRevisionId === revision.id ? '删除中…' : '删除'}
                            </button>
                          </div>
                        ))
                      )}
                    </>
                  )}
                  {revisionPreview !== null ? (
                    <div className="stack">
                      <div className="toolbar" style={{ justifyContent: 'space-between' }}>
                        <span className="muted">
                          {formatRevisionTime(revisionPreview.createdAt)} ·{' '}
                          {revisionSourceLabel(revisionPreview.source)}
                          {revisionPreview.wordCount !== null
                            ? ` · ${revisionPreview.wordCount} 字`
                            : ''}
                        </span>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => {
                            setRevisionCompare(false);
                            setRevisionPreview(null);
                            setCompareTargetId(null);
                            setCompareTarget(null);
                            setCompareTargetLoading(false);
                          }}
                        >
                          关闭预览
                        </button>
                      </div>
                      {revisionCompare ? (
                        (() => {
                          // 右栏默认取编辑器当前 content state（含未保存改动）；
                          // 选定 compareTarget 后改为另一条历史版本的正文，做 A/B 对比。
                          const rightContent =
                            compareTarget !== null ? (compareTarget.content ?? '') : editContent;
                          const diff = diffLines(revisionPreview.content ?? '', rightContent);
                          const rightLabel =
                            compareTarget !== null
                              ? `${formatRevisionTime(compareTarget.createdAt)} · ${revisionSourceLabel(compareTarget.source)}`
                              : '当前正文';
                          return (
                            <div className="stack diff-compare">
                              <div className="toolbar diff-compare-head">
                                <label
                                  className="muted"
                                  style={{ display: 'flex', alignItems: 'center', gap: 6 }}
                                >
                                  <span>右栏</span>
                                  <select
                                    value={compareTargetId ?? ''}
                                    aria-label="选择对比右栏"
                                    disabled={compareTargetLoading}
                                    onChange={(event) => {
                                      const value = event.target.value;
                                      void handleCompareTargetChange(value === '' ? null : value);
                                    }}
                                  >
                                    <option value="">当前正文</option>
                                    {revisions
                                      .filter((item) => item.id !== revisionPreview.id)
                                      .map((item) => (
                                        <option key={`compare-option-${item.id}`} value={item.id}>
                                          {formatRevisionTime(item.createdAt)} ·{' '}
                                          {revisionSourceLabel(item.source)}
                                        </option>
                                      ))}
                                  </select>
                                </label>
                                <span className="muted">
                                  左：{formatRevisionTime(revisionPreview.createdAt)} · 右：
                                  {compareTargetLoading ? '加载中…' : rightLabel}
                                </span>
                                <span className="diff-stats">
                                  <span className="diff-stat-add">+{diff.added} 行</span>
                                  <span className="diff-stat-del">-{diff.removed} 行</span>
                                  {diff.truncated ? (
                                    <span className="muted">仅对比前 {DIFF_LINE_LIMIT} 行</span>
                                  ) : null}
                                </span>
                              </div>
                              <div className="diff-columns">
                                <div className="diff-col" aria-label="历史版本正文对比栏">
                                  {diff.rows.map((row, index) => (
                                    <div
                                      key={`diff-left-${index}`}
                                      className={
                                        row.kind === 'del'
                                          ? 'diff-line diff-del'
                                          : row.left === null
                                            ? 'diff-line diff-line-empty'
                                            : 'diff-line'
                                      }
                                    >
                                      {row.left === null
                                        ? '\u00a0'
                                        : row.left === ''
                                          ? '\u00a0'
                                          : row.left}
                                    </div>
                                  ))}
                                </div>
                                <div
                                  className="diff-col"
                                  aria-label={compareTarget !== null ? '历史版本对比栏' : '当前正文对比栏'}
                                >
                                  {diff.rows.map((row, index) => (
                                    <div
                                      key={`diff-right-${index}`}
                                      className={
                                        row.kind === 'add'
                                          ? 'diff-line diff-add'
                                          : row.right === null
                                            ? 'diff-line diff-line-empty'
                                            : 'diff-line'
                                      }
                                    >
                                      {row.right === null
                                        ? '\u00a0'
                                        : row.right === ''
                                          ? '\u00a0'
                                          : row.right}
                                    </div>
                                  ))}
                                </div>
                              </div>
                            </div>
                          );
                        })()
                      ) : (
                        <textarea
                          className="textarea"
                          rows={12}
                          readOnly
                          value={revisionPreview.content ?? ''}
                          aria-label="历史版本正文预览"
                        />
                      )}
                      <div className="toolbar" style={{ justifyContent: 'flex-start' }}>
                        <input
                          type="text"
                          className="input"
                          style={{ maxWidth: 280 }}
                          placeholder="版本备注（≤50 字）"
                          aria-label="版本备注"
                          maxLength={50}
                          value={revisionNoteDraft}
                          onChange={(event) => {
                            setRevisionNoteDraft(event.target.value);
                          }}
                        />
                        <button
                          type="button"
                          className="btn"
                          onClick={() => {
                            void handleSaveRevisionNote();
                          }}
                          disabled={savingRevisionNote}
                        >
                          {savingRevisionNote ? '保存中…' : '保存备注'}
                        </button>
                      </div>
                      <div className="toolbar" style={{ justifyContent: 'flex-start' }}>
                        <button
                          type="button"
                          className="btn btn-primary"
                          onClick={() => {
                            void handleRestoreRevision(revisionPreview);
                          }}
                          disabled={restoringRevisionId !== null}
                        >
                          {restoringRevisionId === revisionPreview.id ? '恢复中…' : '恢复此版本'}
                        </button>
                        <button
                          type="button"
                          className="btn"
                          aria-pressed={revisionCompare}
                          onClick={() => {
                            // 退出对比时一并清掉右栏目标，下次进入重新从「当前正文」开始。
                            if (revisionCompare) {
                              setCompareTargetId(null);
                              setCompareTarget(null);
                              setCompareTargetLoading(false);
                            }
                            setRevisionCompare((prev) => !prev);
                          }}
                        >
                          {revisionCompare ? '退出对比' : '对比当前'}
                        </button>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => {
                            handleExportRevision(revisionPreview);
                          }}
                        >
                          导出该版本
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}

              <div className="generate-box">
                <h2>AI 生成</h2>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    disabled={summaryRunning || selectedId === null || editContent.trim() === ''}
                    onClick={() => {
                      const chapterId = selectedId;
                      if (chapterId === null) return;
                      setSummaryRunning(true);
                      void fetch(`/api/chapters/${chapterId}/summary`, { method: 'POST' })
                        .then(async (res) => ({
                          ok: res.ok,
                          data: (await res.json().catch(() => ({}))) as {
                            summary?: string;
                            error?: string;
                          },
                        }))
                        .then(({ ok, data }) => {
                          if (!ok || typeof data.summary !== 'string') {
                            showNotice(`摘要生成失败：${data.error ?? '未知错误'}`);
                            return;
                          }
                          const summary = data.summary;
                          // 更新本地章节 summary 并刷新列表。
                          setChapters((prev) =>
                            prev.map((item) => (item.id === chapterId ? { ...item, summary } : item)),
                          );
                          showNotice(`已生成摘要（${summary.length} 字）`);
                          if (contextOpen) loadContextPreview(currentContextPreviewQuery());
                        })
                        .catch(() => showNotice('摘要生成失败，请稍后重试'))
                        .finally(() => setSummaryRunning(false));
                    }}
                  >
                    {summaryRunning ? '摘要生成中…' : '生成摘要'}
                  </button>
                  <button
                    type="button"
                    disabled={rollupBusy || selectedId === null || chapters.length < 2}
                    onClick={() => refreshBookRollup()}
                  >
                    {rollupRunning ? '浓缩生成中…' : '刷新全书浓缩'}
                  </button>
                  <button
                    type="button"
                    disabled={
                      rollupBusy ||
                      selectedId === null ||
                      !selectedChapterHasVolume ||
                      chapters.length < 2
                    }
                    onClick={() => refreshVolumeRollup()}
                  >
                    {volumeRollupRunning ? '本卷浓缩中…' : '刷新本卷浓缩'}
                  </button>
                  <button
                    type="button"
                    disabled={
                      rollupBusy ||
                      selectedId === null ||
                      !selectedChapterHasVolume ||
                      chapters.length < 2
                    }
                    onClick={() => refreshBothRollup()}
                  >
                    {rollupRunning ? '浓缩生成中…' : '刷新全书+本卷'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const next = !contextOpen;
                      setContextOpen(next);
                      if (next) loadContextPreview(currentContextPreviewQuery());
                    }}
                  >
                    {contextOpen ? '收起本次上下文' : '本次上下文'}
                  </button>
                </div>
                {rollupCacheStatus.bookCacheStale || rollupCacheStatus.volumeCacheStale ? (
                  <p
                    className="muted"
                    style={{
                      margin: '4px 0 8px',
                      fontSize: 12,
                      color: 'var(--color-warn, #e8a84b)',
                    }}
                  >
                    {rollupCacheStatus.bookCacheStale ? '全书浓缩缓存已过期（有新章节未纳入）' : ''}
                    {rollupCacheStatus.bookCacheStale && rollupCacheStatus.volumeCacheStale
                      ? ' · '
                      : ''}
                    {rollupCacheStatus.volumeCacheStale ? '本卷浓缩缓存已过期' : ''}
                    {' · 建议点「刷新全书+本卷」'}
                  </p>
                ) : null}
                {contextOpen ? (
                  <div className="field">
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: '6px 12px',
                        marginBottom: 6,
                        maxWidth: '100%',
                        minWidth: 0,
                      }}
                    >
                      {contextExcludeOptions.map((option) => {
                        const checked = !contextExclude.includes(option.key);
                        return (
                          <label
                            key={option.key}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 4,
                              fontSize: 12,
                              maxWidth: '100%',
                              minWidth: 0,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              style={{ margin: 0, flex: '0 0 auto' }}
                              onChange={() => {
                                // 取消勾选立刻重拉预览；请求期间重复触发由 loadContextPreview 内部拦截。
                                const nextExclude = checked
                                  ? [...contextExclude, option.key]
                                  : contextExclude.filter((key) => key !== option.key);
                                setContextExclude(nextExclude);
                                loadContextPreview({ ...currentContextPreviewQuery(), exclude: nextExclude });
                              }}
                            />
                            <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              {option.label}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                    <p className="muted" style={{ margin: '0 0 6px' }}>
                      已排除 {contextExclude.length} 块 · 当前{' '}
                      {contextLoading ? '更新中…' : `${contextPreview?.totalChars ?? 0} 字`}
                    </p>
                    {contextLoading ? <p className="muted">正在加载本次上下文…</p> : null}
                    {contextError !== null ? <p className="muted">{contextError}</p> : null}
                    {contextPreview !== null ? (
                      <>
                        {contextPreview.budget.limitChars > 0 ? (
                          <div style={{ marginBottom: 8, fontSize: 12 }}>
                            <p
                              className="muted"
                              style={{
                                margin: '0 0 4px',
                                color: contextPreview.budget.overLimit
                                  ? 'var(--color-warn, #e8a84b)'
                                  : undefined,
                              }}
                            >
                              注入预算：{contextPreview.budget.totalChars} /{' '}
                              {contextPreview.budget.limitChars} 字（约{' '}
                              {contextPreview.budget.estimatedTokens} tokens，全中文粗算 1 字 ≈ 1
                              token）
                              {contextPreview.budget.overLimit
                                ? ' · 已超出建议上限，请减少块或排除条目'
                                : ` · 剩余 ${contextPreview.budget.remainingChars} 字`}
                              {contextPreview.budget.trimmed
                                ? ` · 已自动裁块（${contextPreview.budget.trimStepLabels.length} 步）`
                                : ''}
                              {contextPreview.budget.exhausted
                                ? ' · 已达裁块下限仍超限'
                                : ''}
                            </p>
                            <ul style={{ margin: 0, paddingLeft: '1.1em', fontSize: 12 }}>
                              {contextPreview.budget.breakdown.map((row) => (
                                <li key={row.key === '' ? row.label : row.key}>
                                  {row.label}：{row.chars} 字
                                </li>
                              ))}
                            </ul>
                          </div>
                        ) : null}
                        <p className="muted">
                          {contextPreview.blocks
                            .map((block) => `${block.label}（${block.chars} 字）`)
                            .join(' · ')}
                        </p>
                        {contextPreview.bibleStats.bibleTotal > 0 ? (
                          <p
                            className="muted"
                            style={{
                              margin: '0 0 6px',
                              minWidth: 0,
                              maxWidth: '100%',
                              whiteSpace: 'normal',
                              overflowWrap: 'anywhere',
                              wordBreak: 'break-word',
                            }}
                          >
                            {`设定 ${contextPreview.bibleStats.bibleIncluded}/${contextPreview.bibleStats.bibleTotal} 条 · 其中 ${contextPreview.bibleStats.bibleMentioned} 条与本章相关`}
                          </p>
                        ) : null}
                        {contextPreview.ftsStats.hitCount > 0 ? (
                          <p className="muted" style={{ margin: '0 0 6px', fontSize: 12 }}>
                            {`FTS 召回 ${contextPreview.ftsStats.hitCount} 条 · 注入块 ${contextPreview.ftsStats.blockLines} 行`}
                            {contextPreview.ftsStats.query !== null
                              ? ` · 查询 ${contextPreview.ftsStats.query.length > 48 ? `${contextPreview.ftsStats.query.slice(0, 48)}…` : contextPreview.ftsStats.query}`
                              : ''}
                          </p>
                        ) : null}
                        {contextPreview.rollupStats.chapterCount > 0 ||
                        contextPreview.rollupStats.usedCache ||
                        contextPreview.rollupStats.usedVolumeCache ||
                        contextPreview.rollupStats.bookCacheStale ||
                        contextPreview.rollupStats.volumeCacheStale ? (
                          <p className="muted" style={{ margin: '0 0 6px', fontSize: 12 }}>
                            {`滚动摘要：纳入 ${contextPreview.rollupStats.chapterCount} 章前情提要`}
                            {contextPreview.rollupStats.volumeChapterCount > 0
                              ? ` · 本卷 ${contextPreview.rollupStats.volumeChapterCount} 章`
                              : ''}
                            {contextPreview.rollupStats.usedCache ? ' · 含全书浓缩缓存' : ''}
                            {contextPreview.rollupStats.usedVolumeCache ? ' · 含本卷浓缩缓存' : ''}
                            {contextPreview.rollupStats.bookCacheStale
                              ? ' · 全书浓缩已过期未注入'
                              : ''}
                            {contextPreview.rollupStats.volumeCacheStale
                              ? ' · 本卷浓缩已过期未注入'
                              : ''}
                            {contextPreview.rollupStats.omitted
                              ? ' · 滚动块已手动排除'
                              : contextPreview.rollupStats.chars > 0
                                ? ` · 块 ${contextPreview.rollupStats.chars} 字`
                                : ''}
                            {book?.rollupSummary !== null &&
                            book?.rollupSummary !== undefined &&
                            book.rollupSummary.trim() !== ''
                              ? ` · 缓存 ${book.rollupSummary.trim().length} 字`
                              : ''}
                          </p>
                        ) : null}
                        {contextPreview.bibleItems.length > 0 ? (
                          <div className="context-item-list" style={{ marginBottom: 8, fontSize: 12 }}>
                            <p className="muted" style={{ margin: '0 0 4px' }}>
                              设定条目（置顶优先注入 · 排除则不注入）
                            </p>
                            <ul style={{ margin: 0, paddingLeft: 0, listStyle: 'none' }}>
                              {contextPreview.bibleItems.map((item) => (
                                <li
                                  key={`bible-${item.id}`}
                                  style={{
                                    display: 'flex',
                                    flexWrap: 'wrap',
                                    gap: '4px 8px',
                                    alignItems: 'center',
                                    marginBottom: 4,
                                  }}
                                >
                                  <span
                                    style={{
                                      flex: '1 1 120px',
                                      minWidth: 0,
                                      opacity: item.included ? 1 : 0.55,
                                    }}
                                  >
                                    {item.title}
                                    {item.pinned ? ' · 置顶' : ''}
                                    {item.excluded ? ' · 已排除' : ''}
                                    {item.ftsRecall ? ' · FTS' : ''}
                                    {item.included && item.mentioned ? ' · 相关' : ''}
                                    {item.included && item.chars > 0 ? ` · ${item.chars} 字` : ''}
                                  </span>
                                  <button
                                    type="button"
                                    className={item.pinned ? 'seg-btn active' : 'seg-btn'}
                                    aria-pressed={item.pinned}
                                    onClick={() => applyContextBiblePin(item.id, !item.pinned)}
                                  >
                                    置顶
                                  </button>
                                  <button
                                    type="button"
                                    className={item.excluded ? 'seg-btn active' : 'seg-btn'}
                                    aria-pressed={item.excluded}
                                    onClick={() => applyContextBibleExclude(item.id, !item.excluded)}
                                  >
                                    排除
                                  </button>
                                </li>
                              ))}
                            </ul>
                          </div>
                        ) : null}
                        {contextPreview.chapterItems.length > 0 ? (
                          <div className="context-item-list" style={{ marginBottom: 8, fontSize: 12 }}>
                            <p className="muted" style={{ margin: '0 0 4px' }}>
                              前文章节（上一章结尾 + 更早摘要；置顶可拉回窗口外章节）
                            </p>
                            <ul style={{ margin: 0, paddingLeft: 0, listStyle: 'none' }}>
                              {contextPreview.chapterItems.map((item) => (
                                <li
                                  key={`chapter-${item.id}`}
                                  style={{
                                    display: 'flex',
                                    flexWrap: 'wrap',
                                    gap: '4px 8px',
                                    alignItems: 'center',
                                    marginBottom: 4,
                                  }}
                                >
                                  <span
                                    style={{
                                      flex: '1 1 140px',
                                      minWidth: 0,
                                      opacity: item.included ? 1 : 0.55,
                                    }}
                                  >
                                    {item.title}
                                    {item.role === 'previous'
                                      ? ' · 上一章'
                                      : item.role === 'earlier'
                                        ? ' · 更早'
                                        : ' · 未注入'}
                                    {item.pinned ? ' · 置顶' : ''}
                                    {item.excluded ? ' · 已排除' : ''}
                                    {item.ftsRecall ? ' · FTS 拉回' : ''}
                                    {item.included && item.chars > 0 ? ` · ${item.chars} 字` : ''}
                                  </span>
                                  <button
                                    type="button"
                                    className={item.pinned ? 'seg-btn active' : 'seg-btn'}
                                    aria-pressed={item.pinned}
                                    onClick={() => applyContextChapterPin(item.id, !item.pinned)}
                                  >
                                    置顶
                                  </button>
                                  <button
                                    type="button"
                                    className={item.excluded ? 'seg-btn active' : 'seg-btn'}
                                    aria-pressed={item.excluded}
                                    onClick={() => applyContextChapterExclude(item.id, !item.excluded)}
                                  >
                                    排除
                                  </button>
                                </li>
                              ))}
                            </ul>
                          </div>
                        ) : null}
                        <pre
                          style={{
                            maxHeight: 260,
                            overflow: 'auto',
                            whiteSpace: 'pre-wrap',
                            fontSize: 12,
                            margin: 0,
                          }}
                        >
                          {contextPreview.promptText}
                        </pre>
                      </>
                    ) : null}
                  </div>
                ) : null}
                <div className="field">
                  <label htmlFor="generate-instruction">写作要求</label>
                  <input
                    id="generate-instruction"
                    className="input"
                    placeholder="例如：写一场雨中的追逐戏"
                    value={instruction}
                    onChange={(event) => setInstruction(event.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="generate-target">目标字数</label>
                  <input
                    id="generate-target"
                    className="input"
                    type="number"
                    min={100}
                    step={100}
                    value={targetWords}
                    onChange={(event) => setTargetWords(event.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="generate-mode">生成方式</label>
                  <select
                    id="generate-mode"
                    className="input"
                    value={mode}
                    onChange={(event) =>
                      setMode(event.target.value === 'replace' ? 'replace' : 'append')
                    }
                  >
                    <option value="append">续写（追加到已有正文后）</option>
                    <option value="replace">重写（覆盖已有正文）</option>
                  </select>
                </div>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    if (genRunning) {
                      handleStopGenerate();
                    } else {
                      void handleGenerateChapter();
                    }
                  }}
                  disabled={reviewing || batchRunning}
                >
                  {genRunning ? '停止' : '生成'}
                </button>
              </div>
              <div className="editor-statusbar" role="status" aria-live="polite">
                <span className="editor-statusbar-item">本章 {charCount} 字</span>
                {selectionCount > 0 ? (
                  <span className="editor-statusbar-item">已选 {selectionCount} 字</span>
                ) : null}
                <span className={`editor-statusbar-save editor-statusbar-save-${saveState}`}>
                  <span className="editor-statusbar-dot" aria-hidden="true" />
                  {saveStateLabel}
                </span>
              </div>
            </>
          )}
        </div>

        <div className={`right-column stack ${panelClassName('bible')}`}>
        <div
          className={`panel stack ${
            editorPrefs.focusMode ? 'panel-focus-hidden' : ''
          }`}
        >
          <h2>润色</h2>
          <div className="field">
            <label htmlFor="polish-mode">润色方式</label>
            <select
              id="polish-mode"
              className="input"
              value={polishMode}
              onChange={(event) => {
                const next = event.target.value;
                setPolishMode(next === 'condense' ? 'condense' : next === 'expand' ? 'expand' : 'polish');
              }}
              disabled={polishRunning}
            >
              <option value="polish">润色（优化措辞，不改情节）</option>
              <option value="condense">精简（压缩篇幅，保留关键信息）</option>
              <option value="expand">扩写（补充细节，情节不变）</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="polish-instruction">额外要求</label>
            <input
              id="polish-instruction"
              className="input"
              placeholder="可选，例如：语气更冷峻，保留全部对话"
              value={polishInstruction}
              onChange={(event) => setPolishInstruction(event.target.value)}
              disabled={polishRunning}
            />
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              if (polishRunning) {
                handleCancelPolish();
              } else {
                void handleStartPolish();
              }
            }}
            disabled={selectedId === null || polishApplying}
          >
            {polishRunning ? '取消润色' : selectionCount > 0 ? '润色选中' : '润色'}
          {selectionCount > 0 && !polishRunning ? (
            <span className="muted" style={{ display: 'block' }}>
              将只改写选中的 {selectionCount} 字
            </span>
          ) : null}
          </button>

          {polishError !== null ? <div className="issue-error">{`润色失败：${polishError}`}</div> : null}

          {polishOutput !== '' || polishRunning ? (
            <div className="stack">
              <p className="muted">
                {polishRunning
                  ? '正在生成润色预览…'
                  : selectionCount > 0
                    ? `润色预览（选中 ${selectionCount} 字 → 约 ${polishOutput.length} 字）`
                    : `润色预览（约 ${polishOutput.length} 字）`}
              </p>
              <textarea className="textarea" rows={14} readOnly value={polishOutput} />
              {polishRunning ? null : (
                <div className="stack">
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      void handleApplyPolish();
                    }}
                    disabled={polishApplying || polishOutput.trim() === ''}
                  >
                    {polishApplying ? '应用中…' : '应用'}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      setPolishOutput('');
                      setPolishError(null);
                      setPolishApplied(false);
                    }}
                    disabled={polishApplying}
                  >
                    取消
                  </button>
                  {polishApplied ? (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => {
                        void handleUndoPolish();
                      }}
                      disabled={polishApplying}
                    >
                      撤销
                    </button>
                  ) : null}
                </div>
              )}
            </div>
          ) : null}
        </div>

        <div className="panel stack">
          <h2>人物</h2>
          {characterError !== null ? <div className="issue-error">{characterError}</div> : null}
          {charactersLoading ? <p className="muted">正在加载人物…</p> : null}
          {!charactersLoading && characters.length === 0 ? (
            <p className="empty">还没有人物卡。先新增一位主角或配角，写作时方便随时对照。</p>
          ) : null}
          {characters.length > 0 ? (
            <ul className="list-clean stack character-list">
              {characters.map((row) => {
                const editing = editingCharacterId === row.id;
                const saving = savingCharacterId === row.id;
                const deleting = deletingCharacterId === row.id;
                const busy = saving || deleting;
                return (
                  <li key={row.id} className="character-list-item">
                    {editing ? (
                      <div className="stack character-edit">
                        <label className="character-field">
                          <span className="character-field-label">名称</span>
                          <input
                            className="input"
                            aria-label="编辑人物名称"
                            value={characterDraft.name}
                            onChange={(event) =>
                              setCharacterDraft((prev) => ({ ...prev, name: event.target.value }))
                            }
                            disabled={busy}
                          />
                        </label>
                        <label className="character-field">
                          <span className="character-field-label">别名（逗号分隔）</span>
                          <input
                            className="input"
                            aria-label="编辑人物别名"
                            placeholder="多个别名用逗号分隔"
                            value={characterDraft.aliases}
                            onChange={(event) =>
                              setCharacterDraft((prev) => ({ ...prev, aliases: event.target.value }))
                            }
                            disabled={busy}
                          />
                        </label>
                        <label className="character-field">
                          <span className="character-field-label">身份</span>
                          <input
                            className="input"
                            aria-label="编辑人物身份"
                            value={characterDraft.role}
                            onChange={(event) =>
                              setCharacterDraft((prev) => ({ ...prev, role: event.target.value }))
                            }
                            disabled={busy}
                          />
                        </label>
                        <label className="character-field">
                          <span className="character-field-label">状态</span>
                          <select
                            className="input"
                            aria-label="编辑人物状态"
                            value={characterDraft.status}
                            onChange={(event) =>
                              setCharacterDraft((prev) => ({ ...prev, status: event.target.value }))
                            }
                            disabled={busy}
                          >
                            {CHARACTER_STATUSES.map((status) => (
                              <option key={status} value={status}>
                                {characterStatusLabel(status)}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="character-field">
                          <span className="character-field-label">描述</span>
                          <textarea
                            className="textarea"
                            aria-label="编辑人物描述"
                            rows={3}
                            value={characterDraft.description}
                            onChange={(event) =>
                              setCharacterDraft((prev) => ({
                                ...prev,
                                description: event.target.value,
                              }))
                            }
                            disabled={busy}
                          />
                        </label>
                        <div className="character-actions">
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() => {
                              void handleSaveCharacter(row);
                            }}
                            disabled={busy}
                          >
                            {saving ? '保存中…' : '保存'}
                          </button>
                          <button
                            type="button"
                            className="btn"
                            onClick={() => {
                              setEditingCharacterId(null);
                              setCharacterError(null);
                            }}
                            disabled={busy}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="character-head">
                          <span className="character-name" title={row.name}>
                            {row.name}
                          </span>
                          <span
                            className={
                              row.status === 'archived'
                                ? 'character-status is-archived'
                                : 'character-status'
                            }
                          >
                            {characterStatusLabel(row.status)}
                          </span>
                          {row.role !== null && row.role.trim() !== '' ? (
                            <span className="character-role" title={row.role}>
                              {row.role}
                            </span>
                          ) : null}
                        </div>
                        {row.aliases !== null && row.aliases.trim() !== '' ? (
                          <p className="muted character-aliases">别名：{row.aliases}</p>
                        ) : null}
                        {row.description !== null && row.description.trim() !== '' ? (
                          <p className="character-desc">{row.description}</p>
                        ) : null}
                        {(() => {
                          const stat = characterAppearanceMap.get(row.id);
                          const chapterCount = stat?.chapterCount ?? 0;
                          const mentionCount = stat?.mentionCount ?? 0;
                          const label =
                            selectedId === null
                              ? '全书出场'
                              : '截至当前章之前';
                          return (
                            <p className="muted character-appearance-stat">
                              {mentionCount > 0
                                ? `${label}：${chapterCount} 章 · ${mentionCount} 次提及`
                                : `${label}：尚未出场`}
                            </p>
                          );
                        })()}
                        <div className="character-actions">
                          <button
                            type="button"
                            className="btn"
                            onClick={() => startEditCharacter(row)}
                            disabled={busy}
                          >
                            编辑
                          </button>
                          <button
                            type="button"
                            className="btn"
                            onClick={() => {
                              void handleDeleteCharacter(row);
                            }}
                            disabled={busy}
                          >
                            {deleting ? '删除中…' : '删除'}
                          </button>
                        </div>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : null}
          <div className="stack character-create">
            <h3 className="character-create-title">新增人物</h3>
            <label className="character-field">
              <span className="character-field-label">名称（必填）</span>
              <input
                className="input"
                aria-label="人物名称"
                placeholder="角色名"
                value={newCharacter.name}
                onChange={(event) =>
                  setNewCharacter((prev) => ({ ...prev, name: event.target.value }))
                }
                disabled={addingCharacter}
              />
            </label>
            <label className="character-field">
              <span className="character-field-label">别名（逗号分隔）</span>
              <input
                className="input"
                aria-label="人物别名"
                placeholder="多个别名用逗号分隔"
                value={newCharacter.aliases}
                onChange={(event) =>
                  setNewCharacter((prev) => ({ ...prev, aliases: event.target.value }))
                }
                disabled={addingCharacter}
              />
            </label>
            <label className="character-field">
              <span className="character-field-label">身份</span>
              <input
                className="input"
                aria-label="人物身份"
                placeholder="主角 / 对手 / 配角"
                value={newCharacter.role}
                onChange={(event) =>
                  setNewCharacter((prev) => ({ ...prev, role: event.target.value }))
                }
                disabled={addingCharacter}
              />
            </label>
            <label className="character-field">
              <span className="character-field-label">状态</span>
              <select
                className="input"
                aria-label="人物状态"
                value={newCharacter.status}
                onChange={(event) =>
                  setNewCharacter((prev) => ({ ...prev, status: event.target.value }))
                }
                disabled={addingCharacter}
              >
                {CHARACTER_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {characterStatusLabel(status)}
                  </option>
                ))}
              </select>
            </label>
            <label className="character-field">
              <span className="character-field-label">描述</span>
              <textarea
                className="textarea"
                aria-label="人物描述"
                rows={3}
                placeholder="外貌、性格、动机……"
                value={newCharacter.description}
                onChange={(event) =>
                  setNewCharacter((prev) => ({ ...prev, description: event.target.value }))
                }
                disabled={addingCharacter}
              />
            </label>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                void handleAddCharacter();
              }}
              disabled={addingCharacter}
            >
              {addingCharacter ? '添加中…' : '添加人物'}
            </button>
          </div>

          <div className="stack character-relations">
            <h3 className="character-create-title">人物关系</h3>
            <p className="muted character-relations-hint">
              用「甲 → 关系类型 → 乙」记录角色间的羁绊，例如「林砚 → 同门 → 苏晚」。
            </p>
            {relationError !== null ? <div className="issue-error">{relationError}</div> : null}
            {relationsLoading ? <p className="muted">正在加载人物关系…</p> : null}
            {!relationsLoading && visibleRelations.length === 0 ? (
              <p className="empty">
                {characters.length < 2
                  ? '还没有人物关系。先添加两位以上人物，再来记录他们之间的关系。'
                  : '还没有人物关系。在下方选好两端人物、填上关系类型，就能记录第一条。'}
              </p>
            ) : null}
            {visibleRelations.length > 0 ? (
              <ul className="list-clean stack relation-list">
                {visibleRelations.map((row) => {
                  const editing = editingRelationId === row.id;
                  const saving = savingRelationId === row.id;
                  const deleting = deletingRelationId === row.id;
                  const busy = saving || deleting;
                  return (
                    <li key={row.id} className="relation-list-item">
                      {editing ? (
                        <div className="stack character-edit">
                          <label className="character-field">
                            <span className="character-field-label">关系类型（必填）</span>
                            <input
                              className="input"
                              aria-label="编辑关系类型"
                              value={relationDraft.relationType}
                              onChange={(event) =>
                                setRelationDraft((prev) => ({
                                  ...prev,
                                  relationType: event.target.value,
                                }))
                              }
                              disabled={busy}
                            />
                          </label>
                          <label className="character-field">
                            <span className="character-field-label">描述</span>
                            <textarea
                              className="textarea"
                              aria-label="编辑关系描述"
                              rows={3}
                              value={relationDraft.description}
                              onChange={(event) =>
                                setRelationDraft((prev) => ({
                                  ...prev,
                                  description: event.target.value,
                                }))
                              }
                              disabled={busy}
                            />
                          </label>
                          <div className="character-actions">
                            <button
                              type="button"
                              className="btn btn-primary"
                              onClick={() => {
                                void handleSaveRelation(row);
                              }}
                              disabled={busy}
                            >
                              {saving ? '保存中…' : '保存'}
                            </button>
                            <button
                              type="button"
                              className="btn"
                              onClick={() => {
                                setEditingRelationId(null);
                                setRelationError(null);
                              }}
                              disabled={busy}
                            >
                              取消
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className="relation-head">
                            <span className="relation-endpoint" title={relationSummary(row, characterNames)}>
                              {relationEndpointName(characterNames, row.fromCharacterId)}
                            </span>
                            <span className="relation-arrow" aria-hidden="true">
                              →
                            </span>
                            <span className="relation-type">
                              {row.relationType.trim() === '' ? '未填写关系' : row.relationType}
                            </span>
                            <span className="relation-arrow" aria-hidden="true">
                              →
                            </span>
                            <span className="relation-endpoint" title={relationSummary(row, characterNames)}>
                              {relationEndpointName(characterNames, row.toCharacterId)}
                            </span>
                          </div>
                          {row.description !== null && row.description.trim() !== '' ? (
                            <p className="muted relation-desc">{row.description}</p>
                          ) : null}
                          <div className="character-actions">
                            <button
                              type="button"
                              className="btn"
                              onClick={() => startEditRelation(row)}
                              disabled={busy}
                            >
                              编辑
                            </button>
                            <button
                              type="button"
                              className="btn"
                              onClick={() => {
                                void handleDeleteRelation(row);
                              }}
                              disabled={busy}
                            >
                              {deleting ? '删除中…' : '删除'}
                            </button>
                          </div>
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : null}
            <div className="stack character-create">
              <h3 className="character-create-title">新增关系</h3>
              <label className="character-field">
                <span className="character-field-label">起点人物（必填）</span>
                <select
                  className="input"
                  aria-label="关系起点人物"
                  value={newRelation.fromCharacterId}
                  onChange={(event) =>
                    setNewRelation((prev) => ({ ...prev, fromCharacterId: event.target.value }))
                  }
                  disabled={addingRelation || characters.length === 0}
                >
                  <option value="">请选择人物</option>
                  {characters.map((character) => (
                    <option key={character.id} value={String(character.id)}>
                      {character.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="character-field">
                <span className="character-field-label">终点人物（必填）</span>
                <select
                  className="input"
                  aria-label="关系终点人物"
                  value={newRelation.toCharacterId}
                  onChange={(event) =>
                    setNewRelation((prev) => ({ ...prev, toCharacterId: event.target.value }))
                  }
                  disabled={addingRelation || characters.length === 0}
                >
                  <option value="">请选择人物</option>
                  {characters.map((character) => (
                    <option key={character.id} value={String(character.id)}>
                      {character.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="character-field">
                <span className="character-field-label">关系类型（必填）</span>
                <input
                  className="input"
                  aria-label="关系类型"
                  placeholder="同门 / 宿敌 / 母女……"
                  value={newRelation.relationType}
                  onChange={(event) =>
                    setNewRelation((prev) => ({ ...prev, relationType: event.target.value }))
                  }
                  disabled={addingRelation}
                />
              </label>
              <label className="character-field">
                <span className="character-field-label">描述</span>
                <textarea
                  className="textarea"
                  aria-label="关系描述"
                  rows={3}
                  placeholder="这段关系的来由、当前状态……"
                  value={newRelation.description}
                  onChange={(event) =>
                    setNewRelation((prev) => ({ ...prev, description: event.target.value }))
                  }
                  disabled={addingRelation}
                />
              </label>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  void handleAddRelation();
                }}
                disabled={addingRelation || characters.length === 0}
              >
                {addingRelation ? '添加中…' : '添加关系'}
              </button>
            </div>
          </div>
        </div>

        <div className="panel stack">
          <h2>设定集</h2>
          <button
            type="button"
            className="btn"
            onClick={() => {
              void handleExtractBible();
            }}
            disabled={extractingBible || selectedId === null}
          >
            {extractingBible ? '提取中…' : '从本章提取设定'}
          </button>
          {bibleCandidates.length > 0 ? (
            <ul className="list-clean stack" style={{ maxWidth: '100%', minWidth: 0 }}>
              {bibleCandidates.map((candidate, index) => (
                <li
                  key={`${candidate.category}-${candidate.title}-${index}`}
                  className="bible-list-item"
                  style={{ maxWidth: '100%', minWidth: 0, overflowWrap: 'anywhere' }}
                >
                  <label
                    style={{
                      display: 'flex',
                      gap: 6,
                      alignItems: 'flex-start',
                      maxWidth: '100%',
                      minWidth: 0,
                      overflowWrap: 'anywhere',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={candidatePicked[index] === true}
                      onChange={() => toggleCandidate(index)}
                      style={{ flex: '0 0 auto', marginTop: 4 }}
                    />
                    <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                      {candidate.category} · {candidate.title}
                    </span>
                  </label>
                  <p className="muted" style={{ maxWidth: '100%', overflowWrap: 'anywhere' }}>
                    {candidate.content}
                  </p>
                </li>
              ))}
            </ul>
          ) : null}
          {bibleCandidates.length > 0 ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                void handleAddCandidates();
              }}
              disabled={addingCandidates}
              style={{ maxWidth: '100%', overflowWrap: 'anywhere' }}
            >
              {addingCandidates
                ? '加入中…'
                : `加入设定集（${bibleCandidates.filter((_, index) => candidatePicked[index] === true).length}）`}
            </button>
          ) : null}
          {bible.length > 0 ? (
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 8,
                alignItems: 'center',
                minWidth: 0,
                maxWidth: '100%',
              }}
            >
              <input
                className="input"
                type="search"
                aria-label="搜索设定"
                placeholder="搜索标题 / 内容 / 标签"
                value={bibleQuery}
                onChange={(e) => setBibleQuery(e.target.value)}
                style={{ flex: '1 1 160px', minWidth: 0, maxWidth: '100%', boxSizing: 'border-box' }}
              />
              <select
                className="input"
                aria-label="按分类筛选"
                value={bibleFilterCategory}
                onChange={(e) => setBibleFilterCategory(e.target.value)}
                style={{ flex: '0 1 150px', minWidth: 0, maxWidth: '100%', boxSizing: 'border-box' }}
              >
                <option value="">全部分类</option>
                {bibleCategories.map((category) => (
                  <option key={category} value={category}>
                    {category}
                  </option>
                ))}
              </select>
              <span className="muted" style={{ fontSize: 13 }}>
                {`显示 ${filteredBible.length} / ${bible.length} 条`}
              </span>
            </div>
          ) : null}
          {bible.length === 0 ? (
            <p className="empty">还没有设定</p>
          ) : filteredBible.length === 0 ? (
            <div className="stack">
              <p className="empty">
                {`无匹配设定：没有找到符合当前筛选条件的设定（共 ${bible.length} 条）`}
              </p>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setBibleQuery('');
                  setBibleFilterCategory('');
                }}
              >
                清空筛选
              </button>
            </div>
          ) : (
            <ul className="list-clean stack">
              {filteredBible.map((item) => (
                <li key={item.id} className="bible-list-item">
                  {editingBibleId === item.id ? (
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 8,
                        minWidth: 0,
                        width: '100%',
                      }}
                    >
                      <input
                        className="input"
                        aria-label="设定分类"
                        placeholder="分类"
                        value={bibleEditCategory}
                        onChange={(e) => setBibleEditCategory(e.target.value)}
                        style={{ width: '100%', minWidth: 0, boxSizing: 'border-box' }}
                      />
                      <input
                        className="input"
                        aria-label="设定标题"
                        placeholder="标题"
                        value={bibleEditTitle}
                        onChange={(e) => setBibleEditTitle(e.target.value)}
                        style={{ width: '100%', minWidth: 0, boxSizing: 'border-box' }}
                      />
                      <input className="input" aria-label="设定别名" placeholder="多个别名用逗号分隔" value={bibleEditAliases} onChange={(e) => setBibleEditAliases(e.target.value)} style={{ width: '100%', minWidth: 0, boxSizing: 'border-box' }} />
                      <textarea
                        className="input"
                        aria-label="设定内容"
                        placeholder="内容"
                        rows={2}
                        value={bibleEditContent}
                        onChange={(e) => setBibleEditContent(e.target.value)}
                        style={{
                          width: '100%',
                          maxWidth: '100%',
                          minWidth: 0,
                          boxSizing: 'border-box',
                        }}
                      />
                      {isForeshadowBibleCategory(bibleEditCategory) ? (
                        <label
                          style={{
                            display: 'flex',
                            alignItems: 'flex-start',
                            gap: 6,
                            fontSize: 13,
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={bibleEditForeshadowResolved}
                            onChange={(e) => setBibleEditForeshadowResolved(e.target.checked)}
                          />
                          <span>伏笔已回收（不再注入「未回收伏笔」记忆块，回到主设定块）</span>
                        </label>
                      ) : null}
                      {bibleEditTitle.trim() !== '' &&
                      bibleEditTitle.trim() !== bibleOriginalTitle.trim() ? (
                        <label
                          style={{
                            display: 'flex',
                            alignItems: 'flex-start',
                            flexWrap: 'wrap',
                            gap: 6,
                            minWidth: 0,
                            maxWidth: '100%',
                            fontSize: 13,
                            lineHeight: 1.5,
                            wordBreak: 'break-word',
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={bibleReplaceInBook}
                            onChange={(e) => setBibleReplaceInBook(e.target.checked)}
                            style={{ flex: '0 0 auto', marginTop: 3 }}
                          />
                          <span style={{ minWidth: 0 }}>同时替换全书正文、大纲与设定集中的旧名字（含别名）</span>
                        </label>
                      ) : null}
                      <div
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          gap: 8,
                          minWidth: 0,
                          width: '100%',
                        }}
                      >
                        <button
                          type="button"
                          className="btn"
                          disabled={savingBibleEdit}
                          onClick={() => {
                            void handleSaveBible(item.id);
                          }}
                        >
                          {savingBibleEdit ? '保存中…' : '保存'}
                        </button>
                        <button
                          type="button"
                          className="btn"
                          disabled={savingBibleEdit}
                          onClick={cancelBibleEdit}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div>{bibleHead(item)}</div>
                      {item.content !== null && item.content.trim() !== '' ? (
                        <p className="muted">{bibleSnippet(item.content)}</p>
                      ) : null}
                      {isForeshadowBibleCategory(item.category) ? (
                        <label
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            fontSize: 13,
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={isBibleForeshadowResolved(item)}
                            disabled={togglingForeshadowId === item.id}
                            onChange={() => {
                              void handleToggleForeshadowResolved(item);
                            }}
                          />
                          <span>
                            {isBibleForeshadowResolved(item)
                              ? '已回收（主设定块 / 不进未回收伏笔）'
                              : '未回收（注入结构化记忆）'}
                          </span>
                        </label>
                      ) : null}
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, minWidth: 0 }}>
                        <button
                          type="button"
                          className="btn btn-danger"
                          onClick={() => {
                            void handleDeleteBible(item.id);
                          }}
                        >
                          删除
                        </button>
                        <button
                          type="button"
                          className="btn"
                          onClick={() => startBibleEdit(item)}
                        >
                          编辑
                        </button>
                      </div>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}

          <div className="field">
            <label htmlFor="bible-category">分类</label>
            <input
              id="bible-category"
              className="input"
              placeholder="角色 / 地点 / 物件"
              value={bibleCategory}
              onChange={(event) => setBibleCategory(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="bible-title">标题</label>
            <input
              id="bible-title"
              className="input"
              placeholder="设定名"
              value={bibleTitle}
              onChange={(event) => setBibleTitle(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="bible-content">内容</label>
            <textarea
              id="bible-content"
              className="textarea"
              rows={3}
              placeholder="这条设定的具体描述"
              value={bibleContent}
              onChange={(event) => setBibleContent(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="bible-aliases">别名</label>
            <input
              id="bible-aliases"
              className="input"
              aria-label="设定别名"
              placeholder="多个别名用逗号分隔"
              value={bibleAliases}
              onChange={(event) => setBibleAliases(event.target.value)}
            />
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              void handleAddBible();
            }}
            disabled={addingBible}
          >
            {addingBible ? '添加中…' : '添加'}
          </button>

          <h2>体检</h2>
          <button
            type="button"
            className="btn"
            onClick={() => {
              void handleCheck();
            }}
            disabled={checking}
          >
            {checking ? '检查中…' : '开始检查'}
          </button>
          {checkStats === null ? null : (
            <dl className="check-stats">
              <div>
                <dt>章节数</dt>
                <dd>{checkStats.chapterCount}</dd>
              </div>
              <div>
                <dt>总字数</dt>
                <dd>{checkStats.totalWords}</dd>
              </div>
              <div>
                <dt>大纲覆盖率</dt>
                <dd>{formatCoverage(checkStats.outlineCoverage)}</dd>
              </div>
              <div>
                <dt>LLM 调用次数</dt>
                <dd>{checkStats.llmCalls}</dd>
              </div>
              <div style={{ minWidth: 0 }}>
                <dt>设定覆盖</dt>
                <dd style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
                  {`共 ${checkStats.bibleUsed + checkStats.bibleUnused} 条，其中 ${
                    checkStats.bibleUsed
                  } 条在正文或大纲出现过`}
                </dd>
              </div>
            </dl>
          )}
          {checkIssues.length === 0 ? (
            checkStats === null ? null : (
              <p className="muted">没有发现问题</p>
            )
          ) : (
            <div className="stack">
              {checkIssues.map((issue, index) => (
                <div
                  className={issue.level === 'error' ? 'issue-error' : 'issue-warn'}
                  key={`${issue.level}-${index}`}
                >
                  {issue.message}
                </div>
              ))}
            </div>
          )}
          {(() => {
            if (checkStats === null) return null;
            const total = checkStats.bibleUsed + checkStats.bibleUnused;
            if (total === 0) return null;
            if (checkStats.bibleUnused === 0) {
              return (
                <div className="stack" style={{ gap: '0.5rem' }}>
                  <div className="muted">设定都在正文或大纲里出现过</div>
                </div>
              );
            }
            const unusedItems =
              bibleCoverage === null
                ? []
                : bibleCoverage
                    .slice(0, MAX_BIBLE_COVERAGE)
                    .filter((item) => item.occurrences === 0);
            const coverageTruncated =
              bibleCoverage !== null && bibleCoverage.length > MAX_BIBLE_COVERAGE;
            const shown = unusedItems.slice(0, 10);
            const rest = checkStats.bibleUnused - shown.length;
            return (
              <div className="stack" style={{ gap: '0.5rem', minWidth: 0 }}>
                <h3 style={{ margin: 0 }}>未使用的设定</h3>
                <ul
                  style={{
                    listStyle: 'none',
                    margin: 0,
                    padding: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.25rem',
                    minWidth: 0,
                  }}
                >
                  {shown.map((item, index) => (
                    <li
                      key={`bible-unused-${String(item.id)}-${index}`}
                      style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}
                    >
                      {`${item.category === '' ? '未分类' : item.category} · ${
                        item.title === '' ? UNTITLED : item.title
                      }`}
                    </li>
                  ))}
                </ul>
                {rest > 0 ? <div className="muted">{`还有 ${rest} 条`}</div> : null}
                {coverageTruncated ? (
                  <div className="muted">{`仅显示前 ${MAX_BIBLE_COVERAGE} 条`}</div>
                ) : null}
              </div>
            );
          })()}
          <h2>创作助手</h2>
          <div className="stack" style={{ gap: '0.5rem' }}>
            {assistMessages.length === 0 ? (
              <p className="muted">问问助手：下一章该怎么写？</p>
            ) : (
              assistMessages.map((message, index) => (
                <div
                  key={`assist-${index}`}
                  className={message.role === 'user' ? 'assistant-msg user' : 'assistant-msg bot'}
                >
                  {message.content === '' ? '…' : message.content}
                </div>
              ))
            )}
            {assistError === null ? null : <div className="issue-error">{assistError}</div>}
            <textarea
              className="textarea"
              rows={3}
              placeholder="问问助手：下一章该怎么写？"
              value={assistInput}
              onChange={(event) => setAssistInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  void handleAssistSend();
                }
              }}
            />
            <div className="toolbar" style={{ justifyContent: 'flex-start', gap: '0.5rem' }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  void handleAssistSend();
                }}
                disabled={assistRunning}
              >
                {assistRunning ? '思考中…' : '发送'}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setAssistMessages([]);
                  setAssistError(null);
                }}
                disabled={assistRunning}
              >
                清空
              </button>
            </div>
          </div>
        </div>
        </div>
      </div>
      {/* 阅读模式覆盖层：fixed 全屏只读，正文取 editContent（含未保存改动），不渲染编辑框。 */}
      {readerOpen && selectedChapter !== null ? (
        <div className="rd-overlay" role="dialog" aria-modal="true" aria-label="阅读模式">
          <div className="rd-bar">
            <p className="rd-title">{`第 ${seqLabel(selectedChapter.seq)} 章 ${normalizeTitle(readerTitle)}`}</p>
            <div className="rd-actions">
              <button
                type="button"
                className="btn rd-btn"
                onClick={() => {
                  if (readerPrev !== null) handleReaderGoTo(readerPrev.id);
                }}
                disabled={readerPrev === null}
              >
                上一章
              </button>
              <button
                type="button"
                className="btn rd-btn"
                onClick={() => {
                  if (readerNext !== null) handleReaderGoTo(readerNext.id);
                }}
                disabled={readerNext === null}
              >
                下一章
              </button>
              <button type="button" className="btn rd-btn rd-btn-close" onClick={handleCloseReader}>
                关闭
              </button>
            </div>
          </div>
          <div className="rd-body" tabIndex={0}>
            {readerContent.trim() === '' ? (
              <p className="rd-empty">本章暂无正文</p>
            ) : (
              <p className="rd-text">{readerContent}</p>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
