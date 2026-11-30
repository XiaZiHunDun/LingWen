import { NextResponse } from 'next/server';
import { initDb } from '@/lib/db.js';
import {
  createCharacterRelation,
  getBook,
  getCharacter,
  listCharacterRelations,
} from '@/lib/repo.js';

/** 解析路由段的 id：必须是有限整数，否则返回 null（调用方回 400）。 */
function parseId(raw: string): number | null {
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value)) return null;
  return value;
}

/** 解析请求体里的人物 id：必须是正整数，否则返回 null（调用方回 400）。 */
function parseCharacterId(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) return null;
  return parsed;
}

/** 校验并归一关系类型：必须是字符串且 trim 后非空，否则返回 null（调用方回 400）。 */
function normalizeRelationType(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** 可选的字符串字段：非字符串一律按 null 处理（description 用）。 */
function optionalString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/**
 * GET /api/books/[id]/character-relations —— 列出某本书的全部人物关系（按 id 升序）。
 *
 * 响应结构：`{ relations: CharacterRelation[] }`；单行字段为 camelCase：
 * id / bookId / fromCharacterId / toCharacterId / relationType / description /
 * createdAt / updatedAt。
 *
 * 错误：id 非整数 → 400 `{ error }`；书籍不存在 → 404 `{ error: '书籍不存在' }`；
 * 其它异常 → 500 `{ error }`。
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    initDb();
    const { id } = await params;
    const bookId = parseId(id);
    if (bookId === null) {
      return NextResponse.json({ error: 'id 非法：必须是数字' }, { status: 400 });
    }
    if (getBook(bookId) === undefined) {
      return NextResponse.json({ error: '书籍不存在' }, { status: 404 });
    }
    const rows = listCharacterRelations(bookId) as Array<Record<string, unknown>>;
    return NextResponse.json({ relations: rows });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}

/**
 * POST /api/books/[id]/character-relations —— 为某本书新建一条人物关系。
 *
 * 请求体：`{ fromCharacterId: number, toCharacterId: number, relationType: string,
 *   description? }`。
 * relationType trim 后为空 → 400 且不写库；两端人物不存在、不属于本书、或 from === to
 * → 400 且不写库；description 为空串时落库为 null。
 *
 * 成功返回 201 `{ relation: CharacterRelation }`。
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    initDb();
    const { id } = await params;
    const bookId = parseId(id);
    if (bookId === null) {
      return NextResponse.json({ error: 'id 非法：必须是数字' }, { status: 400 });
    }
    if (getBook(bookId) === undefined) {
      return NextResponse.json({ error: '书籍不存在' }, { status: 404 });
    }

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

    const relationType = normalizeRelationType(body.relationType);
    if (relationType === null) {
      return NextResponse.json(
        { error: '关系类型不能为空：relationType 必填' },
        { status: 400 },
      );
    }

    const fromCharacterId = parseCharacterId(body.fromCharacterId);
    if (fromCharacterId === null) {
      return NextResponse.json(
        { error: 'fromCharacterId 非法：必须是正整数' },
        { status: 400 },
      );
    }
    const toCharacterId = parseCharacterId(body.toCharacterId);
    if (toCharacterId === null) {
      return NextResponse.json({ error: 'toCharacterId 非法：必须是正整数' }, { status: 400 });
    }
    if (fromCharacterId === toCharacterId) {
      return NextResponse.json(
        { error: 'fromCharacterId 与 toCharacterId 不能相同：不支持自指关系' },
        { status: 400 },
      );
    }

    for (const [label, characterId] of [
      ['fromCharacterId', fromCharacterId],
      ['toCharacterId', toCharacterId],
    ] as const) {
      const character = getCharacter(characterId) as Record<string, unknown> | undefined;
      if (character === undefined) {
        return NextResponse.json(
          { error: `${label} 指向的人物不存在：id=${characterId}` },
          { status: 400 },
        );
      }
      if (Number(character.bookId) !== bookId) {
        return NextResponse.json(
          { error: `${label} 指向的人物不属于本书：id=${characterId} 的 bookId=${String(character.bookId)}` },
          { status: 400 },
        );
      }
    }

    const created: Record<string, unknown> | undefined = createCharacterRelation(bookId, {
      fromCharacterId,
      toCharacterId,
      relationType,
      description: optionalString(body.description),
    });

    if (created === undefined) {
      throw new Error('创建人物关系失败：createCharacterRelation 未返回有效行');
    }
    return NextResponse.json({ relation: created }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
