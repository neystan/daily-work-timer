import assert from 'node:assert/strict';
import test from 'node:test';
import { timerRingProgress } from '../src/lib/timer-ring.ts';

test('圆环从满蓝递减，到达目标时归零', () => {
  assert.equal(timerRingProgress(0, 3600), 1);
  assert.equal(timerRingProgress(900, 3600), .75);
  assert.equal(timerRingProgress(3599, 3600), 1 / 3600);
  assert.equal(timerRingProgress(3600, 3600), 0);
});

test('超时每个目标时长增长一圈，满圈后回零并继续增长', () => {
  assert.equal(timerRingProgress(3601, 3600), 1 / 3600);
  assert.equal(timerRingProgress(5400, 3600), .5);
  assert.equal(timerRingProgress(7199, 3600), 3599 / 3600);
  assert.equal(timerRingProgress(7200, 3600), 0);
  assert.equal(timerRingProgress(9000, 3600), .5);
});

test('小数分钟目标和异常输入不会产生无效 SVG 数值', () => {
  assert.equal(timerRingProgress(7.5, 15), .5);
  assert.equal(timerRingProgress(-1, 15), 1);
  assert.equal(timerRingProgress(10, 0), 0);
  assert.equal(timerRingProgress(Infinity, 15), 0);
  assert.equal(timerRingProgress(10, NaN), 0);
});
