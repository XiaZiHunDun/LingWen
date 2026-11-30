/**
 * 人物关系的纯函数：字典查找 + 摘要文案 + 表单校验/归一/差分（无副作用，不读 DOM、不发请求）。
 *
 * 与后端保持一致的口径（见 src/app/api/books/[id]/character-relations/route.ts 与
 * src/app/api/character-relations/[id]/route.ts）：
 * - fromCharacterId / toCharacterId 必填且必须是正整数，两者不能相同（不支持自指）；
 * - relationType 必填，trim 后不能为空；
 * - description 可空，trim 后为空按 null 处理；
 * - PATCH 只允许改 relationType / description，两端人物不可改写。
 */

/**
 * 关系行的最小形状（只关心两端人物 id，其余字段原样透传）。
 * @typedef {object} RelationEndpoints
 * @property {unknown} [fromCharacterId]
 * @property {unknown} [toCharacterId]
 */

/**
 * 把 id 归一成查找表用的键：只接受整数（数字或数字字符串），其它一律 null。
 * @param {unknown} id
 * @returns {string | null}
 */
function endpointKey(id) {
  if (typeof id !== 'number' && typeof id !== 'string') return null;
  const parsed = Number(id);
  return Number.isInteger(parsed) ? String(parsed) : null;
}

/**
 * 由人物列表构建「人物 id → 姓名」查找表；非整数 id 或空姓名的人物跳过。
 * 键是 id 的十进制字符串，直接用数字下标访问在 JS 里同样可用（会被转成字符串）。
 * @param {Array<{ id?: unknown, name?: unknown }> | null | undefined} characters
 * @returns {Record<string, string>}
 */
export function characterNameIndex(characters) {
  /** @type {Record<string, string>} */
  const index = {};
  if (!Array.isArray(characters)) return index;
  for (const character of characters) {
    if (character === null || typeof character !== 'object') continue;
    const key = endpointKey(character.id);
    if (key === null) continue;
    const name = typeof character.name === 'string' ? character.name.trim() : '';
    if (name === '') continue;
    index[key] = name;
  }
  return index;
}

/**
 * 端点 id → 展示名：命中查找表用姓名，找不到（人物已删除 / 非本书人物）回退 `#id`；
 * id 非法时回退 `#?`，保证任何情况下都能渲染出可读文本。
 * @param {Record<string, string> | null | undefined} index characterNameIndex 的返回值
 * @param {unknown} id 端点人物 id
 * @returns {string}
 */
export function relationEndpointName(index, id) {
  const key = endpointKey(id);
  if (key === null) return '#?';
  if (index !== null && typeof index === 'object') {
    const name = index[key];
    if (typeof name === 'string' && name !== '') return name;
  }
  return `#${key}`;
}

/**
 * 关系摘要文案：`甲 → 关系类型 → 乙`。
 * 关系类型 trim 后为空时用「未填写关系」，端点缺失时按 `#id` 回退。
 * @param {RelationEndpoints & { relationType?: unknown } | null | undefined} relation
 * @param {Record<string, string> | null | undefined} index characterNameIndex 的返回值
 * @returns {string}
 */
export function relationSummary(relation, index) {
  const data = relation !== null && typeof relation === 'object' ? relation : {};
  const from = relationEndpointName(index, data.fromCharacterId);
  const to = relationEndpointName(index, data.toCharacterId);
  const type = typeof data.relationType === 'string' ? data.relationType.trim() : '';
  return `${from} → ${type === '' ? '未填写关系' : type} → ${to}`;
}

/**
 * 过滤掉两端人物已不存在的关系（人物被删后前端立即同步消失，不必等后端级联）。
 * 传入的数组不被修改，返回新数组；非数组入参返回空数组。
 * @template {RelationEndpoints} T
 * @param {T[] | null | undefined} relations
 * @param {Array<{ id?: unknown }> | null | undefined} characters 当前书的人物列表
 * @returns {T[]}
 */
export function filterRelationsByCharacters(relations, characters) {
  if (!Array.isArray(relations) || relations.length === 0) return [];
  /** @type {Set<string>} */
  const known = new Set();
  if (Array.isArray(characters)) {
    for (const character of characters) {
      if (character === null || typeof character !== 'object') continue;
      const key = endpointKey(character.id);
      if (key !== null) known.add(key);
    }
  }
  return relations.filter((relation) => {
    if (relation === null || typeof relation !== 'object') return false;
    const from = endpointKey(relation.fromCharacterId);
    const to = endpointKey(relation.toCharacterId);
    return from !== null && to !== null && known.has(from) && known.has(to);
  });
}

/**
 * 可选文本归一：字符串 trim 后为空 → null；非字符串 → null。
 * @param {unknown} value
 * @returns {string | null}
 */
function normalizeOptionalText(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * 端点人物 id 归一：接受正整数或纯数字字符串，其它返回 null。
 * @param {unknown} value
 * @returns {number | null}
 */
function normalizeCharacterId(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) return null;
  return parsed;
}

/**
 * 校验并归一一份「新增人物关系」表单输入。
 *
 * 表单里两个下拉框的 value 是字符串，所以 fromCharacterId / toCharacterId 同时接受
 * number 与数字字符串；校验顺序与后端一致：关系类型 → from → to → 两端是否相同。
 *
 * @param {{ fromCharacterId?: unknown, toCharacterId?: unknown,
 *   relationType?: unknown, description?: unknown } | null | undefined} input 表单原始值
 * @returns {{ ok: true, value: { fromCharacterId: number, toCharacterId: number,
 *   relationType: string, description: string | null } }
 *   | { ok: false, error: string }} ok=false 时 error 可直接展示给用户
 */
export function normalizeRelationInput(input) {
  const data = input !== null && typeof input === 'object' ? input : {};

  const relationType = typeof data.relationType === 'string' ? data.relationType.trim() : '';
  if (relationType === '') {
    return { ok: false, error: '关系类型不能为空' };
  }

  const fromCharacterId = normalizeCharacterId(data.fromCharacterId);
  if (fromCharacterId === null) {
    return { ok: false, error: '请选择关系起点人物' };
  }
  const toCharacterId = normalizeCharacterId(data.toCharacterId);
  if (toCharacterId === null) {
    return { ok: false, error: '请选择关系终点人物' };
  }
  if (fromCharacterId === toCharacterId) {
    return { ok: false, error: '起点人物和终点人物不能相同' };
  }

  return {
    ok: true,
    value: {
      fromCharacterId,
      toCharacterId,
      relationType,
      description: normalizeOptionalText(data.description),
    },
  };
}

/**
 * 对比「服务端原值」与「编辑后的值」，只返回真正改动的字段（供 PATCH 只传改动字段）。
 * 只比较 PATCH 允许的两个字段（relationType / description），两端人物不可改写；
 * 两侧都先 trim 归一，因此 ' 同门 ' 与 '同门' 不算改动。
 *
 * @param {{ relationType?: unknown, description?: unknown } | null | undefined} original 服务端当前值
 * @param {{ relationType?: unknown, description?: unknown } | null | undefined} next 编辑后的值
 * @returns {{ relationType?: string, description?: string | null }}
 *   仅含改动字段；无改动时为 {}
 */
export function diffRelationInput(original, next) {
  const before = original !== null && typeof original === 'object' ? original : {};
  const after = next !== null && typeof next === 'object' ? next : {};
  /** @type {{ relationType?: string, description?: string | null }} */
  const patch = {};

  const beforeType = typeof before.relationType === 'string' ? before.relationType.trim() : '';
  const afterType = typeof after.relationType === 'string' ? after.relationType.trim() : '';
  if (afterType !== '' && beforeType !== afterType) patch.relationType = afterType;

  const beforeDesc = normalizeOptionalText(before.description);
  const afterDesc = normalizeOptionalText(after.description);
  if (beforeDesc !== afterDesc) patch.description = afterDesc;

  return patch;
}

/**
 * 关系行 → 行内编辑表单的原始值（description 为 null 时回填空串，便于输入框受控）。
 * @param {{ relationType?: unknown, description?: unknown } | null | undefined} row
 * @returns {{ relationType: string, description: string }}
 */
export function relationFormValues(row) {
  const data = row !== null && typeof row === 'object' ? row : {};
  return {
    relationType: typeof data.relationType === 'string' ? data.relationType : '',
    description: typeof data.description === 'string' ? data.description : '',
  };
}
