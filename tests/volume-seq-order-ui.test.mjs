import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { planVolumeSeqSwap, VOLUME_SWAP_BOUNDARY_ERROR } from '../src/lib/volume-order.js';
import { closeDb, initDb } from '../src/lib/db.js';
import { createBook, createChapter, renameVolume } from '../src/lib/repo.js';
import { listVolumeEntities, updateVolumeEntity } from '../src/lib/volume-entity.js';

const pageSource = readFileSync(
  new URL('../src/app/books/[id]/volumes/page.tsx', import.meta.url),
  'utf8',
);

/** 与页面口径一致的三卷（seq 1 / 2 / 3）实体样本。 */
function threeVolumes() {
  return [
    { id: 11, seq: 1, title: '第一卷', matchKey: '第一卷' },
    { id: 12, seq: 2, title: '第二卷', matchKey: '第二卷' },
    { id: 13, seq: 3, title: '第三卷', matchKey: '第三卷' },
  ];
}

test('卷管理面板：每卷（有卷实体映射、非未分卷占位）渲染「上移」「下移」按钮', () => {
  // 按钮文案与类名
  assert.match(pageSource, /className="btn btn-ghost volume-manager-move-up"/);
  assert.match(pageSource, /className="btn btn-ghost volume-manager-move-down"/);
  assert.match(pageSource, />\s*上移\s*<\/button>/);
  assert.match(pageSource, />\s*下移\s*<\/button>/);
  // 只在已映射到卷实体（volumeId 有值）且非「未分卷」占位时渲染：动作区外层已判 item.volume === ''，
  // 内层再判 volumeId === undefined。
  assert.match(pageSource, /\{item\.volume === '' \? null : \(\s*<span className="volume-manager-actions">/);
  assert.match(
    pageSource,
    /\{volumeId === undefined \? null : \(\s*<>[\s\S]*?volume-manager-move-up[\s\S]*?volume-manager-move-down[\s\S]*?<\/>\s*\)\}/,
  );
  // 点击分别调用 moveVolume(volumeId, 'up' | 'down')
  assert.match(pageSource, /void moveVolume\(volumeId, 'up'\);/);
  assert.match(pageSource, /void moveVolume\(volumeId, 'down'\);/);
});

test('卷管理面板：用 planVolumeSeqSwap 算出两笔 { id, seq } 并按顺序 PATCH /api/volumes/[id]', () => {
  // 引入并调用 planVolumeSeqSwap（volume-order.js 纯函数）
  assert.match(pageSource, /import \{ orderVolumeListItems, planVolumeSeqSwap \} from '\.\.\/\.\.\/\.\.\/\.\.\/lib\/volume-order\.js';/);
  assert.match(pageSource, /const plan = planVolumeSeqSwap\(volumeEntities, volumeId, direction\);/);
  // 失败（error 对象）时不静默：返回 400 语义的 error 文案，页面写进通知区域
  assert.match(pageSource, /if \(!Array\.isArray\(plan\)\) \{\s*setError\(null\);\s*setNotice\(plan\.error\);\s*return;\s*\}/);
  // 按顺序逐笔 PATCH /api/volumes/[id]，body 就是 { seq }
  assert.match(pageSource, /for \(const step of plan\) \{/);
  assert.match(pageSource, /const res = await fetch\(`\/api\/volumes\/\$\{step\.id\}`, \{/);
  assert.match(pageSource, /method: 'PATCH'/);
  assert.match(pageSource, /body: JSON\.stringify\(\{ seq: step\.seq \}\),/);
  // 非 2xx 抛错（带响应文案），不会静默忽略
  assert.match(pageSource, /if \(!res\.ok\) throw new Error\(readError\(payload, `调整卷顺序失败（\$\{res\.status\}）`\)\);/);

  // 纯函数侧：三卷中第二卷上移 → 两笔 { id, seq } 互换，按数组顺序发 PATCH 即可完成交换
  const up = planVolumeSeqSwap(threeVolumes(), 12, 'up');
  assert.deepEqual(up, [
    { id: 12, seq: 1 },
    { id: 11, seq: 2 },
  ]);
  const down = planVolumeSeqSwap(threeVolumes(), 12, 'down');
  assert.deepEqual(down, [
    { id: 12, seq: 3 },
    { id: 13, seq: 2 },
  ]);
});

test('卷管理面板：已在最前 / 最后则禁用上移 / 下移按钮并给出提示（不静默失败）', () => {
  // 可移动卷实体顺序：按 seq 升序（与 planVolumeSeqSwap 同口径），用于判断边界
  assert.match(pageSource, /function buildMovableVolumeIds\(volumes: VolumeEntity\[\]\): number\[\]/);
  assert.match(pageSource, /const movableVolumeIds = useMemo\(\(\) => buildMovableVolumeIds\(volumeEntities\), \[volumeEntities\]\);/);
  assert.match(pageSource, /const moveIndex = volumeId === undefined \? -1 : movableVolumeIds\.indexOf\(volumeId\);/);
  assert.match(pageSource, /const canMoveUp = moveIndex > 0;/);
  assert.match(pageSource, /const canMoveDown = moveIndex >= 0 && moveIndex < movableVolumeIds\.length - 1;/);
  // 禁用 + title 提示（已在最前 / 最后），在途（busy）时同样禁用
  assert.match(pageSource, /disabled=\{busy \|\| !canMoveUp\}/);
  assert.match(pageSource, /disabled=\{busy \|\| !canMoveDown\}/);
  assert.match(pageSource, /title=\{canMoveUp \? '上移' : '已在最前，无法上移'\}/);
  assert.match(pageSource, /title=\{canMoveDown \? '下移' : '已在最后，无法下移'\}/);
  // 绕过禁用（并发竞态）时 planVolumeSeqSwap 返回边界错误文案，同样写进通知区域
  assert.equal(VOLUME_SWAP_BOUNDARY_ERROR.length > 0, true);
  assert.match(pageSource, /setNotice\(plan\.error\);/);
});

test('卷管理面板：卷顺序更新成功后 refreshData 刷新，失败文案进已有通知区域', () => {
  // 成功后重新拉章节 + 卷实体，并提示
  assert.match(pageSource, /await refreshData\(\);\s*setNotice\(direction === 'up' \? '卷已上移' : '卷已下移'\);/);
  // 失败（含第一笔已落库、第二笔失败）：错误进页面级 error，并回读服务端最新顺序
  assert.match(
    pageSource,
    /setError\(toMessage\(err\)\);\s*await refreshData\(\)\.catch\(\(\) => undefined\);/,
  );
  // 通知区域沿用既有 error / notice 段落（没有引入 alert / 新弹层）
  assert.match(pageSource, /\{error !== null \? <p className="error">\{error\}<\/p> : null\}/);
  assert.match(pageSource, /\{notice !== null \? <p className="muted">\{notice\}<\/p> : null\}/);
  assert.doesNotMatch(pageSource, /window\.alert\(/);
  // 在途保护：busy 时不重复发 PATCH
  assert.match(pageSource, /const moveVolume = async \(volumeId: number, direction: 'up' \| 'down'\) => \{\s*if \(busy\) return;/);
});

test('卷管理页：排序/上移下移只复用既有接口，未引入新的状态管理库', () => {
  assert.doesNotMatch(pageSource, /zustand|redux|jotai|swr|react-query/i);
  // 卷实体类型补上 seq 字段（GET /api/books/[id]/volumes 已返回）
  assert.match(pageSource, /seq\?: number \| null;/);
  // 仍走既有的卷实体 PATCH 与书籍卷接口，没有新增路由
  assert.match(pageSource, /fetch\(`\/api\/volumes\/\$\{step\.id\}`, \{/);
  assert.match(pageSource, /fetch\(`\/api\/books\/\$\{bookId\}\/volumes`\)/);
});

test('卷上移 / 下移的 seq 交换能落库并在下次读卷列表（重新 sync）后保持，卷改名不丢 seq', (t) => {
  closeDb();
  initDb(':memory:');
  t.after(() => closeDb());
  const book = createBook({ title: '顺序持久化' });
  const bookId = Number(book.id);
  createChapter({ bookId, seq: 1, title: '一', volume: '第一卷' });
  createChapter({ bookId, seq: 2, title: '二', volume: '第二卷' });
  createChapter({ bookId, seq: 3, title: '三', volume: '第三卷' });

  const before = listVolumeEntities(bookId);
  assert.deepEqual(
    before.map((v) => v.title),
    ['第一卷', '第二卷', '第三卷'],
  );

  // 按页面口径：planVolumeSeqSwap 两笔 { id, seq } 逐笔 PATCH 落库
  for (const step of planVolumeSeqSwap(before, Number(before[1].id), 'up')) {
    updateVolumeEntity(step.id, { seq: step.seq });
  }
  // 再读一次（会重新 sync 卷实体）：交换后的 seq 不能被章节顺序抹掉
  const afterSwap = listVolumeEntities(bookId);
  assert.deepEqual(
    afterSwap.map((v) => v.title),
    ['第二卷', '第一卷', '第三卷'],
  );
  assert.equal(Number(afterSwap[0].seq) < Number(afterSwap[1].seq), true);

  // 卷改名：沿用同一实体行（保留 seq），新卷才追加到末尾
  renameVolume(bookId, '第二卷', '第二卷·改');
  const afterRename = listVolumeEntities(bookId);
  assert.deepEqual(
    afterRename.map((v) => v.title),
    ['第二卷·改', '第一卷', '第三卷'],
  );
  createChapter({ bookId, seq: 4, title: '四', volume: '第四卷' });
  const afterNew = listVolumeEntities(bookId);
  assert.deepEqual(
    afterNew.map((v) => v.title),
    ['第二卷·改', '第一卷', '第三卷', '第四卷'],
  );
});
