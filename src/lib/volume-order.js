/**
 * 卷列表排序纯函数：按卷实体的 seq 排序卷列表，并计算相邻卷上移 / 下移的目标 seq。
 *
 * 口径：
 *   - 卷实体（volumes 表行）先按 seq 升序排列（seq 相同按原顺序；无有效 seq 的排在末尾）；
 *   - 有章节文本但还没有卷实体的卷，排在所有实体卷之后，并保持它们在
 *     buildVolumeList 结果里「章节首次出现」的相对顺序；
 *   - 「未分卷」（volume === '' 或 label 为「未分卷」的占位）固定排最后，不参与排序交换。
 */

import { UNGROUPED_VOLUME_LABEL, normalizeVolumeName } from './volume-stats.js';
import { volumeMatchKey } from './volume-match.js';

/** 上移 / 下移时「未分卷」不可调整顺序的统一文案。 */
export const VOLUME_SWAP_UNGROUPED_ERROR = '未分卷不可调整顺序';

/** 上移 / 下移找不到目标卷时的统一文案。 */
export const VOLUME_SWAP_NOT_FOUND_ERROR = '卷不存在或已被删除';

/** 上移 / 下移已在顶 / 已在底时的统一文案。 */
export const VOLUME_SWAP_BOUNDARY_ERROR = '已经到边界，无法继续移动';

/** 上移 / 下移方向非法时的统一文案。 */
export const VOLUME_SWAP_DIRECTION_ERROR = 'direction 只能是 up 或 down';

/** 卷实体 id 非法时的统一文案。 */
export const VOLUME_SWAP_ID_ERROR = 'volumeId 非法：必须是数字';

/** 交换失败的统一状态码（400 语义）。 */
export const VOLUME_SWAP_ERROR_STATUS = 400;

/**
 * 从卷实体行里取匹配键（matchKey / match_key，缺省回退到 title）。
 * @param {any} entity
 * @returns {string}
 */
function entityMatchKey(entity) {
  if (entity === null || entity === undefined) return '';
  const camel = typeof entity.matchKey === 'string' ? entity.matchKey : null;
  const snake = typeof entity.match_key === 'string' ? entity.match_key : null;
  if (camel !== null || snake !== null) {
    return volumeMatchKey(camel ?? snake);
  }
  return volumeMatchKey(entity.title);
}

/**
 * 取卷实体 id：只认有限整数，其余视为无 id（返回 null）。
 * @param {any} entity
 * @returns {number | null}
 */
function entityId(entity) {
  if (entity === null || entity === undefined) return null;
  const raw = entity.id;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

/**
 * 取卷实体 seq：只认有限数字，其余视为无序（返回 null）。
 * @param {any} entity
 * @returns {number | null}
 */
function entitySeq(entity) {
  if (entity === null || entity === undefined) return null;
  const raw = entity.seq;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

/**
 * 收集章节行里携带的卷实体 id（volumeId / volume_id）。
 * @param {any} chapter
 * @returns {number | null}
 */
function chapterVolumeId(chapter) {
  if (chapter === null || chapter === undefined) return null;
  const raw = chapter.volumeId !== undefined ? chapter.volumeId : chapter.volume_id;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

/**
 * 卷列表行是否「未分卷」（空 volume 或 label 为「未分卷」的占位）。
 * @param {any} item
 * @returns {boolean}
 */
function isUngroupedItem(item) {
  if (item === null || item === undefined) return false;
  if (normalizeVolumeName(item.volume) === '') return true;
  return typeof item.label === 'string' && item.label.trim() === UNGROUPED_VOLUME_LABEL;
}

/**
 * 卷列表按卷实体 seq 排序（纯函数，不修改入参，返回新数组）：
 *   - 能对上卷实体（chapters 的 volumeId / volume_id，或卷名 match_key 匹配）的卷，
 *     按实体 seq 升序排列（seq 相同保持原相对顺序；无有效 seq 的排在实体卷末尾）；
 *   - 没有实体、仅有章节文本的卷，排在所有实体卷之后，并保持它们在 buildVolumeList
 *     结果里「章节首次出现」的相对顺序；
 *   - 「未分卷」（volume 为空或「未分卷」占位）固定排最后。
 *
 * @template T
 * @param {readonly T[] | null | undefined} items buildVolumeList 的结果（卷列表行）
 * @param {readonly any[] | null | undefined} entityRows 卷实体列表（volumes 表行：id / seq / matchKey / title）
 * @returns {T[]} 排序后的新数组（元素引用不变）
 */
export function orderVolumeListItems(items, entityRows) {
  const list = Array.isArray(items) ? items : [];
  const entities = Array.isArray(entityRows) ? entityRows : [];

  /** @type {Map<number, any>} */
  const byId = new Map();
  /** @type {Map<string, any>} */
  const byKey = new Map();
  for (const entity of entities) {
    if (entity === null || entity === undefined) continue;
    const id = entityId(entity);
    if (id !== null) byId.set(id, entity);
    const key = entityMatchKey(entity);
    if (key !== '' && !byKey.has(key)) byKey.set(key, entity);
  }

  const decorated = [];
  for (let index = 0; index < list.length; index += 1) {
    const item = list[index];
    if (isUngroupedItem(item)) {
      decorated.push({ item, bucket: 2, seq: Infinity, index });
      continue;
    }

    let entity;
    if (item !== null && item !== undefined) {
      // 1) 优先用卷列表行 / 其章节行自带的实体 id（volume_id）
      const directId =
        typeof item.volume_id === 'number' && Number.isFinite(item.volume_id)
          ? item.volume_id
          : typeof item.volumeId === 'number' && Number.isFinite(item.volumeId)
            ? item.volumeId
            : null;
      if (directId !== null) entity = byId.get(directId);
      if (entity === undefined && Array.isArray(item.chapters)) {
        for (const chapter of item.chapters) {
          const cid = chapterVolumeId(chapter);
          if (cid !== null && byId.has(cid)) {
            entity = byId.get(cid);
            break;
          }
        }
      }
      // 2) 退回到卷名 match_key 匹配
      if (entity === undefined) {
        const key = volumeMatchKey(item.volume);
        if (key !== '') entity = byKey.get(key);
      }
    }

    if (entity === undefined) {
      decorated.push({ item, bucket: 1, seq: Infinity, index });
    } else {
      const seq = entitySeq(entity);
      decorated.push({ item, bucket: 0, seq: seq === null ? Infinity : seq, index });
    }
  }

  decorated.sort((a, b) => {
    if (a.bucket !== b.bucket) return a.bucket - b.bucket;
    if (a.seq !== b.seq) return a.seq - b.seq;
    return a.index - b.index;
  });

  return decorated.map((entry) => entry.item);
}

/**
 * 组装 400 语义的错误返回。
 * @param {string} error
 * @returns {{ error: string, status: number }}
 */
function swapError(error) {
  return { error, status: VOLUME_SWAP_ERROR_STATUS };
}

/**
 * 计算卷实体上移 / 下移的目标 seq（供两次 PATCH /api/volumes/[id] 使用）。
 *
 * 口径（失败统一返回 `{ error, status: 400 }`，不抛错、不静默返回空数组）：
 *   - 实体按 seq 升序（seq 相同按 id 升序；无有效 seq 的排在末尾）后取相邻实体；
 *   - 成功返回 `[{ id, seq }, { id, seq }]` 两步载荷，两者的 seq 互换；
 *   - direction 非法 → 400；volumeId 缺 / 非数字 / ''（未分卷）→ 400；
 *   - 找不到 volumeId 对应实体 → 400；
 *   - 目标实体是「未分卷」（匹配键为空）→ 400；
 *   - 'up' 已在最前 / 'down' 已在最后 → 400。
 *
 * @param {readonly any[] | null | undefined} entities 卷实体列表（id / seq / matchKey / title）
 * @param {number | string | null | undefined} volumeId 要移动的卷实体 id
 * @param {'up' | 'down'} direction 移动方向
 * @returns {Array<{ id: number, seq: number }> | { error: string, status: number }}
 */
export function planVolumeSeqSwap(entities, volumeId, direction) {
  if (direction !== 'up' && direction !== 'down') {
    return swapError(VOLUME_SWAP_DIRECTION_ERROR);
  }
  if (typeof volumeId === 'string' && volumeId.trim() === '') {
    return swapError(VOLUME_SWAP_UNGROUPED_ERROR);
  }
  if (typeof volumeId !== 'number' || !Number.isFinite(volumeId)) {
    return swapError(VOLUME_SWAP_ID_ERROR);
  }

  const list = Array.isArray(entities) ? entities : [];
  /** @type {Array<{ entity: any, id: number, seq: number | null, order: number }>} */
  const rows = [];
  for (let index = 0; index < list.length; index += 1) {
    const entity = list[index];
    const id = entityId(entity);
    if (id === null) continue;
    rows.push({ entity, id, seq: entitySeq(entity), order: index });
  }

  rows.sort((a, b) => {
    const sa = a.seq === null ? Infinity : a.seq;
    const sb = b.seq === null ? Infinity : b.seq;
    if (sa !== sb) return sa - sb;
    if (a.id !== b.id) return a.id - b.id;
    return a.order - b.order;
  });

  const position = rows.findIndex((row) => row.id === volumeId);
  if (position < 0) return swapError(VOLUME_SWAP_NOT_FOUND_ERROR);

  const target = rows[position];
  if (entityMatchKey(target.entity) === '') {
    return swapError(VOLUME_SWAP_UNGROUPED_ERROR);
  }

  const neighborPosition = direction === 'up' ? position - 1 : position + 1;
  if (neighborPosition < 0 || neighborPosition >= rows.length) {
    return swapError(VOLUME_SWAP_BOUNDARY_ERROR);
  }
  const neighbor = rows[neighborPosition];

  // 有效 seq 直接用；缺失 seq 时回退到 1-based 位置，保证载荷始终是可落库的正整数。
  const targetSeq = target.seq === null ? position + 1 : target.seq;
  const neighborSeq = neighbor.seq === null ? neighborPosition + 1 : neighbor.seq;

  return [
    { id: target.id, seq: neighborSeq },
    { id: neighbor.id, seq: targetSeq },
  ];
}
