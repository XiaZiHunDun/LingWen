/** 卷列表按实体 seq 排序 / 卷 seq 交换计划的类型声明（实现见 volume-order.js）。 */

/** 卷实体行（volumes 表行；match_key 已映射成 matchKey，也兼容 snake_case 的 match_key）。 */
export interface VolumeOrderEntity {
  id: number;
  /** 卷排序序号（越大越靠后）；缺失 / 非法时排在实体卷末尾。 */
  seq?: number | null;
  title?: string | null;
  matchKey?: string | null;
  match_key?: string | null;
}

/** 上移 / 下移时「未分卷」不可调整顺序的统一文案。 */
export declare const VOLUME_SWAP_UNGROUPED_ERROR: string;

/** 上移 / 下移找不到目标卷时的统一文案。 */
export declare const VOLUME_SWAP_NOT_FOUND_ERROR: string;

/** 上移 / 下移已在顶 / 已在底时的统一文案。 */
export declare const VOLUME_SWAP_BOUNDARY_ERROR: string;

/** 上移 / 下移方向非法时的统一文案。 */
export declare const VOLUME_SWAP_DIRECTION_ERROR: string;

/** 卷实体 id 非法时的统一文案。 */
export declare const VOLUME_SWAP_ID_ERROR: string;

/** 交换失败的统一状态码（400 语义）。 */
export declare const VOLUME_SWAP_ERROR_STATUS: 400;

/**
 * 卷列表按卷实体 seq 排序（纯函数，不修改入参，返回新数组）：
 * - 能对上卷实体（章节的 volumeId / volume_id，或卷名 match_key 匹配）的卷按实体 seq 升序；
 * - 没有实体、仅有章节文本的卷排在所有实体卷之后，并保持它们在 buildVolumeList
 *   结果里「章节首次出现」的相对顺序；
 * - 「未分卷」（volume 为空 / 「未分卷」占位）固定排最后。
 */
export declare function orderVolumeListItems<T>(
  items: readonly T[] | null | undefined,
  entityRows: readonly VolumeOrderEntity[] | null | undefined,
): T[];

/** 上移 / 下移的 PATCH /api/volumes/[id] 载荷项。 */
export interface VolumeSeqSwapStep {
  id: number;
  seq: number;
}

/**
 * 失败时的统一返回（400 语义，不抛错、不静默返回空数组）：
 * - direction 非 'up' / 'down' → VOLUME_SWAP_DIRECTION_ERROR；
 * - volumeId 为 ''（未分卷）→ VOLUME_SWAP_UNGROUPED_ERROR；
 * - volumeId 非有限数字 → VOLUME_SWAP_ID_ERROR；
 * - 找不到 volumeId 对应实体 → VOLUME_SWAP_NOT_FOUND_ERROR；
 * - 目标实体是「未分卷」（匹配键为空）→ VOLUME_SWAP_UNGROUPED_ERROR；
 * - 'up' 已在最前 / 'down' 已在最后 → VOLUME_SWAP_BOUNDARY_ERROR。
 */
export interface VolumeSeqSwapError {
  error: string;
  status: 400;
}

/**
 * 计算卷上移 / 下移的目标 seq：按 seq 升序取相邻实体，返回两步载荷
 * `[{ id, seq }, { id, seq }]`（两者的 seq 互换）；任一非法 / 边界情况
 * 统一返回 `{ error, status: 400 }`。
 */
export declare function planVolumeSeqSwap(
  entities: readonly VolumeOrderEntity[] | null | undefined,
  volumeId: number | string | null | undefined,
  direction: 'up' | 'down',
): VolumeSeqSwapStep[] | VolumeSeqSwapError;
