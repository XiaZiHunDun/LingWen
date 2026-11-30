import { NextResponse } from 'next/server';
import { initDb } from '@/lib/db.js';
import {
  deleteCharacterRelation,
  getCharacterRelation,
  updateCharacterRelation,
} from '@/lib/repo.js';

/** PATCH 允许写入的字段白名单（其余字段一律忽略，含 fromCharacterId / toCharacterId）。 */
const PATCH_FIELDS = ['relationType', 'description'] as const;

/** 解析路由段的 id：必须是有限整数，否则返回 null（调用方回 400）。 */
function parseId(raw: string): number | null {
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value)) return null;
  return value;
}

/** 可选的字符串字段：非字符串一律按 null 处理（description 用）。 */
function optionalString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** 校验并归一关系类型：必须是字符串且 trim 后非空，否则返回 null（调用方回 400）。 */
function normalizeRelationType(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * GET /api/character-relations/[id] —— 读取单条人物关系。
 *
 * 成功返回 `{ relation: CharacterRelation }`；id 非整数 → 400；关系不存在 → 404。
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    initDb();
    const { id } = await params;
    const relationId = parseId(id);
    if (relationId === null) {
      return NextResponse.json({ error: 'id 非法：必须是数字' }, { status: 400 });
    }
    const relation = getCharacterRelation(relationId) as Record<string, unknown> | undefined;
    if (relation === undefined) {
      return NextResponse.json({ error: '人物关系不存在' }, { status: 404 });
    }
    return NextResponse.json({ relation });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}

/**
 * PATCH /api/character-relations/[id] —— 局部更新人物关系。
 *
 * **仅**支持 relationType / description：
 * - relationType 传了但 trim 后为空 → 400 且不落库；
 * - description 传空串或 null 表示清空（落库为 null）；
 * - fromCharacterId / toCharacterId / bookId 一律忽略（关系两端不可改写）；
 * - 未传的字段完全不动，成功时始终刷新 updatedAt。
 *
 * 成功返回 `{ relation: CharacterRelation }`；关系不存在 → 404。
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    initDb();
    const { id } = await params;
    const relationId = parseId(id);
    if (relationId === null) {
      return NextResponse.json({ error: 'id 非法：必须是数字' }, { status: 400 });
    }
    if (getCharacterRelation(relationId) === undefined) {
      return NextResponse.json({ error: '人物关系不存在' }, { status: 404 });
    }

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

    /** @type {{ relationType?: string, description?: string|null }} */
    const patch: { relationType?: string; description?: string | null } = {};

    for (const field of PATCH_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(body, field)) continue;
      if (field === 'relationType') {
        const relationType = normalizeRelationType(body.relationType);
        if (relationType === null) {
          return NextResponse.json(
            { error: '关系类型不能为空：relationType 必填' },
            { status: 400 },
          );
        }
        patch.relationType = relationType;
      } else {
        patch.description = optionalString(body.description);
      }
    }

    const updated = updateCharacterRelation(relationId, patch);
    if (updated === undefined) {
      return NextResponse.json({ error: '人物关系不存在' }, { status: 404 });
    }
    return NextResponse.json({ relation: updated });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}

/**
 * DELETE /api/character-relations/[id] —— 删除一条人物关系。
 *
 * 成功返回 `{ ok: true }`；关系不存在 → 404。
 */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    initDb();
    const { id } = await params;
    const relationId = parseId(id);
    if (relationId === null) {
      return NextResponse.json({ error: 'id 非法：必须是数字' }, { status: 400 });
    }
    if (getCharacterRelation(relationId) === undefined) {
      return NextResponse.json({ error: '人物关系不存在' }, { status: 404 });
    }
    deleteCharacterRelation(relationId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
