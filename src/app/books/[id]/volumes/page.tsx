'use client';

/**
 * 卷管理面板：把一本书的所有卷列成「卷名 · N 章 · M 字」。
 *
 * 口径：
 *   - 卷展示统计仍由 volume-stats.js 从章节算出；另有 volumes 实体表（summary / seq / volume_id）
 *     供 API GET /api/books/[id]/volumes 与后续卷级摘要等能力；
 *   - 每卷一行：formatVolumeLine 输出「卷名 · N 章 · M 字」，
 *     空卷（还没有任何章节的卷 / 没有未分卷章节时的「未分卷」占位）输出「0 章 · 0 字」；
 *   - 每卷同一行附带「定稿 X/Y 章」（formatFinalProgress：X = status === 'final' 的定稿章数，
 *     Y = 该卷总章数，空卷显示「定稿 0/0 章」），旁边再显示该卷定稿占比（formatFinalRate，如「75%」）；
 *   - 页面顶部有全书汇总行：总卷数 / 总章数 / 总字数 / 全书定稿进度（formatFinalProgress）+ 定稿占比
 *     （formatFinalRate），由 buildBookVolumeSummary(volumeList) 汇出（空书为 0 卷 · 0 章 · 0 字 · 定稿 0/0 章 · 0%）；
 *   - 改名 / 清除卷复用现有接口 PATCH /api/books/[id]/volumes（整书卷重命名，留空=清除卷），
 *     成功后重新拉一次章节，统计立即跟着更新。
 *   - 每卷可编辑「目标字数」（== volumes.target_word_count）：输入框 + 「保存目标」按钮（失焦也会保存），
 *     走已有 PATCH /api/volumes/[id] 的 targetWordCount；留空 = 清空为 null（无目标）；
 *     负数 / 小数 / 非数字等非法输入在前端拦截并就地报错，不请求接口；保存成功后本地状态同步更新；
 *   - 每卷展示「当前字数 / 目标」与进度条（computeVolumeTargetProgress）：无目标（null）只显示当前字数、
 *     不显示目标与进度条；有目标时百分比 = 当前 / 目标，进度条封顶 100%（文字可显示实际百分比），
 *     目标为 0 时避免除零（按 0%）。
 *   - 每卷可选「状态」（未设置 / planning / writing / finalized）：选项来自 VOLUME_STATUS_OPTIONS，
 *     当前值取卷实体 status（经 normalizeVolumeStatusValue 归一）；变更即 PATCH /api/volumes/[id]
 *     传 { status }（选「未设置」传 null），成功后同步本地卷实体与草稿，失败时就地报错并把下拉恢复成已保存值。
 *   - 每卷（有卷实体映射、且非「未分卷」占位）带上移 / 下移按钮：点击后用 volume-order.js 的
 *     planVolumeSeqSwap 算出两笔 { id, seq } 变更（相邻两卷 seq 互换），按顺序 PATCH /api/volumes/[id]
 *     更新 seq，成功后 refreshData 重新拉章节与卷实体；已在最前 / 最后则按钮禁用（title 给出提示），
 *     失败或边界提示统一显示在页面顶部已有的通知区域（error / notice）。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  buildBookVolumeSummary,
  buildVolumeList,
  computeVolumeTargetProgress,
  formatFinalProgress,
  formatFinalRate,
  formatVolumeLine,
  normalizeVolumeStatusValue,
  parseVolumeStatusInput,
  parseVolumeTargetInput,
  VOLUME_STATUS_OPTIONS,
} from '../../../../lib/volume-stats.js';
import { orderVolumeListItems, planVolumeSeqSwap } from '../../../../lib/volume-order.js';
import { volumeMatchKey } from '../../../../lib/volume-match.js';

type ChapterRow = {
  id: number;
  seq?: number | null;
  title?: string | null;
  volume?: string | null;
  wordCount?: number | null;
  /** 章节状态：'final' 才算定稿（统计「定稿 X/Y 章」用）。 */
  status?: string | null;
};

type VolumeEntity = {
  id: number;
  title?: string | null;
  summary?: string | null;
  matchKey?: string | null;
  /** 卷排序序号（volumes.seq，越大越靠后）；缺失 / null 时排在实体卷末尾。 */
  seq?: number | null;
  /** 卷目标字数（volumes.target_word_count）；null / 缺省 = 未设置目标。 */
  target_word_count?: number | null;
  /** 卷状态（volumes.status）：'planning' / 'writing' / 'finalized'，null = 未设置。 */
  status?: string | null;
};

/** 从卷实体列表生成「状态」下拉草稿：null / 缺省 / 非法值 → ''（未设置）。 */
function buildStatusDrafts(volumes: VolumeEntity[]): Record<number, string> {
  const drafts: Record<number, string> = {};
  for (const row of volumes) {
    drafts[row.id] = normalizeVolumeStatusValue(row.status);
  }
  return drafts;
}

/** 从卷实体列表生成「目标字数」输入框草稿：null / 缺省 → 空串（表示无目标）。 */
function buildTargetDrafts(volumes: VolumeEntity[]): Record<number, string> {
  const drafts: Record<number, string> = {};
  for (const row of volumes) {
    drafts[row.id] = typeof row.target_word_count === 'number' ? String(row.target_word_count) : '';
  }
  return drafts;
}

/**
 * 可移动卷实体（有匹配键、非「未分卷」）按 seq 升序（seq 相同按 id）排列的 id 列表。
 * 口径与 volume-order.js 的 planVolumeSeqSwap 一致，用于判断「上移 / 下移」是否已到顶 / 底（按钮禁用 + 提示）。
 */
function buildMovableVolumeIds(volumes: VolumeEntity[]): number[] {
  const rows: Array<{ id: number; seq: number }> = [];
  for (const row of volumes) {
    if (typeof row.id !== 'number' || !Number.isFinite(row.id)) continue;
    const rawKey = typeof row.matchKey === 'string' ? row.matchKey : row.title;
    if (volumeMatchKey(rawKey) === '') continue;
    const seq =
      typeof row.seq === 'number' && Number.isFinite(row.seq) ? row.seq : Number.POSITIVE_INFINITY;
    rows.push({ id: row.id, seq });
  }
  rows.sort((a, b) => (a.seq === b.seq ? a.id - b.id : a.seq - b.seq));
  return rows.map((row) => row.id);
}

/** 从错误响应里取 message / error 文案，取不到时用兜底文案。 */
function readError(payload: unknown, fallback: string): string {
  if (payload !== null && typeof payload === 'object') {
    const data = payload as { error?: unknown; message?: unknown };
    if (typeof data.error === 'string' && data.error.trim() !== '') return data.error;
    if (typeof data.message === 'string' && data.message.trim() !== '') return data.message;
  }
  return fallback;
}

function toMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export default function VolumeManagerPage() {
  const params = useParams();
  const rawId = params?.id;
  const bookId = Array.isArray(rawId) ? (rawId[0] ?? '') : (rawId ?? '');

  const [bookTitle, setBookTitle] = useState('');
  const [chapters, setChapters] = useState<ChapterRow[]>([]);
  const [volumeEntities, setVolumeEntities] = useState<VolumeEntity[]>([]);
  const [summaryDrafts, setSummaryDrafts] = useState<Record<number, string>>({});
  const [targetDrafts, setTargetDrafts] = useState<Record<number, string>>({});
  const [targetErrors, setTargetErrors] = useState<Record<number, string>>({});
  const [statusDrafts, setStatusDrafts] = useState<Record<number, string>>({});
  const [statusErrors, setStatusErrors] = useState<Record<number, string>>({});
  // 同步的在途标记：失焦保存与按钮保存可能连续触发，避免重复 PATCH（state 更新是异步的）。
  const savingTargetRef = useRef(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 卷列表：按全部章节汇总章节数与总字数，空卷（含未分卷占位）也会列出；
  // 再按卷实体 seq 排序（实体卷 seq 升序 → 无实体卷 → 未分卷固定最后）。
  const volumeList = useMemo(
    () => orderVolumeListItems(buildVolumeList(chapters), volumeEntities),
    [chapters, volumeEntities],
  );
  // 全书汇总行：总卷数 / 总章数 / 总字数 / 定稿章数 + 定稿占比（空书为 0 卷 · 0 章 · 0 字 · 0%）。
  const bookSummary = useMemo(() => buildBookVolumeSummary(volumeList), [volumeList]);

  const entityByMatchKey = useMemo(() => {
    const map = new Map<string, VolumeEntity>();
    for (const row of volumeEntities) {
      const key =
        typeof row.matchKey === 'string' && row.matchKey !== ''
          ? row.matchKey
          : volumeMatchKey(row.title);
      if (key !== '') map.set(key, row);
    }
    return map;
  }, [volumeEntities]);

  // 可移动卷实体 id 顺序：判断某卷是否已在最前 / 最后（与 planVolumeSeqSwap 的实体排序同口径）。
  const movableVolumeIds = useMemo(() => buildMovableVolumeIds(volumeEntities), [volumeEntities]);

  const loadChapters = useCallback(async (): Promise<ChapterRow[]> => {
    const res = await fetch(`/api/books/${bookId}/chapters`);
    const data: unknown = await res.json().catch(() => null);
    if (!res.ok) throw new Error(readError(data, `加载章节失败（${res.status}）`));
    const list = (data as { chapters?: unknown } | null)?.chapters;
    return Array.isArray(list) ? (list as ChapterRow[]) : [];
  }, [bookId]);

  const loadVolumeEntities = useCallback(async (): Promise<VolumeEntity[]> => {
    const res = await fetch(`/api/books/${bookId}/volumes`);
    const data: unknown = await res.json().catch(() => null);
    if (!res.ok) throw new Error(readError(data, `加载卷实体失败（${res.status}）`));
    const list = (data as { volumes?: unknown } | null)?.volumes;
    return Array.isArray(list) ? (list as VolumeEntity[]) : [];
  }, [bookId]);

  const refreshData = useCallback(async () => {
    const [list, volumes] = await Promise.all([loadChapters(), loadVolumeEntities()]);
    setChapters(list);
    setVolumeEntities(volumes);
    const drafts: Record<number, string> = {};
    for (const row of volumes) {
      drafts[row.id] = typeof row.summary === 'string' ? row.summary : '';
    }
    setSummaryDrafts(drafts);
    setTargetDrafts(buildTargetDrafts(volumes));
    setStatusDrafts(buildStatusDrafts(volumes));
  }, [loadChapters, loadVolumeEntities]);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const [bookRes, list, volumes] = await Promise.all([
          fetch(`/api/books/${bookId}`).catch(() => null),
          loadChapters(),
          loadVolumeEntities(),
        ]);
        let title = '';
        if (bookRes !== null && bookRes.ok) {
          const bookData: unknown = await bookRes.json().catch(() => null);
          const book = (bookData as { book?: { title?: unknown } } | null)?.book;
          if (typeof book?.title === 'string') title = book.title;
        }
        if (cancelled) return;
        setBookTitle(title);
        setChapters(list);
        setVolumeEntities(volumes);
        const drafts: Record<number, string> = {};
        for (const row of volumes) {
          drafts[row.id] = typeof row.summary === 'string' ? row.summary : '';
        }
        setSummaryDrafts(drafts);
        setTargetDrafts(buildTargetDrafts(volumes));
        setStatusDrafts(buildStatusDrafts(volumes));
      } catch (err) {
        if (!cancelled) setError(toMessage(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [bookId, loadChapters, loadVolumeEntities]);

  // 整书卷重命名 / 清除卷：PATCH /api/books/[id]/volumes（to 传 null 表示清除该卷）。
  const applyRenameVolume = async (from: string, to: string | null) => {
    const source = from.trim();
    if (source === '' || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/books/${bookId}/volumes`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: source, to }),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) throw new Error(readError(payload, `操作失败（${res.status}）`));
      const updatedRaw = (payload as { updated?: unknown } | null)?.updated;
      const updated = typeof updatedRaw === 'number' ? updatedRaw : 0;
      await refreshData();
      setNotice(
        to === null ? `已清除卷「${source}」（${updated} 章）` : `卷已重命名为「${to}」（${updated} 章）`,
      );
    } catch (err) {
      setError(toMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const renameVolumeByPrompt = async (volume: string) => {
    const input = window.prompt(`把卷「${volume}」重命名为：（留空=清除卷）`, volume);
    if (input === null) return;
    const next = input.trim();
    if (next === '') {
      if (!window.confirm(`确定清除卷「${volume}」吗？该卷下的章节会变为未分卷。`)) return;
      await applyRenameVolume(volume, null);
      return;
    }
    if (next === volume) return;
    await applyRenameVolume(volume, next);
  };

  const clearVolume = async (volume: string) => {
    if (!window.confirm(`确定清除卷「${volume}」吗？该卷下的章节会变为未分卷。`)) return;
    await applyRenameVolume(volume, null);
  };

  const saveVolumeSummary = async (volumeId: number) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const summary = summaryDrafts[volumeId] ?? '';
      const res = await fetch(`/api/volumes/${volumeId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ summary: summary.trim() === '' ? null : summary }),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) throw new Error(readError(payload, `保存卷简介失败（${res.status}）`));
      await refreshData();
      setNotice('卷简介已保存');
    } catch (err) {
      setError(toMessage(err));
    } finally {
      setBusy(false);
    }
  };

  // 保存每卷目标字数：PATCH /api/volumes/[id] 传 targetWordCount（null = 清空目标）。
  // 非法输入（负数 / 小数 / 非数字）在前端就地报错，不发请求；成功后同步本地卷实体与草稿。
  const saveVolumeTarget = async (volumeId: number) => {
    if (busy || savingTargetRef.current) return;
    const raw = targetDrafts[volumeId] ?? '';
    const parsed = parseVolumeTargetInput(raw);
    if (!parsed.ok) {
      setTargetErrors((prev) => ({ ...prev, [volumeId]: parsed.error }));
      return;
    }
    const entity = volumeEntities.find((row) => row.id === volumeId);
    const currentTarget =
      entity !== undefined && typeof entity.target_word_count === 'number'
        ? entity.target_word_count
        : null;
    // 草稿与已保存值一致时不发请求（按钮保存与失焦保存共用，避免重复 PATCH）
    if (parsed.value === currentTarget) {
      setTargetErrors((prev) => {
        if (prev[volumeId] === undefined) return prev;
        const next = { ...prev };
        delete next[volumeId];
        return next;
      });
      return;
    }
    setBusy(true);
    savingTargetRef.current = true;
    setError(null);
    setNotice(null);
    setTargetErrors((prev) => {
      if (prev[volumeId] === undefined) return prev;
      const next = { ...prev };
      delete next[volumeId];
      return next;
    });
    try {
      const res = await fetch(`/api/volumes/${volumeId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetWordCount: parsed.value }),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) throw new Error(readError(payload, `保存目标字数失败（${res.status}）`));
      const updated = (payload as { volume?: VolumeEntity } | null)?.volume;
      if (updated !== undefined && typeof updated.id === 'number') {
        setVolumeEntities((prev) =>
          prev.map((row) => (row.id === updated.id ? { ...row, ...updated } : row)),
        );
        setTargetDrafts((prev) => ({
          ...prev,
          [updated.id]:
            typeof updated.target_word_count === 'number' ? String(updated.target_word_count) : '',
        }));
      } else {
        await refreshData();
      }
      setNotice(parsed.value === null ? '已清除卷目标字数' : `卷目标字数已保存（${parsed.value} 字）`);
    } catch (err) {
      setError(toMessage(err));
    } finally {
      savingTargetRef.current = false;
      setBusy(false);
    }
  };

  // 保存卷状态：PATCH /api/volumes/[id] 传 status（选「未设置」传 null）。
  // 下拉选中值先落本地草稿立即回显；非法值在前端拦截不发请求；失败时把草稿恢复成已保存值并就地报错。
  const saveVolumeStatus = async (volumeId: number, rawValue: string) => {
    const entity = volumeEntities.find((row) => row.id === volumeId);
    const currentStatus = normalizeVolumeStatusValue(entity?.status);
    const parsed = parseVolumeStatusInput(rawValue);
    if (!parsed.ok) {
      setStatusDrafts((prev) => ({ ...prev, [volumeId]: currentStatus }));
      setStatusErrors((prev) => ({ ...prev, [volumeId]: parsed.error }));
      return;
    }
    const nextValue = parsed.value === null ? '' : parsed.value;
    setStatusDrafts((prev) => ({ ...prev, [volumeId]: nextValue }));
    // 选中的值与已保存值一致时不发请求
    if (nextValue === currentStatus) {
      setStatusErrors((prev) => {
        if (prev[volumeId] === undefined) return prev;
        const next = { ...prev };
        delete next[volumeId];
        return next;
      });
      return;
    }
    if (busy) {
      setStatusDrafts((prev) => ({ ...prev, [volumeId]: currentStatus }));
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    setStatusErrors((prev) => {
      if (prev[volumeId] === undefined) return prev;
      const next = { ...prev };
      delete next[volumeId];
      return next;
    });
    try {
      const res = await fetch(`/api/volumes/${volumeId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: parsed.value }),
      });
      const payload: unknown = await res.json().catch(() => null);
      if (!res.ok) throw new Error(readError(payload, `保存卷状态失败（${res.status}）`));
      const updated = (payload as { volume?: VolumeEntity } | null)?.volume;
      if (updated !== undefined && typeof updated.id === 'number') {
        setVolumeEntities((prev) =>
          prev.map((row) => (row.id === updated.id ? { ...row, ...updated } : row)),
        );
        setStatusDrafts((prev) => ({
          ...prev,
          [updated.id]: normalizeVolumeStatusValue(updated.status),
        }));
      } else {
        await refreshData();
      }
      setNotice(parsed.value === null ? '已清除卷状态' : `卷状态已保存（${parsed.value}）`);
    } catch (err) {
      // 失败（含 400 非法值 / 404 / 网络错误）：下拉恢复成已保存值，并在该卷下方就地报错
      setStatusDrafts((prev) => ({ ...prev, [volumeId]: currentStatus }));
      setStatusErrors((prev) => ({ ...prev, [volumeId]: toMessage(err) }));
      setError(toMessage(err));
    } finally {
      setBusy(false);
    }
  };

  // 卷上移 / 下移：planVolumeSeqSwap 算出两笔 { id, seq }（相邻两卷 seq 互换），按顺序 PATCH /api/volumes/[id]，
  // 成功后用 refreshData 重新拉章节与卷实体（统计与排序跟着更新）。
  // 已在最前 / 最后 / 未分卷 / 找不到卷时不静默失败：把 plan 返回的 error 文案显示在顶部通知区域。
  const moveVolume = async (volumeId: number, direction: 'up' | 'down') => {
    if (busy) return;
    const plan = planVolumeSeqSwap(volumeEntities, volumeId, direction);
    if (!Array.isArray(plan)) {
      setError(null);
      setNotice(plan.error);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      for (const step of plan) {
        const res = await fetch(`/api/volumes/${step.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ seq: step.seq }),
        });
        const payload: unknown = await res.json().catch(() => null);
        if (!res.ok) throw new Error(readError(payload, `调整卷顺序失败（${res.status}）`));
      }
      await refreshData();
      setNotice(direction === 'up' ? '卷已上移' : '卷已下移');
    } catch (err) {
      // 失败（含第一笔已落库、第二笔失败）时文案进顶部通知区域，并回读服务端最新顺序，避免本地状态与库不一致。
      setError(toMessage(err));
      await refreshData().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="workspace volume-manager-panel">
      <div className="toolbar">
        <div className="stack" style={{ gap: '0.35rem' }}>
          <Link href={`/books/${bookId}`}>返回书籍</Link>
          <h1 className="page-title">卷管理{bookTitle === '' ? '' : `：${bookTitle}`}</h1>
        </div>
      </div>

      {error !== null ? <p className="error">{error}</p> : null}
      {notice !== null ? <p className="muted">{notice}</p> : null}

      {/* 全书汇总行：总卷数 / 总章数 / 总字数 / 全书定稿进度 + 定稿占比（空书：0 卷 · 0 章 · 0 字 · 定稿 0/0 章 · 0%）。 */}
      {loading ? null : (
        <section className="volume-manager-summary">
          <p className="volume-manager-summary-line">
            全书汇总：共 {bookSummary.volumeCount} 卷 · {bookSummary.chapterCount} 章 ·{' '}
            {bookSummary.wordCount} 字 · {formatFinalProgress(bookSummary)} · 定稿占比{' '}
            {bookSummary.finalRate}
          </p>
        </section>
      )}

      {loading ? (
        <p className="muted">加载中…</p>
      ) : (
        <ul className="volume-manager-list">
          {volumeList.map((item) => {
            const entity =
              item.volume === '' ? undefined : entityByMatchKey.get(volumeMatchKey(item.volume));
            const volumeId = entity?.id;
            // 上移 / 下移是否可点：看该卷在可移动卷实体顺序里的位置（已在最前 / 最后则禁用）。
            const moveIndex = volumeId === undefined ? -1 : movableVolumeIds.indexOf(volumeId);
            const canMoveUp = moveIndex > 0;
            const canMoveDown = moveIndex >= 0 && moveIndex < movableVolumeIds.length - 1;
            // 目标字数进度：无目标只显示当前字数（不显示目标与进度条），有目标显示「当前 / 目标」+ 进度条。
            const targetProgress = computeVolumeTargetProgress(
              item.wordCount,
              entity?.target_word_count ?? null,
            );
            return (
            <li
              key={item.volume === '' ? '__ungrouped__' : `volume-${item.volume}`}
              className="volume-manager-item"
            >
              <div className="volume-manager-row">
                <span className="volume-manager-line">{formatVolumeLine(item)}</span>
                {/* 定稿进度：定稿章数 / 该卷总章数；空卷显示「定稿 0/0 章」。formatVolumeLine 格式保持不变。 */}
                <span className="volume-manager-final muted">{formatFinalProgress(item)}</span>
                {/* 该卷定稿占比：四舍五入取整（如 2/3 → 「67%」），空卷（0/0）显示「0%」。 */}
                <span className="volume-manager-rate muted">
                  {formatFinalRate(item.finalCount, item.chapterCount)}
                </span>
                {item.volume === '' ? null : (
                  <span className="volume-manager-actions">
                    {/* 上移 / 下移：按卷实体 seq 与相邻卷互换（planVolumeSeqSwap）；已在最前 / 最后则禁用并给出提示。 */}
                    {volumeId === undefined ? null : (
                      <>
                        <button
                          type="button"
                          className="btn btn-ghost volume-manager-move-up"
                          aria-label={`上移 ${item.volume}`}
                          title={canMoveUp ? '上移' : '已在最前，无法上移'}
                          disabled={busy || !canMoveUp}
                          onClick={() => {
                            void moveVolume(volumeId, 'up');
                          }}
                        >
                          上移
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost volume-manager-move-down"
                          aria-label={`下移 ${item.volume}`}
                          title={canMoveDown ? '下移' : '已在最后，无法下移'}
                          disabled={busy || !canMoveDown}
                          onClick={() => {
                            void moveVolume(volumeId, 'down');
                          }}
                        >
                          下移
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="btn btn-ghost"
                      disabled={busy}
                      onClick={() => {
                        void renameVolumeByPrompt(item.volume);
                      }}
                    >
                      改名
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger"
                      disabled={busy}
                      onClick={() => {
                        void clearVolume(item.volume);
                      }}
                    >
                      清除卷
                    </button>
                  </span>
                )}
              </div>
              {item.empty ? (
                <p className="muted">空卷：还没有章节（0 章 · 0 字）</p>
              ) : (
                <p className="muted">{item.chapters.map((row) => row.title ?? `#${row.id}`).join('、')}</p>
              )}
              {volumeId === undefined ? null : (
                <div className="volume-manager-target">
                  <div className="volume-manager-target-progress">
                    <span className="volume-manager-target-text">{targetProgress.text}</span>
                    {targetProgress.hasTarget ? (
                      <progress
                        className="volume-manager-target-bar"
                        max={100}
                        value={targetProgress.barPercent}
                      />
                    ) : null}
                  </div>
                  <div className="volume-manager-target-edit">
                    <label className="volume-manager-target-label" htmlFor={`vol-target-${volumeId}`}>
                      目标字数
                    </label>
                    <input
                      id={`vol-target-${volumeId}`}
                      className="volume-manager-target-input"
                      type="text"
                      inputMode="numeric"
                      placeholder="留空表示无目标"
                      disabled={busy}
                      value={targetDrafts[volumeId] ?? ''}
                      onChange={(event) => {
                        const value = event.target.value;
                        setTargetDrafts((prev) => ({ ...prev, [volumeId]: value }));
                      }}
                      onBlur={() => {
                        void saveVolumeTarget(volumeId);
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-ghost"
                      disabled={busy}
                      onClick={() => {
                        void saveVolumeTarget(volumeId);
                      }}
                    >
                      保存目标
                    </button>
                  </div>
                  {targetErrors[volumeId] === undefined ? null : (
                    <p className="error">{targetErrors[volumeId]}</p>
                  )}
                </div>
              )}
              {volumeId === undefined ? null : (
                <div className="volume-manager-status">
                  <label className="volume-manager-status-label" htmlFor={`vol-status-${volumeId}`}>
                    状态
                  </label>
                  <select
                    id={`vol-status-${volumeId}`}
                    className="volume-manager-status-select"
                    disabled={busy}
                    value={statusDrafts[volumeId] ?? normalizeVolumeStatusValue(entity?.status)}
                    onChange={(event) => {
                      void saveVolumeStatus(volumeId, event.target.value);
                    }}
                  >
                    {VOLUME_STATUS_OPTIONS.map((option) => (
                      <option
                        key={option.value === '' ? '__unset__' : option.value}
                        value={option.value}
                      >
                        {option.label}
                      </option>
                    ))}
                  </select>
                  {statusErrors[volumeId] === undefined ? null : (
                    <p className="error">{statusErrors[volumeId]}</p>
                  )}
                </div>
              )}
              {volumeId === undefined ? null : (
                <div className="volume-manager-summary-edit">
                  <label className="volume-manager-summary-label" htmlFor={`vol-summary-${volumeId}`}>
                    卷简介
                  </label>
                  <textarea
                    id={`vol-summary-${volumeId}`}
                    className="volume-manager-summary-input"
                    rows={3}
                    disabled={busy}
                    value={summaryDrafts[volumeId] ?? ''}
                    placeholder="本卷剧情目标、人物弧光、回收的伏笔…"
                    onChange={(event) => {
                      const value = event.target.value;
                      setSummaryDrafts((prev) => ({ ...prev, [volumeId]: value }));
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-ghost"
                    disabled={busy}
                    onClick={() => {
                      void saveVolumeSummary(volumeId);
                    }}
                  >
                    保存简介
                  </button>
                </div>
              )}
            </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
