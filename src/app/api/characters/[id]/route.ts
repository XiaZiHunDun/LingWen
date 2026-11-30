import { NextResponse } from 'next/server';
import { initDb } from '@/lib/db.js';
import {
  CHARACTER_STATUSES,
  deleteCharacter,
  getCharacter,
  updateCharacter,
} from '@/lib/repo.js';

/** PATCH 允许写入的字段白名单（其余字段一律忽略）；name / status 单独校验后写入。 */
const PATCH_FIELDS = ['name', 'aliases', 'role', 'description'] as const;

/** 解析路由段的 id：必须是有限整数，否则返回 null（调用方回 400）。 */
function parseId(raw: string): number | null {
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value)) return null;
  return value;
}

/** 可选的字符串字段：非字符串一律按 null 处理。 */
function optionalString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/**
 * 校验并归一人物名称：必须是字符串且 trim 后非空。
 * @param value 请求体里的原始值
 * @returns trim 后的名称；非法时返回 null（调用方回 400）
 */
function normalizeName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * GET /api/characters/[id] —— 读取单个人物卡。
 *
 * 成功返回 `{ character: Character }`；id 非整数 → 400；人物不存在 → 404。
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    initDb();
    const { id } = await params;
    const characterId = parseId(id);
    if (characterId === null) {
      return NextResponse.json({ error: 'id 非法：必须是数字' }, { status: 400 });
    }
    const character = getCharacter(characterId) as Record<string, unknown> | undefined;
    if (character === undefined) {
      return NextResponse.json({ error: '人物不存在' }, { status: 404 });
    }
    return NextResponse.json({ character });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}

/**
 * PATCH /api/characters/[id] —— 局部更新人物卡（只改传入的字段）。
 *
 * 支持字段：name / aliases / role / description / status。
 * - name 传了但 trim 后为空 → 400 且不落库；
 * - status 传了但不在 active / archived 内 → 400 且不落库；
 * - aliases / role / description 传空串或 null 表示清空（落库为 null）；
 * - 未传的字段完全不动，成功时始终刷新 updatedAt。
 *
 * 成功返回 `{ character: Character }`；人物不存在 → 404。
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    initDb();
    const { id } = await params;
    const characterId = parseId(id);
    if (characterId === null) {
      return NextResponse.json({ error: 'id 非法：必须是数字' }, { status: 400 });
    }
    if (getCharacter(characterId) === undefined) {
      return NextResponse.json({ error: '人物不存在' }, { status: 404 });
    }

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

    /** @type {{ name?: string, aliases?: string|null, role?: string|null,
     *   description?: string|null, status?: string }} */
    const patch: {
      name?: string;
      aliases?: string | null;
      role?: string | null;
      description?: string | null;
      status?: string;
    } = {};

    for (const field of PATCH_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(body, field)) continue;
      if (field === 'name') {
        const name = normalizeName(body.name);
        if (name === null) {
          return NextResponse.json(
            { error: '人物名称不能为空：name 必填' },
            { status: 400 },
          );
        }
        patch.name = name;
      } else {
        patch[field] = optionalString(body[field]);
      }
    }

    // status：只有显式传了该字段才校验，非法值直接 400 且不落库；未传则完全不动。
    if (Object.prototype.hasOwnProperty.call(body, 'status')) {
      const raw = body.status;
      if (typeof raw !== 'string' || !CHARACTER_STATUSES.includes(raw)) {
        return NextResponse.json(
          { error: "status 非法：仅支持 'active' / 'archived'" },
          { status: 400 },
        );
      }
      patch.status = raw;
    }

    const updated = updateCharacter(characterId, patch);
    if (updated === undefined) {
      return NextResponse.json({ error: '人物不存在' }, { status: 404 });
    }
    return NextResponse.json({ character: updated });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}

/**
 * DELETE /api/characters/[id] —— 删除一个人物卡。
 *
 * 成功返回 `{ ok: true }`（与 chapters DELETE 一致）；人物不存在 → 404。
 */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    initDb();
    const { id } = await params;
    const characterId = parseId(id);
    if (characterId === null) {
      return NextResponse.json({ error: 'id 非法：必须是数字' }, { status: 400 });
    }
    if (getCharacter(characterId) === undefined) {
      return NextResponse.json({ error: '人物不存在' }, { status: 404 });
    }
    deleteCharacter(characterId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
