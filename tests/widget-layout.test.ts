import assert from 'node:assert/strict';
import test from 'node:test';
import { createWidgetLayoutQueue, resizeWidget, widgetFontSize, widgetIdleSize, widgetMinimumHeight } from '../src/lib/widget-layout.ts';

test('小窗收起按文字宽度紧贴，长时间不会被固定宽度截断', () => {
  assert.deepEqual(widgetIdleSize(123.2, 34), { width: 140, height: 52 });
  assert.equal(widgetIdleSize(175, 34).width, 191);
  assert.equal(widgetFontSize(232), 34);
  assert.equal(widgetMinimumHeight(180), 72);
  assert.ok(widgetFontSize(232, 11) < widgetFontSize(232, 8));
});

test('八方向缩放保留内容最小高度，横向放大同步提高下限', () => {
  assert.deepEqual(resizeWidget({ width: 232, height: 82 }, 'NorthWest', 200, 200), { width: 180, height: 72 });
  assert.deepEqual(resizeWidget({ width: 232, height: 82 }, 'SouthEast', 100, 100), { width: 332, height: 182 });
  assert.ok(resizeWidget({ width: 232, height: 82 }, 'East', 100, 0).height >= widgetMinimumHeight(332));
});

test('原生尺寸请求串行合并，卸载丢弃未开始的变更', async () => {
  const calls: number[] = [];
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const queue = createWidgetLayoutQueue(async (layout) => { calls.push(layout.width); if (calls.length === 1) await blocked; });
  const first = queue.request({ width: 140, height: 52, expanded: false });
  void queue.request({ width: 232, height: 82, expanded: true });
  void queue.request({ width: 150, height: 52, expanded: false });
  assert.equal(queue.busy(), true);
  release();
  await first;
  assert.deepEqual(calls, [140, 150]);
  queue.dispose();
  await queue.request({ width: 232, height: 82, expanded: true });
  assert.deepEqual(calls, [140, 150]);
});
