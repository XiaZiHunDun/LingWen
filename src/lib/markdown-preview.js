/**
 * 章节正文 Markdown → 安全 HTML 片段（纯函数，无 IO / 无 React）。
 * 编辑器预览使用：先转义全部用户文本，再插入有限标签；不解析 raw HTML。
 */

/** @param {unknown} value */
function toText(value) {
  return typeof value === 'string' ? value : '';
}

/** @param {string} text */
function escapeHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 行内语法：代码、`**粗体**`、`*斜体*`、`_斜体_`。
 * @param {string} line 已整体 escape 的单行文本
 */
function renderInline(line) {
  let out = line;
  out = out.replace(/`([^`]+)`/g, (_match, inner) => `<code>${inner}</code>`);
  out = out.replace(/\*\*([^*]+)\*\*/g, (_match, inner) => `<strong>${inner}</strong>`);
  out = out.replace(/__([^_]+)__/g, (_match, inner) => `<strong>${inner}</strong>`);
  out = out.replace(/\*([^*]+)\*/g, (_match, inner) => `<em>${inner}</em>`);
  out = out.replace(/_([^_]+)_/g, (_match, inner) => `<em>${inner}</em>`);
  return out;
}

/**
 * @param {string[]} lines
 * @param {number} index
 */
function isUlLine(lines, index) {
  return /^[-*]\s+/.test(lines[index] ?? '');
}

/**
 * @param {string[]} lines
 * @param {number} index
 */
function isOlLine(lines, index) {
  return /^\d+\.\s+/.test(lines[index] ?? '');
}

/**
 * 把章节 Markdown 正文渲染为可嵌入预览面板的 HTML（外层包 `div.markdown-preview-root`）。
 *
 * @param {unknown} markdown
 * @returns {string}
 */
export function renderMarkdownPreview(markdown) {
  const raw = toText(markdown);
  if (raw.trim() === '') {
    return '<div class="markdown-preview-root"><p class="markdown-preview-empty">（暂无正文）</p></div>';
  }

  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  const blocks = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];

    if (line.trim() === '') {
      index += 1;
      continue;
    }

  // fenced code
    if (line.trim().startsWith('```')) {
      const fence = line.trim();
      index += 1;
      const codeLines = [];
      while (index < lines.length && !lines[index].trim().startsWith('```')) {
        codeLines.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      const code = escapeHtml(codeLines.join('\n'));
      const lang = fence.slice(3).trim();
      const cls = lang === '' ? '' : ` class="language-${escapeHtml(lang)}"`;
      blocks.push(`<pre><code${cls}>${code}</code></pre>`);
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading !== null) {
      const level = heading[1].length;
      const inner = renderInline(escapeHtml(heading[2].trim()));
      blocks.push(`<h${level}>${inner}</h${level}>`);
      index += 1;
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line.trim())) {
      blocks.push('<hr />');
      index += 1;
      continue;
    }

    if (line.startsWith('>')) {
      const quoteLines = [];
      while (index < lines.length && lines[index].startsWith('>')) {
        quoteLines.push(lines[index].replace(/^>\s?/, ''));
        index += 1;
      }
      const inner = quoteLines.map((l) => renderInline(escapeHtml(l))).join('<br />');
      blocks.push(`<blockquote><p>${inner}</p></blockquote>`);
      continue;
    }

    if (isUlLine(lines, index)) {
      const items = [];
      while (index < lines.length && isUlLine(lines, index)) {
        const item = lines[index].replace(/^[-*]\s+/, '');
        items.push(`<li>${renderInline(escapeHtml(item))}</li>`);
        index += 1;
      }
      blocks.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    if (isOlLine(lines, index)) {
      const items = [];
      while (index < lines.length && isOlLine(lines, index)) {
        const item = lines[index].replace(/^\d+\.\s+/, '');
        items.push(`<li>${renderInline(escapeHtml(item))}</li>`);
        index += 1;
      }
      blocks.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    const paraLines = [];
    while (
      index < lines.length &&
      lines[index].trim() !== '' &&
      !lines[index].trim().startsWith('```') &&
      !lines[index].match(/^#{1,6}\s+/) &&
      !lines[index].startsWith('>') &&
      !isUlLine(lines, index) &&
      !isOlLine(lines, index) &&
      !/^(-{3,}|\*{3,}|_{3,})\s*$/.test(lines[index].trim())
    ) {
      paraLines.push(lines[index]);
      index += 1;
    }
    const inner = paraLines.map((l) => renderInline(escapeHtml(l))).join('<br />');
    blocks.push(`<p>${inner}</p>`);
  }

  return `<div class="markdown-preview-root">${blocks.join('')}</div>`;
}