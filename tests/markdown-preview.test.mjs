import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { renderMarkdownPreview } from '../src/lib/markdown-preview.js';

test('renderMarkdownPreview：空 / 非字符串返回占位', () => {
  for (const input of ['', '   ', '\n', undefined, null, 1, {}]) {
    const html = renderMarkdownPreview(input);
    assert.match(html, /markdown-preview-empty/);
    assert.doesNotMatch(html, /<script/i);
  }
});

test('renderMarkdownPreview：标题与段落', () => {
  const html = renderMarkdownPreview('# 标题\n\n第一段。仍属同段。\n\n下一段。');
  assert.match(html, /<h1>标题<\/h1>/);
  assert.match(html, /<p>第一段。仍属同段。<\/p>/);
  assert.match(html, /<p>下一段。<\/p>/);
});

test('renderMarkdownPreview：粗斜体与行内代码', () => {
  const html = renderMarkdownPreview('**粗体** 与 *斜体* 和 `code`');
  assert.match(html, /<strong>粗体<\/strong>/);
  assert.match(html, /<em>斜体<\/em>/);
  assert.match(html, /<code>code<\/code>/);
});

test('renderMarkdownPreview：引用、列表、分隔线与围栏代码块', () => {
  const md = [
    '> 引用一行',
    '',
    '- 项 A',
    '- 项 B',
    '',
    '1. 有序一',
    '2. 有序二',
    '',
    '---',
    '',
    '```js',
    'const x = 1;',
    '```',
  ].join('\n');
  const html = renderMarkdownPreview(md);
  assert.match(html, /<blockquote><p>引用一行<\/p><\/blockquote>/);
  assert.match(html, /<ul><li>项 A<\/li><li>项 B<\/li><\/ul>/);
  assert.match(html, /<ol><li>有序一<\/li><li>有序二<\/li><\/ol>/);
  assert.match(html, /<hr \/>/);
  assert.match(html, /<pre><code class="language-js">const x = 1;<\/code><\/pre>/);
});

test('renderMarkdownPreview：拒绝 raw HTML / script 注入', () => {
  const html = renderMarkdownPreview('<script>alert(1)</script>\n\n**ok**');
  assert.doesNotMatch(html, /<script/i);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /<strong>ok<\/strong>/);
});

test('工作台编辑器：接入 Markdown 预览（编辑 / 预览 / 分栏）', () => {
  const source = readFileSync(
    new URL('../src/app/books/[id]/page.tsx', import.meta.url),
    'utf8',
  );

  assert.match(
    source,
    /import \{ renderMarkdownPreview \} from '\.\.\/\.\.\/\.\.\/lib\/markdown-preview\.js';/,
  );
  assert.match(source, /renderMarkdownPreview\(editContent\)/);
  assert.match(source, /editorViewMode === 'edit'/);
  assert.match(source, /editorViewMode === 'preview'/);
  assert.match(source, /editorViewMode === 'split'/);
  assert.match(source, /aria-label="Markdown 预览"/);
  assert.match(source, /markdown-preview-pane/);
  assert.match(source, /setEditorViewMode\('split'\)/);
});