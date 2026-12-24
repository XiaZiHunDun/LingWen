import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  formatTimelineEventLine,
  selectTimelineEventsForContext,
} from '../src/lib/chapter-context-timeline.js';
import { partitionBibleByForeshadow } from '../src/lib/chapter-context-memory.js';
import { selectChapterContext } from '../src/lib/chapter-context.js';

test('selectTimelineEventsForContext 只纳入当前章之前或无锚章', () => {
  const chapters = [
    { id: 1, seq: 1, title: '甲' },
    { id: 2, seq: 2, title: '乙' },
    { id: 3, seq: 3, title: '丙' },
  ];
  const current = { id: 4, seq: 4, title: '写' };
  const events = [
    { id: 1, title: '世界观', time_label: '三年前', sort_order: 0 },
    { id: 2, title: '甲卷开端', chapter_id: 1, sort_order: 1 },
    { id: 3, title: '乙卷转折', chapter_id: 2, sort_order: 2 },
    { id: 4, title: '未来爆点', chapter_id: 4, sort_order: 3 },
  ];
  const picked = selectTimelineEventsForContext(events, chapters, current);
  assert.equal(picked.length, 3);
  assert.ok(picked.some((event) => event.title === '世界观'));
  assert.ok(!picked.some((event) => event.title === '未来爆点'));
});

test('formatTimelineEventLine 含时间标签', () => {
  const line = formatTimelineEventLine(
    { title: '夜袭', time_label: '第一夜', description: '城门遇伏' },
    80,
  );
  assert.match(line, /第一夜/);
  assert.match(line, /夜袭/);
});

test('已回收伏笔类别回到主设定、未回收仍进记忆块', () => {
  const bible = [
    { id: 1, category: '伏笔', title: '开放', content: '待回收' },
    { id: 2, category: '已回收伏笔', title: '玉佩', content: '第三章已揭示' },
  ];
  const { main, foreshadow } = partitionBibleByForeshadow(bible);
  assert.equal(foreshadow.length, 1);
  assert.equal(foreshadow[0].title, '开放');
  assert.equal(main.length, 1);
  assert.equal(main[0].title, '玉佩');

  const chapters = [{ id: 1, seq: 1, title: '一' }];
  const current = { id: 2, seq: 2, title: '二' };
  const ctx = selectChapterContext({
    book: { title: '书' },
    bible,
    timelineEvents: [{ id: 9, title: '立春节', time_label: '元年', description: '故事起点' }],
    chapters,
    currentChapter: current,
    characters: [{ id: 1, name: '主角', status: 'active' }],
  });
  assert.match(ctx.promptText, /故事时间线/);
  assert.match(ctx.promptText, /立春节/);
  assert.match(ctx.promptText, /开放/);
  assert.ok(!ctx.promptText.includes('第三章已揭示') || ctx.blocks.some((b) => b.key === 'bible'));
  assert.equal(ctx.stats.memory.timelineIncluded, 1);
});