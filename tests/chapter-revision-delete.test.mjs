import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { closeDb, initDb } from '../src/lib/db.js';
import {
  REVISION_DELETE_CHAPTER_NOT_FOUND,
  REVISION_DELETE_LAST_ONE,
  REVISION_DELETE_NOT_FOUND,
  createBook,
  createChapter,
  createChapterRevision,
  deleteChapterRevision,
  listChapterRevisions,
} from '../src/lib/repo.js';

/**
 * db.js 采用单例连接：每个用例先 closeDb()，再 initDb(':memory:') 打开全新内存库，
 * 用例结束后再 closeDb()（与 tests/chapter-version.test.mjs 写法一致）。
 *
 * @param {import('node:test').TestContext} t
 * @returns {{ bookId: number, chapterId: number }}
 */
function freshChapter(t) {
  closeDb();
  initDb(':memory:');
  t.after(() => closeDb());
  const book = createBook({ title: '版本删除测试' });
  const chapter = createChapter({ bookId: book.id, title: '第一章', content: '初始正文' });
  return { bookId: book.id, chapterId: chapter.id };
}

test('deleteChapterRevision：成功删除指定快照，其余快照保留', (t) => {
  const { chapterId } = freshChapter(t);
  const first = createChapterRevision({ chapterId, content: '快照一', source: 'manual' });
  const second = createChapterRevision({ chapterId, content: '快照二', source: 'manual' });

  assert.deepEqual(deleteChapterRevision(chapterId, first.id), { id: String(first.id) });

  const rest = listChapterRevisions(chapterId);
  assert.equal(rest.length, 1);
  assert.equal(rest[0].id, second.id);
});

test('deleteChapterRevision：只剩一条快照时拒绝删除（LAST_REVISION）', (t) => {
  const { chapterId } = freshChapter(t);
  const only = createChapterRevision({ chapterId, content: '唯一快照', source: 'manual' });

  assert.throws(
    () => deleteChapterRevision(chapterId, only.id),
    (err) => {
      assert.equal(/** @type {{ code?: string }} */ (err).code, REVISION_DELETE_LAST_ONE);
      assert.match(err instanceof Error ? err.message : String(err), /至少需要保留一条/);
      return true;
    },
  );
  // 快照未被删除
  assert.equal(listChapterRevisions(chapterId).length, 1);
});

test('deleteChapterRevision：章节不存在 / 快照不存在 / 快照属于别的章节一律报错', (t) => {
  const { bookId, chapterId } = freshChapter(t);
  const otherChapter = createChapter({ bookId, title: '第二章', content: '别的正文' });
  const mine = createChapterRevision({ chapterId, content: 'A', source: 'manual' });
  createChapterRevision({ chapterId, content: 'B', source: 'manual' });
  const otherRev = createChapterRevision({
    chapterId: otherChapter.id,
    content: 'C',
    source: 'manual',
  });

  assert.throws(
    () => deleteChapterRevision(999999, mine.id),
    (err) => /** @type {{ code?: string }} */ (err).code === REVISION_DELETE_CHAPTER_NOT_FOUND,
  );
  assert.throws(
    () => deleteChapterRevision(chapterId, 'no-such-revision'),
    (err) => /** @type {{ code?: string }} */ (err).code === REVISION_DELETE_NOT_FOUND,
  );
  // 快照属于另一章节：按「不存在」处理，且不会误删
  assert.throws(
    () => deleteChapterRevision(chapterId, otherRev.id),
    (err) => /** @type {{ code?: string }} */ (err).code === REVISION_DELETE_NOT_FOUND,
  );
  assert.equal(listChapterRevisions(chapterId).length, 2);
  assert.equal(listChapterRevisions(otherChapter.id).length, 1);
});

/**
 * DELETE /api/chapters/[id]/revisions/[revisionId] 路由验收（子进程里直接调用路由函数）：
 * 成功 200 { ok: true }；只剩一条 → 400；章节 / 快照不存在 → 404。
 */
test('DELETE /api/chapters/[id]/revisions/[revisionId]：200 / 400 / 404', () => {
  const script = fileURLToPath(
    new URL('./support/chapter-revision-delete-api-check.mjs', import.meta.url),
  );
  const output = execFileSync(
    process.execPath,
    ['--experimental-strip-types', '--no-warnings', script],
    { encoding: 'utf8' },
  );
  const result = JSON.parse(output.trim().split('\n').at(-1) ?? '{}');

  assert.equal(result.deleted.status, 200);
  assert.equal(result.deleted.ok, true);
  assert.equal(result.deleted.remaining, 1);

  assert.equal(result.lastOne.status, 400);
  assert.match(String(result.lastOne.error), /至少需要保留一条/);

  assert.equal(result.chapterNotFound.status, 404);
  assert.equal(result.revisionNotFound.status, 404);
});
