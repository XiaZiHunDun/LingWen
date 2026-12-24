import type { FtsRecallHit } from './chapter-context-fts.js';

export declare function isFtsContextRecallEnabled(): boolean;

export declare function searchFtsRecallInBook(
  db: import('better-sqlite3').Database,
  bookId: number,
  matchQuery: string,
  options?: { limit?: unknown; excludeChapterId?: number | null },
): FtsRecallHit[];

export declare function loadFtsRecallForChapterContext(
  db: import('better-sqlite3').Database,
  params: {
    bookId: number;
    currentChapter?: object | null;
    outlines?: object[];
    chapters?: object[];
    previousChapter?: object | null;
    instruction?: string;
  },
): { ftsQuery: string | null; hits: FtsRecallHit[] };