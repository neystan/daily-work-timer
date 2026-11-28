import test from 'node:test';
import assert from 'node:assert/strict';
import { createImmersiveQueue } from '../src/lib/immersive-mode.ts';

test('快速切换时只提交尚未开始的最新意图，最后结果和用户意图一致', async () => {
  const calls: boolean[] = [];
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const queue = createImmersiveQueue(async (enabled) => { calls.push(enabled); if (calls.length === 1) await blocked; return enabled; });
  const first = queue.request(true);
  await Promise.resolve(); await Promise.resolve();
  const second = queue.request(false);
  const last = queue.request(true);
  release();
  await Promise.all([first, second, last]);
  assert.deepEqual(calls, [true, true]);
  assert.equal(await queue.request(false), false);
});

test('失败不阻断后续切换，释放后排队操作不再触及窗口', async () => {
  let attempts = 0;
  const queue = createImmersiveQueue(async (enabled) => { if (++attempts === 1) throw new Error('fullscreen unavailable'); return enabled; });
  await assert.rejects(queue.request(true));
  assert.equal(await queue.request(false), false);
  const cancelled = queue.request(true);
  queue.dispose();
  assert.equal(await cancelled, false);
  assert.equal(attempts, 2);
});
