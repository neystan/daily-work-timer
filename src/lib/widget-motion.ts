import type { WidgetSize } from './widget-layout.ts';

export interface WidgetLayout extends WidgetSize { expanded: boolean; immediate?: boolean; layoutRevision?: number }
interface WidgetMotionSource {
  size: () => WidgetSize;
  reduced: () => boolean;
  now: () => number;
  frame: (callback: () => void) => number;
  cancel: (frame: number) => void;
}

/** 在有限时间内插值真实窗口尺寸，反向悬停从上一笔已确认尺寸接续。 */
export function createAnimatedWidgetLayout(apply: (layout: WidgetLayout) => Promise<void>, source: WidgetMotionSource) {
  let desired: WidgetLayout | null = null;
  let generation = 0;
  let draining = false;
  let disposed = false;
  let frameId: number | null = null;
  let releaseFrame: (() => void) | null = null;
  const waiters = new Set<{ resolve: () => void; reject: (error: unknown) => void }>();

  /** 只在过渡进行时预约下一帧，停止或卸载后不保留循环。 */
  function nextFrame(): Promise<void> {
    return new Promise((resolve) => {
      releaseFrame = resolve;
      frameId = source.frame(() => { frameId = null; releaseFrame = null; resolve(); });
    });
  }

  /** 本批请求在最新目标稳定后一起完成，拉伸操作可等待所有尺寸变更。 */
  function settle(error?: unknown): void {
    for (const waiter of waiters) error === undefined ? waiter.resolve() : waiter.reject(error);
    waiters.clear();
  }

  /** 每次最多发送一笔原生尺寸请求，避免 IPC 堆积及迟到回复覆盖新状态。 */
  async function drain(): Promise<void> {
    if (draining || disposed) return;
    draining = true;
    let current = source.size();
    let start = current;
    let started = source.now();
    let revision = generation;
    try {
      while (desired && !disposed) {
        if (generation !== revision) { revision = generation; start = current; started = source.now(); }
        const goal = desired;
        const close = Math.abs(start.width - goal.width) < .8 && Math.abs(start.height - goal.height) < .8;
        const progress = source.reduced() || goal.immediate || close ? 1 : Math.min(1, Math.max(0, (source.now() - started) / 140));
        if (progress === 0) { await nextFrame(); continue; }
        // 正弦缓入缓出降低单步最大位移；原生尺寸每秒只能落地有限次，缓出曲线会把大跳步集中在首段。
        const eased = progress === 1 ? 1 : (1 - Math.cos(Math.PI * progress)) / 2;
        const next = {
          width: start.width + (goal.width - start.width) * eased,
          height: start.height + (goal.height - start.height) * eased,
          // 中间尺寸允许低于展开态最小值，最后一帧才切换系统最小尺寸。
          expanded: progress === 1 && goal.expanded,
          layoutRevision: revision,
        };
        await apply(next);
        current = next;
        if (generation === revision && progress === 1) desired = null;
        else if (generation === revision) await nextFrame();
      }
    } catch (error) { desired = null; settle(error); }
    finally {
      draining = false;
      if (desired && !disposed) void drain();
      else settle();
    }
  }

  /** 创建可等待的本批完成通知，不向外暴露原生调用过程。 */
  function completion(): Promise<void> {
    if (!draining && !desired) return Promise.resolve();
    return new Promise((resolve, reject) => { waiters.add({ resolve, reject }); });
  }

  return {
    /** 新状态立即替换动画目标，快速进出不先播放过时的完整动画。 */
    request(layout: WidgetLayout): Promise<void> {
      if (disposed) return Promise.resolve();
      desired = layout; generation++;
      const result = new Promise<void>((resolve, reject) => { waiters.add({ resolve, reject }); });
      void drain();
      return result;
    },
    /** 边缘拉伸前等待悬停过渡真正落地。 */
    flush: completion,
    /** 窗口切换时撤掉尚未发送的悬停帧，保留队列供小窗再次显示后使用。 */
    stop(): void {
      desired = null; generation++;
      if (frameId !== null) source.cancel(frameId);
      frameId = null; releaseFrame?.(); releaseFrame = null;
      if (!draining) settle();
    },
    /** 离开小窗时停止预约帧，已开始的原生调用由模式锁保护。 */
    dispose(): void {
      disposed = true; desired = null;
      if (frameId !== null) source.cancel(frameId);
      frameId = null; releaseFrame?.(); releaseFrame = null;
      settle();
    },
  };
}
