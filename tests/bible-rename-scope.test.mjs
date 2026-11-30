import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { collectRenameChanges } from '../src/lib/bible.js';

describe('collectRenameChanges —— 设定集自身范围', () => {
  it('两个设定条目 + selfId：其它条目全字段替换，被改名条目标题不二次替换', () => {
    const plan = collectRenameChanges(
      {
        bible: [
          { id: 1, title: '李明', content: '李明是主角，李明很强。', aliases: '["小李","明哥"]' },
          { id: 2, title: '李明远', content: '李明远的旧名是李明。', aliases: '["明远","李明"]' },
        ],
        selfId: 1,
      },
      '李明',
      '李明轩',
    );

    assert.equal(plan.bibleCount, 2);
    assert.deepEqual(plan.chapters, []);
    assert.deepEqual(plan.outlines, []);

    // 被改名条目：titleAfter 原样取 to（即使 to 里含旧名也不二次替换），content 照常替换。
    assert.deepEqual(plan.bible[0], {
      id: 1,
      titleBefore: '李明',
      contentBefore: '李明是主角，李明很强。',
      aliasesBefore: ['小李', '明哥'],
      titleAfter: '李明轩',
      contentAfter: '李明轩是主角，李明轩很强。',
      aliasesAfter: ['小李', '明哥'],
      titleChanged: false,
      contentChanged: true,
      aliasesChanged: false,
      titleOccurrences: 0,
      contentOccurrences: 2,
      aliasOccurrences: 0,
      occurrences: 2,
    });

    // 其它条目：标题 / 内容 / 别名全被替换。
    assert.deepEqual(plan.bible[1], {
      id: 2,
      titleBefore: '李明远',
      contentBefore: '李明远的旧名是李明。',
      aliasesBefore: ['明远', '李明'],
      titleAfter: '李明轩远',
      contentAfter: '李明轩远的旧名是李明轩。',
      aliasesAfter: ['明远', '李明轩'],
      titleChanged: true,
      contentChanged: true,
      aliasesChanged: true,
      titleOccurrences: 1,
      // 「李明远的旧名是李明。」命中两处：标题般的「李明远」前缀 + 句末「李明」。
      contentOccurrences: 2,
      aliasOccurrences: 1,
      occurrences: 4,
    });

    assert.equal(plan.bibleOccurrences, 6); // 2 + 4
    assert.equal(plan.occurrences, 6);
  });

  it('别名规则：替换后去重、去空、与最终标题相同则剔除；null / 非法 JSON 不抛错', () => {
    const bible = [
      { id: 7, title: '阿强', content: '', aliases: '[" 阿强 ", "牛牛", "牛牛", " "]' },
      { id: 8, title: '阿强', content: '阿强很强', aliases: '["阿强"]' },
      { id: 9, title: '路人丙', content: '阿强路过', aliases: null },
      { id: 10, title: '路人丁', content: '阿强路过', aliases: '[1,2' },
    ];

    const plan = collectRenameChanges({ bible, selfId: 7 }, '阿强', '铁牛');

    // 自条目：别名里的旧名被替换，去空 + 去重。
    assert.deepEqual(plan.bible[0], {
      id: 7,
      titleBefore: '阿强',
      contentBefore: '',
      aliasesBefore: ['阿强', '牛牛'],
      titleAfter: '铁牛',
      contentAfter: '',
      // 别名「阿强」→「铁牛」后与最终标题「铁牛」相同 → 剔除，只留「牛牛」。
      aliasesAfter: ['牛牛'],
      titleChanged: false,
      contentChanged: false,
      aliasesChanged: true,
      titleOccurrences: 0,
      contentOccurrences: 0,
      aliasOccurrences: 1,
      occurrences: 1,
    });

    // 其它条目：别名替换结果与最终标题相同 → 剔除；标题与内容都被替换。
    assert.deepEqual(plan.bible[1], {
      id: 8,
      titleBefore: '阿强',
      contentBefore: '阿强很强',
      aliasesBefore: ['阿强'],
      titleAfter: '铁牛',
      contentAfter: '铁牛很强',
      aliasesAfter: [],
      titleChanged: true,
      contentChanged: true,
      aliasesChanged: true,
      titleOccurrences: 1,
      contentOccurrences: 1,
      aliasOccurrences: 1,
      occurrences: 3,
    });

    // aliases 为 null：按空数组处理，不抛错。
    assert.deepEqual(plan.bible[2], {
      id: 9,
      titleBefore: '路人丙',
      contentBefore: '阿强路过',
      aliasesBefore: [],
      titleAfter: '路人丙',
      contentAfter: '铁牛路过',
      aliasesAfter: [],
      titleChanged: false,
      contentChanged: true,
      aliasesChanged: false,
      titleOccurrences: 0,
      contentOccurrences: 1,
      aliasOccurrences: 0,
      occurrences: 1,
    });

    // aliases 为非法 JSON：不抛错，别名按兜底解析处理，且旧名不命中。
    const bad = plan.bible[3];
    assert.equal(bad.id, 10);
    assert.equal(Array.isArray(bad.aliasesBefore), true);
    assert.equal(bad.aliasOccurrences, 0);
    assert.equal(bad.contentAfter, '铁牛路过');
    assert.equal(bad.occurrences, 1);

    // from === to：短路，bible 计划为空。
    const same = collectRenameChanges({ bible, selfId: 7 }, '阿强', '阿强');
    assert.deepEqual(same.bible, []);
    assert.equal(same.bibleCount, 0);
    assert.equal(same.bibleOccurrences, 0);
    assert.equal(same.occurrences, 0);
  });

  it('from 为空 / from === to：bible 计划为空、计数全 0', () => {
    const bible = [
      { id: 1, title: '李明', content: '李明', aliases: '["小李"]' },
      { id: 2, title: '李明', content: '李明', aliases: '["小李"]' },
    ];

    const emptyFrom = collectRenameChanges({ bible, selfId: 1 }, '', '李明轩');
    assert.deepEqual(emptyFrom.bible, []);
    assert.equal(emptyFrom.bibleCount, 0);
    assert.equal(emptyFrom.bibleOccurrences, 0);
    assert.equal(emptyFrom.occurrences, 0);

    const sameName = collectRenameChanges({ bible, selfId: 1 }, '李明', '李明');
    assert.deepEqual(sameName.bible, []);
    assert.equal(sameName.bibleCount, 0);
    assert.equal(sameName.bibleOccurrences, 0);
    assert.equal(sameName.occurrences, 0);
  });

  it('章节 + 大纲 + 设定集同时命中：occurrences 为三者之和，各自条数正确', () => {
    const plan = collectRenameChanges(
      {
        chapters: [
          { id: 11, seq: 1, title: '李明登场', content: '李明来了，李明走了。' },
          { id: 12, seq: 2, title: '无关', content: '没有命中。' },
        ],
        outlines: [{ id: 21, seq: 1, title: '李明线', summary: '李明与李明远' }],
        bible: [
          { id: 31, title: '李明', content: '李明是主角。', aliases: '["小李"]' },
          { id: 32, title: '李明远', content: '李明的朋友', aliases: '["小明"]' },
        ],
        selfId: 31,
      },
      '李明',
      '李明轩',
    );

    assert.equal(plan.chapterCount, 1);
    assert.equal(plan.outlineCount, 1);
    assert.equal(plan.bibleCount, 2);

    assert.equal(plan.chapters[0].occurrences, 3); // 标题 1 + 正文 2
    assert.equal(plan.outlines[0].occurrences, 3); // 标题 1 + 摘要 2
    assert.equal(plan.bible[0].occurrences, 1); // 自条目标题不替换，仅正文 1
    assert.equal(plan.bible[1].occurrences, 2); // 标题 1 + 正文 1
    assert.equal(plan.bibleOccurrences, 3);
    assert.equal(plan.occurrences, 9); // 3 + 3 + 3
  });
});
