import { initDb } from '@/lib/db.js';
import { getBookExport } from '@/lib/repo.js';
import { buildBookMdBundleZip } from '@/lib/book-md-bundle.js';

/** 解析路由段的 id：必须是有限整数，否则返回 null（调用方回 400）。 */
function parseId(raw: string): number | null {
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value)) return null;
  return value;
}

/** JSON 错误响应。 */
function jsonError(message: string, status: number): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

/**
 * GET /api/books/[id]/export/bundle?format=zip —— 导出整本书的 Markdown 包（ZIP）。
 *
 * 包内结构：`README.md`（书目信息 + 章节索引）+ 每章独立 `.md`（与单章导出同排版）
 * + 按需生成的 `appendix-outline.md` / `appendix-bible.md`。
 * format 只支持 zip；缺省或其它值（含未知值）一律回落到 zip（与单章 / 整书导出「非法值回落默认格式」同口径）。
 * include=outline,bible 的解析与整书导出一致；id 非法 → 400，书不存在 → 404。
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  initDb();
  try {
    const { id } = await params;
    const bookId = parseId(id);
    if (bookId === null) {
      return jsonError('id 非法：必须是数字', 400);
    }

    const aggregate = getBookExport(bookId);
    if (aggregate === undefined) {
      return jsonError('书籍不存在', 404);
    }

    const searchParams = new URL(req.url).searchParams;
    // include=outline,bible：逗号分隔，含 outline / bible 即开启对应附录；未知值忽略。
    const includeValues = (searchParams.get('include') ?? '')
      .split(',')
      .map((item) => item.trim());
    const options = {
      includeOutline: includeValues.includes('outline'),
      includeBible: includeValues.includes('bible'),
    };
    const input = {
      book: aggregate.book,
      chapters: aggregate.chapters,
      outlines: aggregate.outlines,
      bible: aggregate.bible,
    };

    const { buffer, contentType, filename, asciiFilename } = buildBookMdBundleZip(
      input,
      options,
    );

    return new Response(new Uint8Array(buffer), {
      headers: {
        'Content-Type': contentType,
        'Content-Disposition': `attachment; filename="${asciiFilename}"; filename*=UTF-8''${filename}`,
      },
    });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : String(err), 500);
  }
}
