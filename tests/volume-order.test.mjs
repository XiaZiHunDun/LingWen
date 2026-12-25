import test from 'node:test';
import assert from 'node:assert/strict';

import { buildVolumeList } from '../src/lib/volume-stats.js';
import {
  VOLUME_SWAP_BOUNDARY_ERROR,
  VOLUME_SWAP_DIRECTION_ERROR,
  VOLUME_SWAP_ERROR_STATUS,
  VOLUME_SWAP_ID_ERROR,
  VOLUME_SWAP_NOT_FOUND_ERROR,
  VOLUME_SWAP_UNGROUPED_ERROR,
  orderVolumeListItems,
  planVolumeSeqSwap,
} from '../src/lib/volume-order.js';

/** 造一条最简章节。 */
function chapter(id, volume, volumeId) {
  const row = { id, title: `第 ${id} 章`, volume, wordCount: 100 };
  if (volumeId !== undefined) row.volumeId = volumeId;
  return row;
}

/**
 * 卷列表排序验收：
 *   - 实体卷按 seq 升序；
 *   - 无实体卷保持 buildVolumeList 里的相对顺序且整体排在实体卷之后；
 *   - 未分卷固定最后；入参不被修改。
 */
test('orderVolumeListItems：实体卷按 seq 升序，无实体卷保持相对顺序排其后，未分卷固定最后', () => {
  // buildVolumeList 里的顺序：甲、乙（均无实体）、丙、丁（有实体）、未分卷
  const chapters = [
    chapter(1, '甲'),
    chapter(2, '乙'),
    chapter(3, '丙'),
    chapter(4, '丁'),
    chapter(5, ''),
  ];
  const items = buildVolumeList(chapters);
  assert.deepEqual(
    items.map((item) => item.volume),
    ['甲', '乙', '丙', '丁', ''],
  );

  // 实体：丙 seq 3、丁 seq 1（外加一个与列表无关的实体）
  const entities = [
    { id: 10, title: '丙', matchKey: '丙', seq: 3 },
    { id: 11, title: '丁', matchKey: '丁', seq: 1 },
    { id: 12, title: '戊', matchKey: '戊', seq: 2 },
  ];

  const snapshotItems = items.map((item) => item.volume);
  const snapshotEntities = entities.map((row) => ({ ...row }));

  const ordered = orderVolumeListItems(items, entities);

  // 实体卷按 seq 升序（丁 1 → 丙 3），无实体卷（甲、乙）保持原相对顺序排其后，未分卷最后
  assert.deepEqual(
    ordered.map((item) => item.volume),
    ['丁', '丙', '甲', '乙', ''],
  );
  // 返回新数组，元素引用不变
  assert.notEqual(ordered, items);
  assert.equal(ordered[0], items.find((item) => item.volume === '丁'));
  // 入参不被修改
  assert.deepEqual(
    items.map((item) => item.volume),
    snapshotItems,
  );
  assert.deepEqual(entities, snapshotEntities);
});

test('orderVolumeListItems：实体卷通过章节 volumeId（volume_id）匹配，无 seq 实体排实体卷末尾', () => {
  const items = buildVolumeList([chapter(1, '第一卷', 7), chapter(2, '第二卷', 8), chapter(3, '第三卷', 9)]);
  const entities = [
    { id: 7, seq: 5, matchKey: '第一卷' },
    { id: 8, seq: 2, matchKey: '第二卷' },
    { id: 9, seq: null, matchKey: '第三卷' },
  ];

  assert.deepEqual(
    orderVolumeListItems(items, entities).map((item) => item.volume),
    ['第二卷', '第一卷', '第三卷', ''],
  );
  // 实体行用 snake_case 的 match_key 也能匹配上
  const snakeEntities = entities.map((row) => ({
    id: row.id,
    seq: row.seq,
    match_key: row.matchKey,
  }));
  assert.deepEqual(
    orderVolumeListItems(items, snakeEntities).map((item) => item.volume),
    ['第二卷', '第一卷', '第三卷', ''],
  );
  // 空入参 / 非法入参不炸，返回新数组
  assert.deepEqual(orderVolumeListItems(null, null), []);
  assert.deepEqual(orderVolumeListItems(undefined, entities), []);
});

test('orderVolumeListItems：未分卷占位无章节也固定最后；空书只有未分卷占位', () => {
  const items = buildVolumeList([]);
  const ordered = orderVolumeListItems(items, [{ id: 1, seq: 1, matchKey: '某卷' }]);
  assert.equal(ordered.length, 1);
  assert.equal(ordered[0].volume, '');
  assert.equal(ordered[0].label, '未分卷');
});

test('planVolumeSeqSwap：上移交换与前一实体的 seq', () => {
  const entities = [
    { id: 1, matchKey: '第一卷', seq: 1 },
    { id: 2, matchKey: '第二卷', seq: 2 },
    { id: 3, matchKey: '第三卷', seq: 3 },
  ];
  const plan = planVolumeSeqSwap(entities, 2, 'up');
  assert.deepEqual(plan, [
    { id: 2, seq: 1 },
    { id: 1, seq: 2 },
  ]);
});

test('planVolumeSeqSwap：下移交换与后一实体的 seq', () => {
  const entities = [
    { id: 1, matchKey: '第一卷', seq: 1 },
    { id: 2, matchKey: '第二卷', seq: 2 },
    { id: 3, matchKey: '第三卷', seq: 3 },
  ];
  const plan = planVolumeSeqSwap(entities, 2, 'down');
  assert.deepEqual(plan, [
    { id: 2, seq: 3 },
    { id: 3, seq: 2 },
  ]);
});

test('planVolumeSeqSwap：已在顶 / 已在底返回 400 语义', () => {
  const entities = [
    { id: 1, matchKey: '第一卷', seq: 1 },
    { id: 2, matchKey: '第二卷', seq: 2 },
  ];
  for (const direction of ['up', 'down']) {
    const plan =
      direction === 'up' ? planVolumeSeqSwap(entities, 1, 'up') : planVolumeSeqSwap(entities, 2, 'down');
    assert.deepEqual(plan, { error: VOLUME_SWAP_BOUNDARY_ERROR, status: VOLUME_SWAP_ERROR_STATUS });
    assert.equal(plan.status, 400);
  }
});

test('planVolumeSeqSwap：找不到 volumeId / 未分卷 / 非法参数返回 400 语义', () => {
  const entities = [
    { id: 1, matchKey: '第一卷', seq: 1 },
    { id: 2, matchKey: '第二卷', seq: 2 },
  ];
  // 找不到 id
  assert.deepEqual(planVolumeSeqSwap(entities, 999, 'up'), {
    error: VOLUME_SWAP_NOT_FOUND_ERROR,
    status: 400,
  });
  // 未分卷（空串 / 空匹配键实体）不可移
  assert.deepEqual(planVolumeSeqSwap(entities, '', 'up'), {
    error: VOLUME_SWAP_UNGROUPED_ERROR,
    status: 400,
  });
  assert.deepEqual(
    planVolumeSeqSwap([{ id: 5, title: '', matchKey: '', seq: 1 }], 5, 'up'),
    { error: VOLUME_SWAP_UNGROUPED_ERROR, status: 400 },
  );
  // 非法 volumeId / 非法 direction
  assert.deepEqual(planVolumeSeqSwap(entities, null, 'up'), {
    error: VOLUME_SWAP_ID_ERROR,
    status: 400,
  });
  assert.deepEqual(planVolumeSeqSwap(entities, 1, 'left'), {
    error: VOLUME_SWAP_DIRECTION_ERROR,
    status: 400,
  });
  // 空实体列表也明确报错，不静默返回空数组
  assert.deepEqual(planVolumeSeqSwap(null, 1, 'up'), {
    error: VOLUME_SWAP_NOT_FOUND_ERROR,
    status: 400,
  });
});
