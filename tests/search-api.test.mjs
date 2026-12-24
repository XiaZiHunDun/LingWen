import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const support = fileURLToPath(new URL('./support/search-api-check.mjs', import.meta.url));

test('GET /api/search：FTS5 命中章节 / 大纲 / 设定并支持 limit', () => {
  execFileSync(process.execPath, ['--experimental-strip-types', support], {
    stdio: 'inherit',
    env: { ...process.env, LINGWEN_DB_PATH: ':memory:' },
  });
});