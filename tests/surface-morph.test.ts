import test from 'node:test';
import assert from 'node:assert/strict';
import { clockTransform, driveNativeMotion, interpolateRect, registerModeMorph, requestModeMorph, scheduleWindowMotion } from '../src/lib/surface-morph.ts';

test('窗口轨迹保留负屏幕坐标，计时画面按照实际回执保持同一屏幕位置', () => {
  const from = { x: -1800, y: 70, width: 1100, height: 800 };
  const to = { x: -1650, y: 600, width: 140, height: 52 };
  assert.deepEqual(interpolateRect(from, to, 0), from);
  assert.deepEqual(interpolateRect(from, to, 1), to);
  const clock = { x: 200, y: 260, width: 700, height: 160 };
  const screen = { x: -1500, y: 500, width: 210, height: 48 };
  const actual = { x: -1681, y: 401, width: 500, height: 400 };
  const transform = clockTransform(clock, screen, actual, 1.25);
  const values = [...transform.matchAll(/-?[\d.]+/g)].map((match) => Number(match[0]));
  assert.equal(actual.x + (values[0] + clock.x * values[2]) * 1.25, screen.x);
  assert.equal(actual.y + (values[1] + clock.y * values[3]) * 1.25, screen.y);
  assert.equal(clock.width * values[2] * 1.25, screen.width);
});

test('单一时间线等待原生回执再绘制，结束后没有常驻帧', async () => {
  let now = 0, inFlight = 0, frames = 0;
  const applied: number[] = [], painted: number[] = [];
  await driveNativeMotion(async (progress) => {
    assert.equal(inFlight++, 0);
    await Promise.resolve();
    inFlight--; applied.push(progress);
    return { x: 0, y: 0, width: 100, height: 50 };
  }, (progress) => { assert.equal(inFlight, 0); painted.push(progress); }, false, {
    now: () => now,
    frame: (callback) => { frames++; now += 90; callback(); return frames; }, cancel: () => {},
  });
  assert.deepEqual(painted, applied);
  assert.equal(applied[0], 0);
  assert.equal(applied.at(-1), 1);
  assert.equal(frames, 4);
  assert.ok(applied.every((value, i) => i === 0 || value >= applied[i - 1]));
});

test('过期原生令牌立即停止，减少动态效果只提交终点', async () => {
  let calls = 0, painted = 0;
  await assert.rejects(driveNativeMotion(async () => { calls++; return null; }, () => { painted++; }, true), /接管/);
  assert.equal(calls, 1); assert.equal(painted, 0);
  await driveNativeMotion(async (progress) => {
    assert.equal(progress, 1); calls++;
    return { x: 0, y: 0, width: 100, height: 50 };
  }, () => { painted++; }, true);
  assert.equal(calls, 2); assert.equal(painted, 1);
});

test('重复入口共用当前窗口过渡，释放后仍可反向切换', async () => {
  let finish!: () => void;
  const received: string[] = [];
  const stop = registerModeMorph(async (target) => { received.push(target); await new Promise<void>((resolve) => { finish = resolve; }); });
  try {
    const first = requestModeMorph('timer', async () => assert.fail('不应进入旧淡入路径'));
    assert.equal(requestModeMorph('timer', async () => {}), first);
    finish(); await first;
    const second = requestModeMorph('main', async () => {});
    finish(); await second;
    assert.deepEqual(received, ['timer', 'main']);
  } finally { stop(); }
});

test('沉浸与大小窗共享几何队列，失败释放后按最后窗口状态执行下一项', async () => {
  let release!: () => void;
  const calls: string[] = [];
  const first = scheduleWindowMotion(async () => { calls.push('immersive'); await new Promise<void>((resolve) => { release = resolve; }); throw new Error('cancelled'); });
  const second = scheduleWindowMotion(async () => { calls.push('timer'); });
  const rejected = assert.rejects(first, /cancelled/);
  await Promise.resolve();
  assert.deepEqual(calls, ['immersive']);
  release(); await rejected; await second;
  assert.deepEqual(calls, ['immersive', 'timer']);
});

test('后台帧停止也会有界完成，不把原生窗口留在过渡尺寸', async () => {
  let now = 0, cancelled = 0;
  const calls: number[] = [];
  await driveNativeMotion(async (progress) => {
    calls.push(progress); now = 400;
    return { x: 0, y: 0, width: 100, height: 50 };
  }, () => {}, false, { now: () => now, frame: () => 7, cancel: (id) => { assert.equal(id, 7); cancelled++; } });
  assert.deepEqual(calls, [0, 1]);
  assert.equal(cancelled, 1);
});
