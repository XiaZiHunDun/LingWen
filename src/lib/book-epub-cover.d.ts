/** EPUB 卷封面纯函数的类型声明（实现见 src/lib/book-epub-cover.js）。 */

/**
 * 按扩展名判定图片 media type。
 *
 * `.jpg` / `.jpeg` → `image/jpeg`，`.png` → `image/png`，`.webp` → `image/webp`，
 * `.gif` → `image/gif`（大小写不敏感）；未知扩展名 / 无扩展名 → `application/octet-stream`。
 */
export declare function coverMediaTypeFromPath(relativePath: unknown): string;

/**
 * 卷扉页封面 `<img>` 标签（XHTML 自闭合）：`src` 与 `alt` 均做 XML 属性转义，
 * `alt` 取卷标题。返回形如 `<img src="…" alt="…"/>` 的字符串。
 */
export declare function buildVolumeCoverImgTag(
  href: unknown,
  volumeTitle: unknown,
): string;

/**
 * 把封面 `<img>` 插入卷扉页 `<h1>` 之前。
 *
 * `coverHref` 为空字符串 / 只含空白 / null / undefined / 非字符串时，原样返回 `titlePageHtml`。
 * `volumeTitle` 缺省时 alt 取 `<h1>` 内文；片段里没有 `<h1>` 时退化为插到首个 `<section …>`
 * 开标签之后，仍找不到则前置。
 */
export declare function enrichVolumeTitlePageHtml(
  titlePageHtml: unknown,
  coverHref: unknown,
  volumeTitle?: unknown,
): string;
