/** 单章导出纯函数的类型声明（实现见 src/lib/chapter-export.js）。 */

export type ChapterExportFormat = 'md' | 'txt';

export declare const CHAPTER_EXPORT_FORMATS: readonly ChapterExportFormat[];

/** 章节标题为空（或清洗后为空）时的兜底文件名主干。 */
export declare const CHAPTER_FILENAME_FALLBACK: string;

/** 单章导出用到的章节字段（其余字段忽略）。 */
export interface ChapterExportInput {
  title?: string | null;
  volume?: string | null;
  content?: string | null;
}

export interface ChapterExportResult {
  /** 导出正文（md 以 `# 标题` 开头，txt 以 `标题` 开头），固定以单个换行结尾。 */
  body: string;
  /** `text/markdown; charset=utf-8` 或 `text/plain; charset=utf-8`。 */
  contentType: string;
  /** 已 encodeURIComponent 的文件名，可直接放进 Content-Disposition 的 `filename*=UTF-8''`。 */
  filename: string;
  /** 纯 ASCII 兜底文件名，放进同一响应头的 `filename="..."`。 */
  asciiFilename: string;
}

/** 文件名主干清洗：剔除路径分隔符等非法字符，空标题兜底 `未命名章节`。 */
export declare function chapterFilenamePart(value: unknown): string;

/** 安全下载文件名（未做 URI 编码），形如 `风起.md`。 */
export declare function chapterExportFilename(
  chapter: ChapterExportInput | null | undefined,
  format?: string | null,
): string;

/** 渲染单章导出正文 + 响应头所需元信息。 */
export declare function buildChapterExport(
  chapter: ChapterExportInput | null | undefined,
  format?: string | null,
): ChapterExportResult;
