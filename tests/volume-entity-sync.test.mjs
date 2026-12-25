import assert from 'node:assert/strict';
import test from 'node:test';

import {
  chapterVolumeMatchKey,
  orderedVolumeDescriptorsFromChapters,
} from '../src/lib/volume-entity-sync.js';

test('orderedVolumeDescriptorsFromChapters 按章节顺序去重', () => {
  const chapters = [
    { id: 2, seq: 2, volume: '第二卷' },
    { id: 1, seq: 1, volume: '第一卷' },
    { id: 3, seq: 3, volume: '第一卷' },
    { id: 4, seq: 4, volume: null },
  ];
  assert.deepEqual(orderedVolumeDescriptorsFromChapters(chapters), [
    { matchKey: '第一卷', title: '第一卷' },
    { matchKey: '第二卷', title: '第二卷' },
  ]);
});

test('chapterVolumeMatchKey 与 volume-match 一致', () => {
  assert.equal(chapterVolumeMatchKey({ volume: ' 第一卷 ' }), '第一卷');
  assert.equal(chapterVolumeMatchKey({ volume: '' }), '');
});