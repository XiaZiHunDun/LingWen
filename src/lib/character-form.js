/**
 * 人物卡表单的纯函数：字段校验 + 归一（无副作用，不读 DOM、不发请求）。
 *
 * 与后端保持一致的口径（见 src/app/api/books/[id]/characters/route.ts 与
 * src/app/api/characters/[id]/route.ts）：
 * - name 必填，trim 后不能为空；
 * - aliases 存「逗号分隔文本」，这里把中英文逗号 / 顿号 / 分号分隔的输入归一成半角逗号；
 * - role / description 可空，trim 后为空按 null 处理；
 * - status 只允许白名单内的值，缺省为 'active'。
 */

/** 人物状态白名单（顺序即表单下拉选项顺序）。 */
export const CHARACTER_STATUSES = ['active', 'archived'];

/** 默认人物状态。 */
export const DEFAULT_CHARACTER_STATUS = 'active';

/** 状态 → 中文标签（仅用于展示）。 */
export const CHARACTER_STATUS_LABELS = {
  active: '在场',
  archived: '归档',
};

/** aliases 输入里的分隔符：半角逗号 / 全角逗号 / 顿号 / 分号。 */
const ALIAS_SEPARATORS = /[,，、;；]+/;

/**
 * 状态 → 中文标签；未知值原样回显，避免静默丢信息。
 * @param {unknown} status
 * @returns {string}
 */
export function characterStatusLabel(status) {
  const key = typeof status === 'string' ? status.trim() : '';
  if (key === '') return CharacterStatusLabelFallback();
  return CHARACTER_STATUS_LABELS[key] ?? key;
}

/**
 * 空状态的中文兜底文案（默认按在场展示）。
 * @returns {string}
 */
function CharacterStatusLabelFallback() {
  return CHARACTER_STATUS_LABELS[DEFAULT_CHARACTER_STATUS];
}

/**
 * 归一别名文本：分隔符统一为半角逗号，去空白、去空项、去重（保留首次出现顺序）。
 * 支持传入数组（元素按单项处理）。归一后为空串时返回 null。
 * @param {unknown} value 原始别名输入（字符串 / 字符串数组 / 其它）
 * @returns {string | null} 形如 '小晚,晚娘' 的文本；无有效别名时 null
 */
export function normalizeCharacterAliases(value) {
  /** @type {string[]} */
  const parts = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item !== 'string') continue;
      parts.push(...item.split(ALIAS_SEPARATORS));
    }
  } else if (typeof value === 'string') {
    parts.push(...value.split(ALIAS_SEPARATORS));
  }

  /** @type {string[]} */
  const aliases = [];
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed === '') continue;
    if (aliases.includes(trimmed)) continue;
    aliases.push(trimmed);
  }
  return aliases.length === 0 ? null : aliases.join(',');
}

/**
 * 可选文本归一：字符串 trim 后为空 → null；非字符串 → null。
 * @param {unknown} value
 * @returns {string | null}
 */
export function normalizeOptionalText(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * 归一人物状态：缺省（undefined / null / 纯空白）按默认 'active'；
 * 不在白名单内返回 null（由调用方报错）。
 * @param {unknown} value
 * @returns {string | null}
 */
export function normalizeCharacterStatus(value) {
  if (value === undefined || value === null) return DEFAULT_CHARACTER_STATUS;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed === '') return DEFAULT_CHARACTER_STATUS;
  return CHARACTER_STATUSES.includes(trimmed) ? trimmed : null;
}

/**
 * 校验并归一一份人物表单输入。
 *
 * @param {{ name?: unknown, aliases?: unknown, role?: unknown,
 *   description?: unknown, status?: unknown } | null | undefined} input 表单原始值
 * @returns {{ ok: true, value: { name: string, aliases: string | null,
 *   role: string | null, description: string | null, status: string } }
 *   | { ok: false, error: string }} ok=false 时 error 可直接展示给用户
 */
export function normalizeCharacterInput(input) {
  const data = input !== null && typeof input === 'object' ? input : {};

  const name = typeof data.name === 'string' ? data.name.trim() : '';
  if (name === '') {
    return { ok: false, error: '人物名称不能为空' };
  }

  const status = normalizeCharacterStatus(data.status);
  if (status === null) {
    return {
      ok: false,
      error: `人物状态非法：仅支持 ${CHARACTER_STATUSES.join(' / ')}`,
    };
  }

  return {
    ok: true,
    value: {
      name,
      aliases: normalizeCharacterAliases(data.aliases),
      role: normalizeOptionalText(data.role),
      description: normalizeOptionalText(data.description),
      status,
    },
  };
}

/**
 * 对比「原始值」与「归一后的新值」，只返回真正变化的字段（供 PATCH 只传改动字段）。
 *
 * 两侧都先按 normalizeCharacterInput 的口径归一，因此 ' 阿砚 ' 与 '阿砚' 不算改动，
 * name 非法时直接返回空对象（调用方应先走 normalizeCharacterInput 拿错误）。
 *
 * @param {{ name?: unknown, aliases?: unknown, role?: unknown,
 *   description?: unknown, status?: unknown } | null | undefined} original 服务端当前值
 * @param {{ name?: unknown, aliases?: unknown, role?: unknown,
 *   description?: unknown, status?: unknown } | null | undefined} next 表单新值
 * @returns {{ name?: string, aliases?: string | null, role?: string | null,
 *   description?: string | null, status?: string }} 仅含改动字段；无改动时为 {}
 */
export function diffCharacterInput(original, next) {
  const before = normalizeCharacterInput(original);
  const after = normalizeCharacterInput(next);
  if (!before.ok || !after.ok) return {};

  /** @type {{ name?: string, aliases?: string | null, role?: string | null,
   *   description?: string | null, status?: string }} */
  const patch = {};
  const prev = before.value;
  const curr = after.value;
  if (prev.name !== curr.name) patch.name = curr.name;
  if (prev.aliases !== curr.aliases) patch.aliases = curr.aliases;
  if (prev.role !== curr.role) patch.role = curr.role;
  if (prev.description !== curr.description) patch.description = curr.description;
  if (prev.status !== curr.status) patch.status = curr.status;
  return patch;
}

/**
 * 人物行 → 表单可编辑的原始值（列表编辑态回填用）。
 * 服务端 aliases 是逗号文本，这里原样交给输入框，保存时再由 normalizeCharacterAliases 归一。
 * @param {{ name?: unknown, aliases?: unknown, role?: unknown,
 *   description?: unknown, status?: unknown } | null | undefined} row
 * @returns {{ name: string, aliases: string, role: string, description: string, status: string }}
 */
export function characterFormValues(row) {
  const data = row !== null && typeof row === 'object' ? row : {};
  return {
    name: typeof data.name === 'string' ? data.name : '',
    aliases: typeof data.aliases === 'string' ? data.aliases : '',
    role: typeof data.role === 'string' ? data.role : '',
    description: typeof data.description === 'string' ? data.description : '',
    status: normalizeCharacterStatus(data.status) ?? DEFAULT_CHARACTER_STATUS,
  };
}
