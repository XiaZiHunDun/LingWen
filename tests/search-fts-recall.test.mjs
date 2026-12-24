import test from 'node:test';
import assert from 'node:assert/strict';

import { initDb, getDb } from '../src/lib/db.js';
import { loadFtsRecallForChapterContext } from '../src/lib/search-fts-recall.js';

test('loadFtsRecallForChapterContext：书内 FTS 命中旧章与设定', () => {
  process.env.LINGWEN_DB_PATH = ':memory:';
  initDb();
  const db = getDb();

  db.prepare(
    `INSERT INTO books (id, title, genre, summary, style) VALUES (1, '测试书', '', '', '')`,
  ).run();
  db.prepare(
    `INSERT INTO chapters (id, book_id, seq, title, content, word_count, status) VALUES (1, 1, 1, '旧章', '唯一暗号 MeridianSignal 落在此处。', 10, 'draft')`,
  ).run();
  db.prepare(
    `INSERT INTO chapters (id, book_id, seq, title, content, word_count, status) VALUES (2, 1, 2, '续写', '', 0, 'draft')`,
  ).run();
  db.prepare(
    `INSERT INTO bible (id, book_id, category, title, content) VALUES (10, 1, '道具', 'MeridianSignal', '伏笔道具说明。')`,
  ).run();
  db.prepare(
    `INSERT INTO outlines (id, book_id, seq, title, summary) VALUES (5, 1, 2, '第二章', '本章要回收 MeridianSignal。')`,
  ).run();

  const current = {
    id: 2,
    bookId: 1,
    seq: 2,
    title: '续写',
    content: '',
    outlineId: 5,
  };
  const { ftsQuery, hits } = loadFtsRecallForChapterContext(db, {
    bookId: 1,
    currentChapter: current,
    outlines: [{ id: 5, seq: 2, title: '第二章', summary: '本章要回收 MeridianSignal。' }],
    chapters: [
      { id: 1, seq: 1, title: '旧章', content: '唯一暗号 MeridianSignal 落在此处。' },
      current,
    ],
  });

  assert.ok(ftsQuery !== null && ftsQuery.includes('MeridianSignal'));
  assert.ok(hits.length >= 1);
  const types = new Set(hits.map((hit) => hit.entityType));
  assert.ok(types.has('chapter') || types.has('bible') || types.has('outline'));
});