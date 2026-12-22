import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import Database from 'better-sqlite3';

import { closeDb, initDb } from '../src/lib/db.js';
import {
  REVISION_NOTE_MAX_CHARS,
  createBook,
  createChapter,
  createChapterRevision,
  getChapterRevision,
  listChapterRevisions,
  updateChapterRevisionNote,
} from '../src/lib/repo.js';

/**
 * db.js 采用单例连接：每个用例先 closeDb()，再 initDb(':memory:') 打开全新内存库，
 * 用例结束后再 closeDb()（与 tests/chapter-version.test.mjs 写法一致）。
 *
 * @param {import('node:test').TestContext} t
 * @returns {{ chapterId: number }}
 */
function freshChapter(t) {
  closeDb();
  initDb(':memory:');
  t.after(() => closeDb());
  const book = createBook({ title: '版本备注测试' });
  const chapter = createChapter({ bookId: book.id, title: '第一章', content: '初始正文' });
  return { chapterId: chapter.id };
}

test('createChapterRevision：传入 note 会被保存，列表与详情都能读到', (t) => {
  const { chapterId } = freshChapter(t);
  const rev = createChapterRevision({
    chapterId,
    content: '一份快照',
    source: 'manual',
    note: '润色前的原稿',
  });
  assert.equal(rev.note, '润色前的原稿');

  const [item] = listChapterRevisions(chapterId);
  assert.equal(item.note, '润色前的原稿');

  const detail = getChapterRevision(rev.id);
  assert.equal(detail.note, '润色前的原稿');
});

test('createChapterRevision：note 缺省 / 空串 / 纯空白 一律记为 null', (t) => {
  const { chapterId } = freshChapter(t);
  const noNote = createChapterRevision({ chapterId, content: 'A', source: 'manual' });
  assert.equal(noNote.note, null);

  const empty = createChapterRevision({ chapterId, content: 'B', source: 'manual', note: '' });
  assert.equal(empty.note, null);

  const blank = createChapterRevision({ chapterId, content: 'C', source: 'manual', note: '   \n\t ' });
  assert.equal(blank.note, null);

  for (const item of listChapterRevisions(chapterId)) {
    assert.equal(item.note, null, '无备注的版本列表里 note 应为 null');
  }
});

test('createChapterRevision：note 会 trim，超过 50 字按上限截断', (t) => {
  const { chapterId } = freshChapter(t);
  const trimmed = createChapterRevision({
    chapterId,
    content: 'A',
    source: 'manual',
    note: '  带空格的备注  ',
  });
  assert.equal(trimmed.note, '带空格的备注');

  const long = '啰'.repeat(REVISION_NOTE_MAX_CHARS + 20);
  const clipped = createChapterRevision({ chapterId, content: 'B', source: 'manual', note: long });
  assert.equal(clipped.note.length, REVISION_NOTE_MAX_CHARS);
  assert.equal(clipped.note, long.slice(0, REVISION_NOTE_MAX_CHARS));
});

test('updateChapterRevisionNote：可写入、改写、清空备注，且不影响正文', (t) => {
  const { chapterId } = freshChapter(t);
  const rev = createChapterRevision({
    chapterId,
    content: '快照正文',
    source: 'manual',
    note: '初版备注',
  });

  const updated = updateChapterRevisionNote(chapterId, rev.id, '  改过的备注  ');
  assert.equal(updated.note, '改过的备注');
  assert.equal(updated.content, '快照正文', '改备注不应改动正文');

  const long = '啰'.repeat(REVISION_NOTE_MAX_CHARS + 10);
  const clipped = updateChapterRevisionNote(chapterId, rev.id, long);
  assert.equal(clipped.note, long.slice(0, REVISION_NOTE_MAX_CHARS));

  const cleared = updateChapterRevisionNote(chapterId, rev.id, null);
  assert.equal(cleared.note, null);

  const clearedByEmpty = updateChapterRevisionNote(chapterId, rev.id, '');
  assert.equal(clearedByEmpty.note, null);

  const [item] = listChapterRevisions(chapterId);
  assert.equal(item.note, null);
});

test('updateChapterRevisionNote：快照不存在或不属于该章节时返回 undefined', (t) => {
  const { chapterId } = freshChapter(t);
  const rev = createChapterRevision({ chapterId, content: '快照', source: 'manual' });

  assert.equal(updateChapterRevisionNote(chapterId, 'no-such-id', '备注'), undefined);

  const otherBook = createBook({ title: '另一本书' });
  const otherChapter = createChapter({ bookId: otherBook.id, title: '另一章', content: '别的正文' });
  assert.equal(
    updateChapterRevisionNote(otherChapter.id, rev.id, '跨章节写备注'),
    undefined,
    '不跨章节改备注',
  );

  // 跨章节失败后原备注不应被污染
  const detail = getChapterRevision(rev.id);
  assert.equal(detail.note, null);
});

test('老库迁移：chapter_revisions 缺 note 列时自动补列，既有行 note 为 NULL', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lingwen-rev-note-'));
  const file = join(dir, 'legacy.db');
  t.after(() => {
    closeDb();
    rmSync(dir, { recursive: true, force: true });
  });

  // 手工造一个「老库」：chapter_revisions 没有 note 列，里面已有一条历史快照。
  const raw = new Database(file);
  raw.exec(`
    CREATE TABLE chapter_revisions (
      id TEXT PRIMARY KEY,
      chapter_id INTEGER NOT NULL,
      content TEXT NOT NULL,
      word_count INTEGER NOT NULL,
      source TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    INSERT INTO chapter_revisions (id, chapter_id, content, word_count, source, created_at)
    VALUES ('old-rev', 1, '老快照正文', 5, 'manual', '2024-01-01 00:00:00');
  `);
  raw.close();

  closeDb();
  const db = initDb(file);
  const columnNames = db.pragma('table_info(chapter_revisions)').map((col) => col.name);
  assert.ok(
    columnNames.includes('note'),
    `迁移后应存在 note 列，实际：${columnNames.join(', ')}`,
  );

  const legacy = db.prepare('SELECT note FROM chapter_revisions WHERE id = ?').get('old-rev');
  assert.equal(legacy.note, null, '既有行的 note 应为 NULL');

  const updated = updateChapterRevisionNote(1, 'old-rev', '迁移后补的备注');
  assert.equal(updated.note, '迁移后补的备注');
});
