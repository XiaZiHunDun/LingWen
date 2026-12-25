import { readFileSync, statSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { initDb } from '@/lib/db.js';
import { getBookExport } from '@/lib/repo.js';
import { buildBookExport } from '@/lib/book-export.js';
import { buildBookDocx } from '@/lib/book-docx.js';
import { buildBookEpub } from '@/lib/book-epub.js';
import { coverMediaTypeFromPath } from '@/lib/book-epub-cover.js';

/** 支持的导出格式。 */
type ExportFormat = 'md' | 'txt' | 'docx' | 'epub';

/** 传给 buildBookEpub 的卷封面条目（options.volumeCovers）。 */
interface VolumeCoverInput {
  matchKey: string;
  href: string;
  data: Buffer;
  mediaType: string;
}

/** 解析路由段的 id：必须是有限整数，否则返回 null（调用方回 400）。 */
function parseId(raw: string): number | null {
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value)) return null;
  return value;
}

/** 取相对路径的扩展名（小写、含点；无扩展名返回空串）。 */
function extensionOf(relativePath: string): string {
  const base = relativePath.slice(relativePath.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot).toLowerCase();
}

/**
 * 同步读取卷封面图片（路径相对项目根）。
 *
 * 文件不存在 / 不是普通文件 / 读取失败一律返回 null——调用方跳过该卷封面，不得让导出失败。
 */
function readCoverBuffer(relativePath: string): Buffer | null {
  try {
    const absolute = resolvePath(process.cwd(), relativePath);
    if (!statSync(absolute).isFile()) return null;
    const buffer = readFileSync(absolute);
    return buffer.length > 0 ? buffer : null;
  } catch {
    return null;
  }
}

/**
 * 把 aggregate.volumes 的 coverPath 组装成 buildBookEpub 的 volumeCovers：
 * 逐卷读图，缺失 / 空文件的卷直接跳过；href 固定在包内 `images/` 下
 * （用卷下标命名，避免不同卷的同名封面互相覆盖）。
 */
function readVolumeCovers(rows: unknown): VolumeCoverInput[] {
  const list = Array.isArray(rows) ? rows : [];
  const covers: VolumeCoverInput[] = [];
  list.forEach((row, index) => {
    if (row === null || typeof row !== 'object') return;
    const source = row as Record<string, unknown>;
    const coverPath = typeof source.coverPath === 'string' ? source.coverPath.trim() : '';
    if (coverPath === '') return;
    const matchKey =
      typeof source.matchKey === 'string' && source.matchKey.trim() !== ''
        ? source.matchKey
        : typeof source.match_key === 'string' && source.match_key.trim() !== ''
          ? source.match_key
          : typeof source.title === 'string'
            ? source.title
            : '';
    if (matchKey.trim() === '') return;
    const data = readCoverBuffer(coverPath);
    if (data === null) return;
    covers.push({
      matchKey,
      href: `images/volume-cover-${index + 1}${extensionOf(coverPath)}`,
      data,
      mediaType: coverMediaTypeFromPath(coverPath),
    });
  });
  return covers;
}

/** JSON 错误响应。 */
function jsonError(message: string, status: number): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

/**
 * GET /api/books/[id]/export?format=md|txt —— 导出整本书。
 *
 * 数据聚合交给 repo.getBookExport（book + 按 seq ASC, id ASC 的章节 + 章数 + 总字数
 * + 大纲 / 设定集 / 卷实体），文本拼装交给 book-export.buildBookExport，
 * EPUB 由 book-epub.buildBookEpub 拼装（卷实体 summary 用于卷扉页，卷封面按 coverPath
 * 读文件后打包进包内 images/），路由层只做参数校验与响应封装。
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
    const rawFormat = searchParams.get('format');
    // docx / epub 走二进制分支；txt 为纯文本；非法值（含未知值）一律回落到 md。
    const format: ExportFormat =
      rawFormat === 'docx'
        ? 'docx'
        : rawFormat === 'epub'
          ? 'epub'
          : rawFormat === 'txt'
            ? 'txt'
            : 'md';

    // include=outline,bible：逗号分隔，含 outline / bible 即开启对应附录；
    // 未知值忽略，缺省（或空串）不加附录。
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
      volumes: aggregate.volumes,
    };

    if (format === 'epub') {
      // 卷封面：只在这里（format=epub 分支）把 coverPath 读成字节，缺文件即跳过。
      const volumeCovers = readVolumeCovers(aggregate.volumes);
      const { buffer, contentType, filename } = buildBookEpub(input, {
        ...options,
        volumeCovers,
      });

      return new Response(new Uint8Array(buffer), {
        headers: {
          'Content-Type': contentType,
          'Content-Disposition': `attachment; filename*=UTF-8''${filename}`,
        },
      });
    }

    if (format === 'docx') {
      const { buffer, contentType, filename } = buildBookDocx(input, options);

      return new Response(new Uint8Array(buffer), {
        headers: {
          'Content-Type': contentType,
          'Content-Disposition': `attachment; filename*=UTF-8''${filename}`,
        },
      });
    }

    const { body, contentType, filename } = buildBookExport(input, format, options);

    return new Response(body, {
      headers: {
        'Content-Type': contentType,
        'Content-Disposition': `attachment; filename*=UTF-8''${filename}`,
      },
    });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : String(err), 500);
  }
}
