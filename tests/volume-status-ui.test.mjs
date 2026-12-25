import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  VOLUME_STATUS_INPUT_ERROR,
  VOLUME_STATUS_OPTIONS,
  normalizeVolumeStatusValue,
  parseVolumeStatusInput,
} from '../src/lib/volume-stats.js';

/**
 * 卷管理页「状态」下拉验收：
 *   - 纯函数：下拉选项（未设置 / planning / writing / finalized）、展示值归一化、
 *     选中值 → PATCH /api/volumes/[id] 的 status 字段（未设置 = null，非法值就地拦住）；
 *   - 页面源码级接入：<select> 渲染选项、无卷实体时不渲染、变更即 PATCH、成功后同步本地状态、
 *     失败（含 400）恢复已保存值并就地报错；
 *   - 接口层合法 / 非法 status（含 400 文案）由 tests/volume-status-api.test.mjs 覆盖。
 */

const pageSource = readFileSync(
  new URL('../src/app/books/[id]/volumes/page.tsx', import.meta.url),
  'utf8',
);

test('VOLUME_STATUS_OPTIONS：四个选项，依次为 未设置 / planning / writing / finalized', () => {
  assert.deepEqual(
    VOLUME_STATUS_OPTIONS.map((option) => ({ value: option.value, label: option.label })),
    [
      { value: '', label: '未设置' },
      { value: 'planning', label: 'planning' },
      { value: 'writing', label: 'writing' },
      { value: 'finalized', label: 'finalized' },
    ],
  );
});

test('normalizeVolumeStatusValue：只认 planning / writing / finalized，其余视为未设置（空串）', () => {
  assert.equal(normalizeVolumeStatusValue('planning'), 'planning');
  assert.equal(normalizeVolumeStatusValue('writing'), 'writing');
  assert.equal(normalizeVolumeStatusValue('finalized'), 'finalized');
  // 首尾空白归一
  assert.equal(normalizeVolumeStatusValue('  writing '), 'writing');
  // 未设置 / 脏值一律空串（下拉显示「未设置」）
  for (const bad of [null, undefined, '', '   ', 'draft', 'Writing', 'PLANNING', 'plan', 1, true, {}, []]) {
    assert.equal(normalizeVolumeStatusValue(bad), '', `${JSON.stringify(bad)} 应归一为未设置`);
  }
});

test('parseVolumeStatusInput：未设置（空 / 空白 / null）→ null，三个合法值原样', () => {
  assert.deepEqual(parseVolumeStatusInput(''), { ok: true, value: null });
  assert.deepEqual(parseVolumeStatusInput('   '), { ok: true, value: null });
  assert.deepEqual(parseVolumeStatusInput(null), { ok: true, value: null });
  assert.deepEqual(parseVolumeStatusInput(undefined), { ok: true, value: null });
  assert.deepEqual(parseVolumeStatusInput('planning'), { ok: true, value: 'planning' });
  assert.deepEqual(parseVolumeStatusInput('writing'), { ok: true, value: 'writing' });
  assert.deepEqual(parseVolumeStatusInput('finalized'), { ok: true, value: 'finalized' });
  assert.deepEqual(parseVolumeStatusInput(' finalized '), { ok: true, value: 'finalized' });
});

test('parseVolumeStatusInput：非法值返回 ok=false + 统一文案（前端拦截，不发请求）', () => {
  for (const bad of ['draft', 'Writing', 'plan', 'null', 1, true, {}, []]) {
    const parsed = parseVolumeStatusInput(bad);
    assert.equal(parsed.ok, false, `${JSON.stringify(bad)} 应判非法`);
    assert.equal(parsed.error, VOLUME_STATUS_INPUT_ERROR);
  }
});

test('卷管理面板：每卷渲染「状态」下拉，选项来自 VOLUME_STATUS_OPTIONS，当前值取卷实体 status', () => {
  // 纯函数接入
  assert.match(pageSource, /VOLUME_STATUS_OPTIONS/);
  assert.match(pageSource, /normalizeVolumeStatusValue/);
  assert.match(pageSource, /parseVolumeStatusInput/);
  // 卷实体类型带 status（GET /api/books/[id]/volumes 返回的字段）
  assert.match(pageSource, /status\?: string \| null;/);
  // 下拉渲染：<select> + 遍历选项 + 「状态」标签
  assert.match(pageSource, /<select/);
  assert.match(pageSource, /VOLUME_STATUS_OPTIONS\.map\(/);
  assert.match(pageSource, /<option/);
  assert.match(pageSource, /状态\n?\s*<\/label>|>\s*状态\s*<\/label>/);
  // 当前选中值来自本地草稿 / 卷实体 status 归一化结果
  assert.match(pageSource, /value=\{statusDrafts\[volumeId\] \?\? normalizeVolumeStatusValue\(entity\?\.status\)\}/);
  // 没有卷实体（未分卷占位 / 库里还没有卷行）时不渲染下拉
  assert.match(pageSource, /volumeId === undefined \? null : \(\s*<div className="volume-manager-status">/);
});

test('卷管理面板：变更下拉即 PATCH /api/volumes/[id] 传 status（未设置传 null）', () => {
  // 变更直接触发保存（无需按钮）
  assert.match(pageSource, /onChange=\{\(event\) => \{\s*void saveVolumeStatus\(volumeId, event\.target\.value\);/);
  // 请求：PATCH 到 /api/volumes/${volumeId}，body 就是 parseVolumeStatusInput 解析出的 value
  assert.match(pageSource, /const res = await fetch\(`\/api\/volumes\/\$\{volumeId\}`, \{/);
  assert.match(pageSource, /method: 'PATCH'/);
  assert.match(pageSource, /body: JSON\.stringify\(\{ status: parsed\.value \}\)/);
  // 「未设置」= '' → parseVolumeStatusInput 返回 value: null → 请求体 { status: null }
  assert.deepEqual(parseVolumeStatusInput(''), { ok: true, value: null });
  assert.match(pageSource, /parsed\.value === null \? '' : parsed\.value/);
});

test('卷管理面板：状态保存成功后同步本地状态并给提示', () => {
  // 用响应里的 volume 就地更新卷实体与草稿（失败 / 缺 volume 时回读 refreshData）
  assert.match(pageSource, /setVolumeEntities\(\(prev\) =>\s*prev\.map\(\(row\) => \(row\.id === updated\.id \? \{ \.\.\.row, \.\.\.updated \} : row\)\),/);
  assert.match(pageSource, /setStatusDrafts\(\(prev\) => \(\{\s*\.\.\.prev,\s*\[updated\.id\]: normalizeVolumeStatusValue\(updated\.status\),/);
  assert.match(pageSource, /await refreshData\(\);/);
  assert.match(pageSource, /setNotice\(parsed\.value === null \? '已清除卷状态' : `卷状态已保存（\$\{parsed\.value\}）`\)/);
  // 与已保存值一致时不重复请求
  assert.match(pageSource, /if \(nextValue === currentStatus\)/);
});

test('卷管理面板：状态保存失败（含 400）时恢复已保存值并就地报错', () => {
  // 非 2xx：用响应里的 error / message 文案（如 400 的「status 必须是 planning / writing / finalized 或 null」），
  // 取不到时兜底「保存卷状态失败（状态码）」
  assert.match(pageSource, /if \(!res\.ok\) throw new Error\(readError\(payload, `保存卷状态失败（\$\{res\.status\}）`\)\);/);
  assert.match(pageSource, /function readError\(payload: unknown, fallback: string\): string/);
  // catch 里：下拉草稿恢复成已保存的 currentStatus，错误写进 statusErrors[volumeId] 与页面级 error
  assert.match(pageSource, /setStatusDrafts\(\(prev\) => \(\{ \.\.\.prev, \[volumeId\]: currentStatus \}\)\);/);
  assert.match(pageSource, /setStatusErrors\(\(prev\) => \(\{ \.\.\.prev, \[volumeId\]: toMessage\(err\) \}\)\);/);
  assert.match(pageSource, /setError\(toMessage\(err\)\);/);
  // 就地错误文案渲染
  assert.match(pageSource, /statusErrors\[volumeId\] === undefined \? null : \(\s*<p className="error">\{statusErrors\[volumeId\]\}<\/p>/);
  // 非法选中值：前端拦截（不发请求）并就地报错
  assert.match(pageSource, /const parsed = parseVolumeStatusInput\(rawValue\);\s*if \(!parsed\.ok\) \{/);
  assert.match(pageSource, /setStatusErrors\(\(prev\) => \(\{ \.\.\.prev, \[volumeId\]: parsed\.error \}\)\);/);
});

test('卷管理面板：状态请求进行中下拉禁用，避免并发重复 PATCH', () => {
  assert.match(pageSource, /className="volume-manager-status-select"\s*disabled=\{busy\}/);
  assert.match(pageSource, /if \(busy\) \{\s*setStatusDrafts\(\(prev\) => \(\{ \.\.\.prev, \[volumeId\]: currentStatus \}\)\);\s*return;\s*\}/);
});

test('卷管理页只改状态：未引入新的状态管理库 / 未改其它页面入口', () => {
  assert.doesNotMatch(pageSource, /zustand|redux|jotai|swr|react-query/i);
  // 仍只调用既有接口（章节 / 书籍 / 书级卷改名 / 卷实体 PATCH）
  assert.match(pageSource, /fetch\(`\/api\/books\/\$\{bookId\}\/chapters`\)/);
  assert.match(pageSource, /fetch\(`\/api\/books\/\$\{bookId\}\/volumes`, \{\s*method: 'PATCH'/);
});
