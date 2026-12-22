import { initDb } from '@/lib/db.js';
import { getChapter, getChapterRevision } from '@/lib/repo.js';

/** 解析路由段的 id：必须是有限整数，否则返回 null（调用方回 400）。 */
function parseId(raw: string): number | null {
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value)) return null;
  return value;
}

/** 版本行所属章节 id 归一为数字；无法归一返回 null。 */
function revisionChapterId(value: unknown): number | null {
  const num = Number(value);
  if (!Number.isFinite(num) || !Number.isInteger(num)) return null;
  return num;
}

/** 标题片段：去掉文件名非法字符，空则兜底「未命名章节」。 */
function filenamePart(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  const cleaned = raw.replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '');
  return cleaned === '' ? '未命名章节' : cleaned;
}

/** 版本时间片段：'YYYY-MM-DD HH:MM:SS' → 'YYYY-MM-DD-HHmmss'。 */
function timestampPart(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  const matched = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(raw);
  if (matched === null) return raw.replace(/[^0-9A-Za-z]+/g, '-').replace(/^-+|-+$/g, '');
  return `${matched[1]}-${matched[2]}-${matched[3]}-${matched[4]}${matched[5]}${matched[6]}`;
}

/** 错误响应：JSON + 指定状态码。 */
function jsonError(error: string, status: number): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

/**
 * GET /api/chapters/[id]/revisions/[revisionId]/export —— 导出单条版本快照为 Markdown。
 *
 * - 成功 200：Content-Type 为 text/markdown; charset=utf-8，响应体即快照 content；
 * - 章节 id 非法 → 400 { error }；
 * - 章节不存在 / 版本不存在 / 版本不属于该章节 → 404 { error }。
 */
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string; revisionId: string }> },
) {
  initDb();
  try {
    const { id, revisionId } = await params;
    const chapterId = parseId(id);
    if (chapterId === null) {
      return jsonError('id 非法：必须是数字', 400);
    }

    const chapter = getChapter(chapterId);
    if (chapter === undefined) {
      return jsonError('章节不存在', 404);
    }

    const revision = getChapterRevision(revisionId);
    if (revision === undefined || revisionChapterId(revision.chapterId) !== chapterId) {
      return jsonError('版本不存在', 404);
    }

    const content = typeof revision.content === 'string' ? revision.content : '';
    const filename = encodeURIComponent(
      `${filenamePart(chapter.title)}-${timestampPart(revision.createdAt)}.md`,
    );

    return new Response(content, {
      status: 200,
      headers: {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Disposition': `attachment; filename*=UTF-8''${filename}`,
      },
    });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : String(err), 500);
  }
}
