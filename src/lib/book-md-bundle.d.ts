/** 整书 Markdown 包（多文件 + ZIP）导出纯函数的类型声明（实现见 src/lib/book-md-bundle.js）。 */

export declare const BUNDLE_CONTENT_TYPE: string;
export declare const BUNDLE_README: string;
export declare const BUNDLE_CHAPTER_DIR: string;
export declare const BUNDLE_VOLUME_DIR: string;
export declare const BUNDLE_OUTLINE_FILE: string;
export declare const BUNDLE_BIBLE_FILE: string;

export interface BookMdBundleInput {
  book?: {
    title?: string | null;
    genre?: string | null;
    summary?: string | null;
    description?: string | null;
  } | null;
  chapters?: unknown;
  outlines?: unknown;
  bible?: unknown;
}

export interface BookMdBundleOptions {
  includeOutline?: boolean;
  includeBible?: boolean;
}

export interface BookMdBundleFile {
  /** ZIP 内路径（纯 ASCII），例如 `README.md` / `chapters/001.md` / `volumes/01/001.md`。 */
  name: string;
  /** UTF-8 文本内容。 */
  content: string;
}

export interface BookMdBundleResult {
  files: BookMdBundleFile[];
  chapterCount: number;
  wordCount: number;
}

export interface BookMdBundleZipResult {
  buffer: Buffer;
  contentType: string;
  /** 已 encodeURIComponent 的文件名（`<书名>-md.zip`），可放进 `filename*=UTF-8''`。 */
  filename: string;
  /** 纯 ASCII 兜底文件名，放进 `filename="..."`。 */
  asciiFilename: string;
  fileCount: number;
  chapterCount: number;
  wordCount: number;
}

export declare function buildBookMdBundle(
  input?: BookMdBundleInput | null,
  options?: BookMdBundleOptions | null,
): BookMdBundleResult;

export declare function buildBookMdBundleZip(
  input?: BookMdBundleInput | null,
  options?: BookMdBundleOptions | null,
): BookMdBundleZipResult;
