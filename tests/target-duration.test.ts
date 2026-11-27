import assert from 'node:assert/strict';
import test from 'node:test';
import { formatTargetDuration } from '../src/lib/target-duration.ts';

test('一小时以内保持分钟，超过后显示小时并保留剩余分钟', () => {
  assert.equal(formatTargetDuration(45), '45 分钟');
  assert.equal(formatTargetDuration(60), '60 分钟');
  assert.equal(formatTargetDuration(61), '1 小时 1 分钟');
  assert.equal(formatTargetDuration(90), '1 小时 30 分钟');
  assert.equal(formatTargetDuration(180), '3 小时');
});

test('小数分钟不会舍入成整小时，异常输入保持可显示值', () => {
  assert.equal(formatTargetDuration(.5), '0.5 分钟');
  assert.equal(formatTargetDuration(60.5), '1 小时 0.5 分钟');
  assert.equal(formatTargetDuration(123.456), '2 小时 3.456 分钟');
  assert.equal(formatTargetDuration(-1), '0 分钟');
  assert.equal(formatTargetDuration(NaN), '0 分钟');
});
