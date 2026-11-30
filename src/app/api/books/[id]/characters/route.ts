import { NextResponse } from 'next/server';
import { initDb } from '@/lib/db.js';
import {
  CHARACTER_STATUSES,
  DEFAULT_CHARACTER_STATUS,
  createCharacter,
  getBook,
  listCharacters,
} from '@/lib/repo.js';

/** 解析路由段的 id：必须是有限整数，否则返回 null（调用方回 400）。 */
function parseId(raw: string): number | null {
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value)) return null;
  return value;
}

/** 可选的字符串字段：非字符串一律按 null 处理（aliases / role / description 用）。 */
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
 * 校验人物状态：缺省（undefined / null）按默认 'active'；非法值返回 null（调用方回 400）。
 * @param value 请求体里的原始值
 * @returns 合法状态或 null
 */
function normalizeStatus(value: unknown): string | null {
  if (value === undefined || value === null) return DEFAULT_CHARACTER_STATUS;
  if (typeof value !== 'string' || !CHARACTER_STATUSES.includes(value)) return null;
  return value;
}

/**
 * GET /api/books/[id]/characters —— 列出某本书的全部人物卡（按 id 升序）。
 *
 * 响应结构：`{ characters: Character[] }`，与 chapters API 的 `{ chapters: [...] }` 一致；
 * 单行字段为 camelCase：id / bookId / name / aliases / role / description / status /
 * createdAt / updatedAt（aliases 为逗号分隔文本，可能为 null）。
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
    const rows = listCharacters(bookId) as Array<Record<string, unknown>>;
    return NextResponse.json({ characters: rows });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}

/**
 * POST /api/books/[id]/characters —— 为某本书新建一个人物卡。
 *
 * 请求体：`{ name: string（必填）, aliases?, role?, description?, status? }`。
 * name trim 后为空 → 400 且不写库；status 非法（非 active / archived）→ 400；
 * status 缺省为 'active'；aliases / role / description 为空串时落库为 null。
 *
 * 成功返回 201 `{ character: Character }`（与 chapters API 的 `{ chapter }` 风格一致）。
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

    const name = normalizeName(body.name);
    if (name === null) {
      return NextResponse.json({ error: '人物名称不能为空：name 必填' }, { status: 400 });
    }

    const status = normalizeStatus(body.status);
    if (status === null) {
      return NextResponse.json(
        { error: "status 非法：仅支持 'active' / 'archived'" },
        { status: 400 },
      );
    }

    const created: Record<string, unknown> | undefined = createCharacter(bookId, {
      name,
      aliases: optionalString(body.aliases),
      role: optionalString(body.role),
      description: optionalString(body.description),
      status,
    });

    if (created === undefined) {
      throw new Error('创建人物失败：createCharacter 未返回有效行');
    }
    return NextResponse.json({ character: created }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  }
}
