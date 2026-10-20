import test from 'node:test';
import assert from 'node:assert/strict';
import { editDistanceAtMost2, findSimilarBlockId, similarIdHint } from '../../src/bn/block-id-hint.js';

const A = '0f492992-99bf-438e-8db2-d9eb741aa061'; // 真实块 id（Windows 现场正确值）
const B = '0f4d2a92-99bf-438e-8db2-d9eb741aa061'; // 模型抄错的值（9→d、2→a）

test('editDistanceAtMost2: 真实距离与哨兵', () => {
  assert.equal(editDistanceAtMost2(A, A), 0);
  assert.equal(editDistanceAtMost2(A, B), 2);          // 现场实锤：距离 2，必须命中
  assert.equal(editDistanceAtMost2('abc', 'abcx'), 1); // 插入
  assert.equal(editDistanceAtMost2('abc', 'ab'), 1);   // 删除
  assert.equal(editDistanceAtMost2('abcdef', 'xxxxxx'), 3); // 超 2 → 哨兵
  assert.equal(editDistanceAtMost2('abc', 'abcde'), 2);     // 2 次插入，真实距离在阈值内
  assert.equal(editDistanceAtMost2('abc', 'abcdef'), 3);     // 3 次插入 → 哨兵
  assert.equal(editDistanceAtMost2('', ''), 0);
  assert.equal(editDistanceAtMost2('a', 'b'), 1);
});

test('editDistanceAtMost2: 剪枝行最小值提前退出', () => {
  // 前缀即分歧：行内最小值超阈值时中途退出，结果仍正确
  assert.equal(editDistanceAtMost2('aaaaaaaaaa', 'bbbbbbbbbb'), 3);
});

test('findSimilarBlockId: 命中最近块，平手取先出现', () => {
  const blocks = [
    { id: '11111111-1111-1111-1111-111111111111', content: [{ text: '第一块' }] },
    { id: A, content: [{ text: '第55页标题' }] },
  ];
  const hit = findSimilarBlockId(B, blocks);
  assert.ok(hit, '现场错 id 必须命中');
  assert.equal(hit.block.id, A);
  assert.equal(hit.distance, 2);
  // 无命中（距离 3）
  assert.equal(findSimilarBlockId('99999999-9999-9999-9999-999999999999', blocks), null);
  // 健壮性
  assert.equal(findSimilarBlockId('', blocks), null);
  assert.equal(findSimilarBlockId(B, null), null);
  assert.equal(findSimilarBlockId(B, [null, {}, { id: 123 }, { id: A }]).block.id, A);
});

test('findSimilarBlockId: 平手取先出现', () => {
  const near1 = '0f4d2a92-99bf-438e-8db2-d9eb741aa062'; // 相对 B 距离 1
  const near2 = '0f4d2a92-99bf-438e-8db2-d9eb741aa063'; // 相对 B 距离 1
  const blocks = [{ id: near2 }, { id: near1 }];
  assert.equal(findSimilarBlockId(B, blocks).block.id, near2); // 先出现者胜
});

test('similarIdHint: 文案含正确 id、位置、逐字符复制指引；无命中为空串', () => {
  const blocks = [
    { id: '11111111-1111-1111-1111-111111111111', type: 'heading', content: [{ text: '# 第 54 页' }] },
    { id: A, type: 'heading', content: [{ text: '# 第 55 页：符药求子' }] },
  ];
  const hint = similarIdHint(B, blocks);
  assert.match(hint, /疑似 id 抄写错误/);
  assert.ok(hint.includes(A), '必须包含完整正确 id');
  assert.match(hint, /第 2 块/);
  assert.match(hint, /编辑距离 2/);
  assert.match(hint, /逐字符复制/);
  assert.ok(hint.includes('第 55 页：符药求子'), '包含块开头文字帮助人工确认');
  assert.equal(similarIdHint('99999999-9999-9999-9999-999999999999', blocks), '');
});
