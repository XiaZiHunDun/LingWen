/** 章节 Markdown 预览纯函数（实现见 src/lib/markdown-preview.js）。 */

/** 将 Markdown 正文转为可安全 innerHTML 的 HTML 片段（外层含 `markdown-preview-root`）。 */
export declare function renderMarkdownPreview(markdown: unknown): string;