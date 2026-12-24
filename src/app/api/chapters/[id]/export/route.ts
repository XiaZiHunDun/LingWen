import { buildChapterExport } from '@/lib/chapter-export.js';
import { initDb } from '@/lib/db.js';
import { getChapter } from '@/lib/repo.js';

/** 解析路由段的 id：必须是有限整数，否则返回 null（调用方回 400）。 */
function parseId(raw: string): number | null {
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value)) return null;
  return value;
}

/** 错误响应：JSON 错误体 + 指定状态码（与版本快照导出同口径）。 */
function jsonError(error: string, status: number): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

/**
 * GET /api/chapters/[id]/export?format=md|txt —— 导出单章 Markdown（缺省 / 非法 format 都按 md）。
 *
 * 响应头 Content-Disposition 同时带两套文件名：`filename="..."` 纯 ASCII 兜底（老客户端）+ 
 * `filename*=UTF-8''...` RFC 5987 编码的 `<章节标题>.<ext>`（现代浏览器优先使用）。
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  initDb();
  try {
    const { id } = await params;
    const chapterId = parseId(id);
    if (chapterId === null) {
      return jsonError('id 非法：必须是数字', 400);
    }

    const chapter = getChapter(chapterId);
    if (!chapter) {
      return jsonError('章节不存在', 404);
    }

    // 与整书导出同口径：只有 'txt' 才按 txt，其余（含缺省、非法值）都是 md。
    const rawFormat = new URL(req.url).searchParams.get('format');
    const { body, contentType, filename, asciiFilename } = buildChapterExport(chapter, rawFormat);

    return new Response(body, {
      headers: {
        'Content-Type': contentType,
        'Content-Disposition': `attachment; filename="${asciiFilename}"; filename*=UTF-8''${filename}`,
      },
    });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : String(err), 500);
  }
}
