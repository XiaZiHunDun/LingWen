/** EPUB 卷扉页纯函数的类型声明（实现见 src/lib/book-epub-volume.js）。 */

/** volumes 实体行：兼容 repo 行映射后的 matchKey 与原始列名 match_key。 */
export interface VolumeSummaryRow {
  id?: number;
  seq?: number | null;
  title?: string | null;
  matchKey?: string | null;
  match_key?: string | null;
  summary?: string | null;
  [key: string]: unknown;
}

export declare function lookupVolumeSummary(
  volumeName: unknown,
  volumesRows: unknown,
): string | null;

export interface VolumeTitlePageInput {
  /** 卷名（扉页 `<h1>`，内部会转义）。 */
  volumeTitle?: unknown;
  /** 卷简介（空行分段，每段一个 `<p>`；空白 / 缺失时整段省略）。 */
  volumeSummary?: unknown;
  /** 可选书名，作为副标题输出在卷名之后。 */
  bookTitle?: unknown;
}

export declare function buildVolumeTitlePageHtml(
  input?: VolumeTitlePageInput | null,
): string;
