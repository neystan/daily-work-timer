import test from 'node:test';
import assert from 'node:assert/strict';
import { animateWindowSurface, cancelWindowSurfaceMotion, transitionWindowMode, presentWindowSurface } from '../src/lib/surface-motion.ts';
import { subscribeWindowMode } from '../src/lib/native-window-mode.ts';
import type { NativeWindowModeSnapshot } from '../src/lib/native-window-mode.ts';

/** 以受控动画对象检查取消和模式请求顺序，不构造原生桌面环境。 */
function fixture(reduced = false) {
  const calls: { duration: number; cancelled: number; finish: () => void }[] = [];
  const surface = { isConnected: true, style: { opacity: '' },
    /** 隐藏窗口只读取同步布局，不预约可能被系统暂停的动画帧。 */
    getBoundingClientRect() { return { width: 1180, height: 850 }; },
    /** 保留动画的完成和取消入口，覆盖交错切换与失败恢复。 */
    animate(_frames: unknown, options: { duration: number }) {
      let resolve!: () => void, reject!: (error: Error) => void;
      const finished = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
      const call = { duration: options.duration, cancelled: 0, finish: resolve };
      calls.push(call);
      return { finished, cancel: () => { call.cancelled++; reject(new Error('cancelled')); } };
    },
  };
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { matchMedia: () => ({ matches: reduced }) } });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelector: () => surface } });
  return { surface: surface as unknown as HTMLElement, calls,
    /** 每项测试恢复全局对象，避免影响其他非原生测试。 */
    restore() {
      if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow); else Reflect.deleteProperty(globalThis, 'window');
      if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument); else Reflect.deleteProperty(globalThis, 'document');
    },
  };
}

test('窗口进场被新进场打断时只取消旧动画，结束后释放动画对象', async (context) => {
  const run = fixture(); context.after(run.restore);
  const first = animateWindowSurface(run.surface, 'main', 'enter');
  const second = animateWindowSurface(run.surface, 'main', 'enter');
  assert.equal(run.calls[0].cancelled, 1);
  run.calls[1].finish();
  await Promise.all([first, second]);
  assert.equal(run.calls[1].cancelled, 1);
  cancelWindowSurfaceMotion(run.surface);
  assert.equal(run.calls[1].cancelled, 1);
});

test('重复窗口请求共享退场，原生调用失败后取消填充并返回可重试状态', async (context) => {
  const run = fixture(); context.after(run.restore);
  let changes = 0;
  const first = transitionWindowMode('main', async () => { changes++; throw new Error('native failed'); });
  const second = transitionWindowMode('main', async () => { changes++; });
  assert.equal(first, second);
  assert.equal(changes, 0);
  const failed = assert.rejects(first, /native failed/);
  run.calls[0].finish();
  await failed;
  assert.equal(changes, 1);
  assert.equal(run.calls[0].cancelled, 1);
  const retried = transitionWindowMode('main', async () => { changes++; });
  run.calls[1].finish();
  await retried;
  assert.equal(changes, 2);
  assert.equal(run.calls[1].cancelled, 0, '原生返回后仍保留源退场，等待目标界面交接');
  cancelWindowSurfaceMotion(run.surface);
});

test('目标先透明且测量布局，再确认窗口显示，完成进场后恢复样式', async (context) => {
  const run = fixture(); context.after(run.restore);
  let presented = false;
  const result = presentWindowSurface(run.surface, 'main', async () => {
    assert.equal(run.surface.style.opacity, '0');
    assert.equal(run.calls.length, 0);
    presented = true;
    return true;
  }, () => true);
  await Promise.resolve();
  assert.equal(presented, true);
  assert.equal(run.calls.length, 1);
  run.calls[0].finish();
  await result;
  assert.equal(run.surface.style.opacity, '');
});

test('过时显示确认和失败恢复不覆盖后续准备中的透明首帧', async (context) => {
  const run = fixture(); context.after(run.restore);
  let release!: (value: boolean) => void;
  const slow = new Promise<boolean>((resolve) => { release = resolve; });
  let firstCurrent = true;
  const first = presentWindowSurface(run.surface, 'main', () => slow, () => firstCurrent);
  firstCurrent = false;
  cancelWindowSurfaceMotion(run.surface);
  const second = presentWindowSurface(run.surface, 'main', async () => true, () => true);
  await Promise.resolve();
  release(false);
  await first;
  assert.equal(run.surface.style.opacity, '0');
  run.calls[0].finish();
  await second;
  assert.equal(run.surface.style.opacity, '');
  await assert.rejects(presentWindowSurface(run.surface, 'main', async () => { throw new Error('present failed'); }, () => true));
  assert.equal(run.surface.style.opacity, '');
});

test('减少动态效果直接完成模式调用，不产生空间动画或延迟', async (context) => {
  const run = fixture(true); context.after(run.restore);
  let changed = false;
  await animateWindowSurface(run.surface, 'timer', 'enter');
  await transitionWindowMode('main', async () => { changed = true; });
  assert.equal(changed, true);
  assert.equal(run.calls.length, 0);
});

test('退场期间外部模式切换会撤销旧请求，不在动画结束后反向覆盖新模式', async (context) => {
  const run = fixture(); context.after(run.restore);
  let changed = false;
  const pending = transitionWindowMode('main', async () => { changed = true; });
  cancelWindowSurfaceMotion(run.surface);
  await pending;
  assert.equal(changed, false);
});

test('较新的同模式恢复先到时解除源退场，迟到的反向事件不能重新隐藏界面', async (context) => {
  const run = fixture(); context.after(run.restore);
  let emit!: (snapshot: NativeWindowModeSnapshot) => void;
  const accepted: NativeWindowModeSnapshot[] = [];
  const stop = subscribeWindowMode({
    listen: async (receive) => { emit = receive; return () => {}; }, snapshot: async () => null,
  }, (snapshot) => { accepted.push(snapshot); cancelWindowSurfaceMotion(run.surface); }, (error) => assert.fail(String(error)));
  context.after(stop);
  await Promise.resolve();
  const leaving = animateWindowSurface(run.surface, 'main', 'exit');
  run.calls[0].finish(); await leaving;
  emit({ mode: 'main', revision: 2 });
  emit({ mode: 'timer', revision: 1 });
  assert.deepEqual(accepted, [{ mode: 'main', revision: 2 }]);
  assert.equal(run.calls[0].cancelled, 1);
});
