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
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  buildBookVolumeSummary,
  buildVolumeList,
  formatFinalProgress,
  formatFinalRate,
  formatVolumeLine,
} from '../../../../lib/volume-stats.js';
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
};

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
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 卷列表：按全部章节汇总章节数与总字数，空卷（含未分卷占位）也会列出。
  const volumeList = useMemo(() => buildVolumeList(chapters), [chapters]);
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
