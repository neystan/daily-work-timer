import test from 'node:test';
import assert from 'node:assert/strict';
import { createAnimatedWidgetLayout } from '../src/lib/widget-motion.ts';
import type { WidgetLayout } from '../src/lib/widget-motion.ts';

/** 用可推进时钟驱动真实排队逻辑，不等待浏览器帧或访问窗口。 */
function fixture(reduced = false) {
  let time = 0;
  let nextId = 0;
  let size = { width: 140, height: 52 };
  const frames = new Map<number, () => void>();
  const calls: WidgetLayout[] = [];
  const queue = createAnimatedWidgetLayout(async (layout) => { calls.push(layout); size = layout; }, {
    size: () => size, reduced: () => reduced, now: () => time,
    frame: (callback) => { const id = ++nextId; frames.set(id, callback); return id; },
    cancel: (id) => { frames.delete(id); },
  });
  return { queue, calls, frames,
    /** 一次只运行当前帧，后续预约保留到下一次推进。 */
    async advance(milliseconds: number) {
      time += milliseconds;
      const pending = [...frames.values()]; frames.clear();
      for (const callback of pending) callback();
      await Promise.resolve(); await Promise.resolve();
    },
  };
}

test('小窗过渡分帧变更真实尺寸，最终才启用展开最小尺寸且结束无常驻帧', async () => {
  const run = fixture();
  const finished = run.queue.request({ width: 232, height: 82, expanded: true });
  await run.advance(45);
  assert.ok(run.calls[0].width > 140 && run.calls[0].width < 232);
  assert.equal(run.calls[0].expanded, false);
  await run.advance(135);
  await finished;
  assert.deepEqual(run.calls.at(-1), { width: 232, height: 82, expanded: true, layoutRevision: 1 });
  assert.ok(run.calls.every((layout) => layout.layoutRevision === 1), '同一尺寸目标的全部帧共享左下角锚点版本');
  assert.equal(run.frames.size, 0);
});

test('快速反向悬停从已确认尺寸回收，未完成的旧目标不会落地', async () => {
  const run = fixture();
  const first = run.queue.request({ width: 232, height: 82, expanded: true });
  await run.advance(45);
  const reached = run.calls.at(-1)!.width;
  const reversed = run.queue.request({ width: 140, height: 52, expanded: false });
  await run.advance(45);
  await run.advance(90);
  assert.ok(run.calls.at(-1)!.width < reached);
  await run.advance(90);
  await Promise.all([first, reversed]);
  assert.deepEqual(run.calls.at(-1), { width: 140, height: 52, expanded: false, layoutRevision: 2 });
  assert.equal(run.calls.some((layout) => layout.expanded), false);
  assert.equal(run.frames.size, 0);
});

test('减少动态效果或边缘拉伸立即落地，卸载取消尚未应用的帧', async () => {
  const reduced = fixture(true);
  await reduced.queue.request({ width: 232, height: 82, expanded: true });
  assert.equal(reduced.calls.length, 1);
  assert.equal(reduced.frames.size, 0);
  const resize = fixture();
  await resize.queue.request({ width: 232, height: 82, expanded: true, immediate: true });
  assert.equal(resize.calls.length, 1);
  const disposed = fixture();
  const pending = disposed.queue.request({ width: 232, height: 82, expanded: true });
  disposed.queue.dispose();
  await pending;
  await disposed.advance(180);
  assert.equal(disposed.calls.length, 0);
  assert.equal(disposed.frames.size, 0);
});

test('模式切换停止尚未发送的悬停帧，重新显示后仍可请求新的布局', async () => {
  const run = fixture();
  const opening = run.queue.request({ width: 232, height: 82, expanded: true });
  await run.advance(45);
  const sent = run.calls.length;
  run.queue.stop();
  await opening;
  await run.advance(180);
  assert.equal(run.calls.length, sent, '窗口切换期间不能继续写入旧悬停尺寸');
  assert.equal(run.frames.size, 0);
  await run.queue.request({ width: 140, height: 52, expanded: false, immediate: true });
  assert.equal(run.calls.at(-1)!.width, 140, '恢复显示后队列仍可使用');
});
