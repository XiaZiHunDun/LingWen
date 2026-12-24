import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const support = fileURLToPath(new URL('./support/rollup-api-check.mjs', import.meta.url));

test('GET /api/books/[id]/rollup 预览派生提要并读取缓存', () => {
  execFileSync(process.execPath, ['--experimental-strip-types', support], { stdio: 'inherit' });
});