import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSketchRange } from './stats-sketch-data.js';

test('默认周任务、各日柱与范围总投入严格相加一致', () => {
  const result = buildSketchRange('2026-11-23', '2026-11-29', 1100);
  assert.equal(result.total, 1440);
  assert.deepEqual(result.tasks, [600, 360, 300, 180]);
  assert.deepEqual(result.buckets.map((bucket) => bucket.total), [120, 180, 240, 120, 300, 180, 300]);
  assert.equal(result.grain.unit, 'day');
});

test('范围扩大或图表变窄会聚合，首尾日期与任务汇总保持一致', () => {
  for (const [from, to] of [['2026-01-03', '2026-12-27'], ['1000-01-01', '9999-12-31'], ['2024-02-28', '2024-03-01']]) {
    const result = buildSketchRange(from, to, 300);
    assert.ok(result.buckets.length <= result.capacity);
    assert.equal(result.buckets[0].from, from);
    assert.equal(result.buckets.at(-1).to, to);
    assert.equal(result.buckets.reduce((sum, bucket) => sum + bucket.total, 0), result.total);
    result.tasks.forEach((minutes, index) => assert.equal(result.buckets.reduce((sum, bucket) => sum + bucket.tasks[index], 0), minutes));
  }
  assert.notEqual(buildSketchRange('2026-01-03', '2026-12-27', 300).grain.unit, 'day');
});

test('自定义日期改变样例结果，非法或颠倒范围被拒绝', () => {
  assert.equal(buildSketchRange('2026-11-23', '2026-11-23', 900).total, 120);
  assert.notEqual(buildSketchRange('2026-11-23', '2026-11-30', 900).total, 1440);
  assert.throws(() => buildSketchRange('2026-02-30', '2026-03-02'), /日期/);
  assert.throws(() => buildSketchRange('2026-11-29', '2026-11-23'), /结束/);
});
