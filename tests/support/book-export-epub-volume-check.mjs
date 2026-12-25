import { register } from 'node:module';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve as resolvePath } from 'node:path';

/**
 * 由 tests/book-export-epub-volume.test.mjs 以 `node --experimental-strip-types` 子进程运行：
 * 注册极简 loader 解析 `@/` 别名，真实落库（建书 + 卷实体含 summary / coverPath + 带卷章节），
 * 再直接调用 GET /api/books/[id]/export?format=epub 路由，把 EPUB 以 base64 传出，
 * 供上层测试解压断言 volume-N.xhtml 里的卷扉页简介段落与卷封面图片。
 */
const srcRoot = fileURLToPath(new URL('../../src', import.meta.url));
const loaderSource = `
import { pathToFileURL } from 'node:url';
import { resolve as resolvePath } from 'node:path';
const root = ${JSON.stringify(srcRoot)};
export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('@/')) {
    return { url: pathToFileURL(resolvePath(root, specifier.slice(2))).href, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
`;
register(`data:text/javascript,${encodeURIComponent(loaderSource)}`);
process.env.LINGWEN_DB_PATH = ':memory:';

const db = await import('../../src/lib/db.js');
const repo = await import('../../src/lib/repo.js');
const volumeEntity = await import('../../src/lib/volume-entity.js');
const route = await import(
  pathToFileURL(resolvePath(srcRoot, 'app/api/books/[id]/export/route.ts')).href
);

db.initDb(':memory:');

const book = repo.createBook({ title: '卷扉页书', author: '灵文', summary: '整书简介。' });
repo.createChapter({
  bookId: book.id,
  title: '起点',
  volume: '第一卷 风起',
  content: '第一章正文。',
});
repo.createChapter({
  bookId: book.id,
  title: '风来',
  volume: '第一卷 风起',
  content: '第二章正文。',
});
repo.createChapter({
  bookId: book.id,
  title: '云涌',
  volume: '第二卷 云涌',
  content: '第三章正文。',
});

// 卷实体：给第一卷写入含空行的简介（空行分段），第二卷保持无简介。
const volumeRows = volumeEntity.listVolumeEntities(book.id);
const first = volumeRows.find((row) => row.matchKey === '第一卷 风起');
if (first === undefined) throw new Error('未找到第一卷实体');
volumeEntity.updateVolumeEntity(first.id, { summary: '风起于青萍之末。\n\n少年负剑出山。' });
const second = volumeRows.find((row) => row.matchKey === '第二卷 云涌');
if (second === undefined) throw new Error('未找到第二卷实体');

// —— 卷封面 fixture：真实写一张 1x1 PNG 到项目根（data/*.tmp 已被 .gitignore 忽略），
// 第一卷指向存在的图片（应进 EPUB 的 OEBPS/images/），第二卷指向不存在的文件（应跳过但不报错）。
const COVER_DIR = 'data/cover-fixtures.tmp';
const COVER_PATH = `${COVER_DIR}/vol1.png`;
const MISSING_COVER_PATH = `${COVER_DIR}/not-exists.png`;
const COVER_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
  'base64',
);
mkdirSync(COVER_DIR, { recursive: true });
writeFileSync(COVER_PATH, COVER_PNG);
volumeEntity.updateVolumeEntity(first.id, { coverPath: COVER_PATH });
volumeEntity.updateVolumeEntity(second.id, { coverPath: MISSING_COVER_PATH });

// 回归用：无卷书。
const plainBook = repo.createBook({ title: '无卷书' });
repo.createChapter({ bookId: plainBook.id, title: '独章', content: '平铺正文。' });

/**
 * 调用整书导出路由，拆出状态码 / 响应头 / 响应体（成功响应 body 以 base64 传出）。
 * @param {number} bookId
 * @param {string} query
 */
async function exportBook(bookId, query = '') {
  const rawId = String(bookId);
  const request = new Request(`http://localhost/api/books/${rawId}/export${query}`, {
    method: 'GET',
  });
  const response = await route.GET(request, { params: Promise.resolve({ id: rawId }) });
  const buffer = Buffer.from(await response.arrayBuffer());
  return {
    status: response.status,
    contentType: response.headers.get('content-type') ?? '',
    disposition: response.headers.get('content-disposition') ?? '',
    base64: buffer.toString('base64'),
  };
}

const aggregate = repo.getBookExport(book.id);
let epub = null;
let plainEpub = null;
try {
  epub = await exportBook(book.id, '?format=epub');
  plainEpub = await exportBook(plainBook.id, '?format=epub');
} finally {
  // 清理本次验收的临时封面目录（不在仓库里留验证产物）。
  rmSync(COVER_DIR, { recursive: true, force: true });
}
const result = {
  volumeTitles: Array.isArray(aggregate?.volumes)
    ? aggregate.volumes.map((row) => row.title)
    : null,
  volumesSummary: Array.isArray(aggregate?.volumes)
    ? aggregate.volumes.map((row) => row.summary ?? null)
    : null,
  volumesCoverPath: Array.isArray(aggregate?.volumes)
    ? aggregate.volumes.map((row) => row.coverPath ?? null)
    : null,
  coverPath: COVER_PATH,
  epub,
  plainEpub,
};

process.stdout.write(`${JSON.stringify(result)}\n`);
