/** 串行提交全屏切换，尚未开始的旧意图会被最新一次点击替代。 */
export function createImmersiveQueue(apply: (enabled: boolean) => Promise<boolean>) {
  let revision = 0;
  let disposed = false;
  let actual = false;
  let queue: Promise<boolean> = Promise.resolve(false);
  return {
    /** 已在执行的原生操作先完成，最后一次意图始终最后应用。 */
    request(enabled: boolean): Promise<boolean> {
      const current = ++revision;
      queue = queue.catch(() => actual).then(async () => {
        if (disposed || current !== revision) return actual;
        actual = await apply(enabled);
        return actual;
      });
      return queue;
    },
    /** 卸载后不再执行排队中的窗口操作。 */
    dispose(): void { disposed = true; revision++; },
  };
}

interface LayoutSnapshot { face: DOMRect; parts: { element: HTMLElement; rect: DOMRect }[] }
const timerAnimations = new WeakMap<HTMLElement, Animation[]>();
const chromeAnimations = new WeakMap<HTMLElement, { animation: Animation; style: string }>();
const chromeSelector = '.daily-brand,.theme-toggle,.widget-toggle,.daily-nav,.task-sidebar,.focus-footer';

/** 保存当前实际视觉位置，快速反向切换也从用户此刻看到的位置继续。 */
export function captureTimerLayout(element: HTMLElement | null): LayoutSnapshot | null {
  return element ? { face: element.getBoundingClientRect(), parts: [...element.querySelectorAll<HTMLElement>('.focus-timer-heading,.focus-timer-note,.focus-timer-controls,.focus-timer-progress')].map((part) => ({ element: part, rect: part.getBoundingClientRect() })) } : null;
}

/** 在最终布局上反向投影旧矩形，只动画计时面，不复制数字或新增刷新循环。 */
export function animateTimerLayout(element: HTMLElement | null, before: LayoutSnapshot | null): Animation | null {
  if (!element || !before || !element.isConnected) return null;
  for (const animation of timerAnimations.get(element) ?? []) animation.cancel();
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return null;
  const after = element.getBoundingClientRect();
  if (!after.width || !after.height || !before.face.width || !before.face.height) return null;
  const dx = before.face.left - after.left, dy = before.face.top - after.top;
  const sx = before.face.width / after.width, sy = before.face.height / after.height;
  if (Math.abs(dx) + Math.abs(dy) + Math.abs(sx - 1) + Math.abs(sy - 1) < .01) return null;
  const timing = { duration: 280, easing: 'cubic-bezier(.16,1,.3,1)' };
  const animation = element.animate([
    { transformOrigin: '0 0', transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
    { transformOrigin: '0 0', transform: 'none' },
  ], timing);
  const motions = [animation];
  // 固定尺寸的按钮和统计文字反向补偿父级缩放，首帧不会突然缩小。
  for (const part of before.parts) {
    if (!part.element.isConnected) continue;
    const rect = part.element.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    motions.push(part.element.animate([
      { transformOrigin: '0 0', transform: `translate(${(part.rect.left - rect.left) / sx}px, ${(part.rect.top - rect.top) / sy}px) scale(${part.rect.width / rect.width}, ${part.rect.height / rect.height})` },
      { transformOrigin: '0 0', transform: 'none' },
    ], timing));
  }
  timerAnimations.set(element, motions);
  return animation;
}

/** 保存导航原位置和明度，布局收起时仍能在原位置短暂淡出。 */
export function captureTimerChrome(root: HTMLElement) {
  return [...root.querySelectorAll<HTMLElement>(chromeSelector)].map((element) => {
    const snapshot = { element, rect: element.getBoundingClientRect(), opacity: Number(getComputedStyle(element).opacity) };
    const active = chromeAnimations.get(element);
    if (active) { active.animation.cancel(); element.style.cssText = active.style; chromeAnimations.delete(element); }
    return snapshot;
  });
}

/** 只为过渡暂存原元素位置，不复制界面；结束或反向切换后清除所有临时样式。 */
export function animateTimerChrome(snapshots: ReturnType<typeof captureTimerChrome>, entering: boolean): void {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  for (const { element, rect, opacity } of snapshots) {
    const style = element.style.cssText;
    if (entering && rect.width && rect.height) Object.assign(element.style, { position: 'fixed', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, margin: '0', zIndex: '6' });
    const animation = element.animate([{ visibility: 'visible', opacity }, { visibility: 'visible', opacity: entering ? 0 : 1 }], { duration: entering ? 140 : 180, easing: 'ease-out' });
    const job = { animation, style };
    chromeAnimations.set(element, job);
    void animation.finished.catch(() => {}).finally(() => {
      if (chromeAnimations.get(element) !== job) return;
      element.style.cssText = style;
      chromeAnimations.delete(element);
    });
  }
}
