/** 人物卡表单纯函数的类型声明（实现见 character-form.js）。 */

export interface CharacterFormInput {
  name?: unknown;
  aliases?: unknown;
  role?: unknown;
  description?: unknown;
  status?: unknown;
}

export interface CharacterFormValue {
  name: string;
  aliases: string | null;
  role: string | null;
  description: string | null;
  status: string;
}

export interface CharacterPatch {
  name?: string;
  aliases?: string | null;
  role?: string | null;
  description?: string | null;
  status?: string;
}

export interface CharacterFormFields {
  name: string;
  aliases: string;
  role: string;
  description: string;
  status: string;
}

export declare const CHARACTER_STATUSES: string[];

export declare const DEFAULT_CHARACTER_STATUS: string;

export declare const CHARACTER_STATUS_LABELS: Record<string, string>;

export declare function characterStatusLabel(status: unknown): string;

export declare function normalizeCharacterAliases(value: unknown): string | null;

export declare function normalizeOptionalText(value: unknown): string | null;

export declare function normalizeCharacterStatus(value: unknown): string | null;

export declare function normalizeCharacterInput(
  input: CharacterFormInput | null | undefined,
):
  | { ok: true; value: CharacterFormValue }
  | { ok: false; error: string };

export declare function diffCharacterInput(
  original: CharacterFormInput | null | undefined,
  next: CharacterFormInput | null | undefined,
): CharacterPatch;

export declare function characterFormValues(
  row: CharacterFormInput | null | undefined,
): CharacterFormFields;
