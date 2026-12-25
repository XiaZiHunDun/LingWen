import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildVolumeCoverImgTag,
  coverMediaTypeFromPath,
  enrichVolumeTitlePageHtml,
} from '../src/lib/book-epub-cover.js';
import { buildVolumeTitlePageHtml } from '../src/lib/book-epub-volume.js';

test('coverMediaTypeFromPath：四种位图扩展名按扩展名映射', () => {
  assert.equal(coverMediaTypeFromPath('cover.jpg'), 'image/jpeg');
  assert.equal(coverMediaTypeFromPath('cover.jpeg'), 'image/jpeg');
  assert.equal(coverMediaTypeFromPath('cover.png'), 'image/png');
  assert.equal(coverMediaTypeFromPath('cover.webp'), 'image/webp');
  assert.equal(coverMediaTypeFromPath('cover.gif'), 'image/gif');
});

test('coverMediaTypeFromPath：目录里的点不影响判定，且大小写不敏感', () => {
  assert.equal(coverMediaTypeFromPath('volumes/vol.1/cover.PNG'), 'image/png');
  assert.equal(coverMediaTypeFromPath('volumes/第一卷 风起/cover.JPeG'), 'image/jpeg');
  assert.equal(coverMediaTypeFromPath('./a.b/c.GIF'), 'image/gif');
});

test('coverMediaTypeFromPath：先剥掉 query / hash 再判定', () => {
  assert.equal(coverMediaTypeFromPath('cover.png?v=2'), 'image/png');
  assert.equal(coverMediaTypeFromPath('cover.jpg#top'), 'image/jpeg');
});

test('coverMediaTypeFromPath：未知扩展名 / 无扩展名 / 非字符串兜底 application/octet-stream', () => {
  // 映射表只收录 EPUB 3 core media types 的四种位图格式，其余一律兜底，
  // 便于调用方用「是否等于 application/octet-stream」把非图片文件挡在打包之外。
  assert.equal(coverMediaTypeFromPath('cover.svg'), 'application/octet-stream');
  assert.equal(coverMediaTypeFromPath('cover.bmp'), 'application/octet-stream');
  assert.equal(coverMediaTypeFromPath('cover.tiff'), 'application/octet-stream');
  assert.equal(coverMediaTypeFromPath('cover.txt'), 'application/octet-stream');
  assert.equal(coverMediaTypeFromPath('volumes/cover'), 'application/octet-stream');
  assert.equal(coverMediaTypeFromPath('.gitignore'), 'application/octet-stream');
  assert.equal(coverMediaTypeFromPath(''), 'application/octet-stream');
  assert.equal(coverMediaTypeFromPath(null), 'application/octet-stream');
  assert.equal(coverMediaTypeFromPath(undefined), 'application/octet-stream');
  assert.equal(coverMediaTypeFromPath(42), 'application/octet-stream');
});

test('buildVolumeCoverImgTag：输出 XHTML 自闭合 img 标签', () => {
  assert.equal(
    buildVolumeCoverImgTag('volumes/vol-1/cover.jpg', '第一卷 风起'),
    '<img src="volumes/vol-1/cover.jpg" alt="第一卷 风起"/>',
  );
});

test('buildVolumeCoverImgTag：href 与 alt 都做 HTML 属性转义', () => {
  assert.equal(
    buildVolumeCoverImgTag('covers/a&b"c<d>e\'f.png', '卷 <一> & "二"'),
    '<img src="covers/a&amp;b&quot;c&lt;d&gt;e&apos;f.png"'
      + ' alt="卷 &lt;一&gt; &amp; &quot;二&quot;"/>',
  );
});

test('buildVolumeCoverImgTag：非字符串按空串处理', () => {
  assert.equal(buildVolumeCoverImgTag(null, undefined), '<img src="" alt=""/>');
  assert.equal(buildVolumeCoverImgTag(123, { title: 'x' }), '<img src="" alt=""/>');
});

test('enrichVolumeTitlePageHtml：封面插到 <h1> 之前，其余内容原样保留', () => {
  const page = buildVolumeTitlePageHtml({ volumeTitle: '第一卷 风起', bookTitle: '灵文' });
  const enriched = enrichVolumeTitlePageHtml(page, 'volumes/vol-1/cover.png');

  assert.equal(
    enriched,
    '<section epub:type="titlepage">'
      + '<img src="volumes/vol-1/cover.png" alt="第一卷 风起"/>'
      + '<h1>第一卷 风起</h1><p>灵文</p></section>',
  );
  assert.ok(enriched.indexOf('<img ') < enriched.indexOf('<h1>'));
  assert.ok(enriched.includes('<h1>第一卷 风起</h1><p>灵文</p>'));
});

test('enrichVolumeTitlePageHtml：coverHref 为空串 / null / undefined / 非字符串时原样返回', () => {
  const page = buildVolumeTitlePageHtml({ volumeTitle: '第一卷 风起', volumeSummary: '简介。' });

  assert.equal(enrichVolumeTitlePageHtml(page, ''), page);
  assert.equal(enrichVolumeTitlePageHtml(page, null), page);
  assert.equal(enrichVolumeTitlePageHtml(page, undefined), page);
  assert.equal(enrichVolumeTitlePageHtml(page), page);
  assert.equal(enrichVolumeTitlePageHtml(page, '   '), page);
  assert.equal(enrichVolumeTitlePageHtml(page, 0), page);
  assert.equal(enrichVolumeTitlePageHtml(page, { href: 'cover.png' }), page);
  // 「原样返回」= 逐字节相同，不引入任何额外空白或标签
  assert.equal(enrichVolumeTitlePageHtml(page, '').length, page.length);
});

test('enrichVolumeTitlePageHtml：alt 取 <h1> 内文且不二次转义', () => {
  const page = buildVolumeTitlePageHtml({ volumeTitle: 'A & B <卷一>' });
  assert.equal(
    enrichVolumeTitlePageHtml(page, 'cover.jpg'),
    '<section epub:type="titlepage">'
      + '<img src="cover.jpg" alt="A &amp; B &lt;卷一&gt;"/>'
      + '<h1>A &amp; B &lt;卷一&gt;</h1></section>',
  );
});

test('enrichVolumeTitlePageHtml：显式 volumeTitle 优先作为 alt，并做转义', () => {
  const page = buildVolumeTitlePageHtml({ volumeTitle: '第一卷' });
  assert.equal(
    enrichVolumeTitlePageHtml(page, 'cover.webp', '封面 "一" & 二'),
    '<section epub:type="titlepage">'
      + '<img src="cover.webp" alt="封面 &quot;一&quot; &amp; 二"/>'
      + '<h1>第一卷</h1></section>',
  );
});

test('enrichVolumeTitlePageHtml：href 里的特殊字符会被转义', () => {
  const page = '<section epub:type="titlepage"><h1>卷</h1></section>';
  assert.equal(
    enrichVolumeTitlePageHtml(page, 'covers/a&b"c.png'),
    '<section epub:type="titlepage">'
      + '<img src="covers/a&amp;b&quot;c.png" alt="卷"/>'
      + '<h1>卷</h1></section>',
  );
});

test('enrichVolumeTitlePageHtml：href 首尾空白被裁剪', () => {
  const page = '<section epub:type="titlepage"><h1>卷</h1></section>';
  assert.equal(
    enrichVolumeTitlePageHtml(page, '  cover.gif  '),
    '<section epub:type="titlepage"><img src="cover.gif" alt="卷"/><h1>卷</h1></section>',
  );
});

test('enrichVolumeTitlePageHtml：没有 <h1> 时退化插到 <section> 开标签之后 / 无 section 时前置', () => {
  assert.equal(
    enrichVolumeTitlePageHtml('<section epub:type="titlepage"><p>无标题</p></section>', 'c.png'),
    '<section epub:type="titlepage"><img src="c.png" alt=""/><p>无标题</p></section>',
  );
  assert.equal(
    enrichVolumeTitlePageHtml('<p>裸片段</p>', 'c.png'),
    '<img src="c.png" alt=""/><p>裸片段</p>',
  );
});

test('enrichVolumeTitlePageHtml：titlePageHtml 非字符串按空串处理', () => {
  assert.equal(enrichVolumeTitlePageHtml(null, ''), '');
  assert.equal(enrichVolumeTitlePageHtml(undefined, 'c.png'), '<img src="c.png" alt=""/>');
});
