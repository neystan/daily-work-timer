type SurfaceMode = 'main' | 'timer';
const active = new WeakMap<HTMLElement, Animation>();
const prepared = new WeakMap<HTMLElement, { opacity: string }>();

/** 减少动态效果和资源诊断场景跳过空间变化，保留界面状态本身。 */
export function reducedSurfaceMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches || window.__DAILY_TIMER_RESOURCE_PROBE__ === true;
}

/** 用短促的收拢、展开表达同一个计时器在两种窗口之间切换。 */
export async function animateWindowSurface(element: HTMLElement | undefined | null, mode: SurfaceMode, phase: 'enter' | 'exit'): Promise<boolean> {
  if (!element || !element.isConnected || reducedSurfaceMotion() || typeof element.animate !== 'function') return true;
  active.get(element)?.cancel();
  const scale = mode === 'main' ? .97 : 1.045;
  const animation = element.animate(phase === 'enter'
    ? [{ opacity: 0, transform: `scale(${scale})` }, { opacity: 1, transform: 'scale(1)' }]
    : [{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: `scale(${scale})` }],
  { duration: phase === 'enter' ? 160 : 90, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'both' });
  active.set(element, animation);
  let completed = false;
  try { await animation.finished; completed = true; return true; }
  catch { return false; }
  finally { if ((phase === 'enter' || !completed) && active.get(element) === animation) { active.delete(element); animation.cancel(); } }
}

/** 卸载时释放正在运行的短动画，不留下合成层。 */
export function cancelWindowSurfaceMotion(element: HTMLElement | undefined | null): void {
  if (!element) return;
  active.get(element)?.cancel(); active.delete(element);
  const pending = prepared.get(element);
  if (pending) { element.style.opacity = pending.opacity; prepared.delete(element); }
}

let switching: Promise<void> | null = null;
/** 原生尺寸切换前完成退场；重复点击共享同一次模式请求。 */
export function transitionWindowMode(target: SurfaceMode, change: () => Promise<void>): Promise<void> {
  if (switching) return switching;
  switching = (async () => {
    const previous = target === 'main' ? 'timer' : 'main';
    const source = document.querySelector<HTMLElement>(`[data-window-surface="${previous}"]`);
    if (!await animateWindowSurface(source, previous, 'exit')) return;
    try { await change(); }
    catch (error) { cancelWindowSurfaceMotion(source); throw error; }
  })().finally(() => { switching = null; });
  return switching;
}

/** 先建立目标透明首帧和同步布局，再确认原生显示，最后播放进场以消除满亮闪回。 */
export async function presentWindowSurface(element: HTMLElement | null, mode: SurfaceMode, present: () => Promise<boolean>, current: () => boolean): Promise<void> {
  if (!element || !element.isConnected || !current()) return;
  cancelWindowSurfaceMotion(element);
  const preparation = { opacity: element.style.opacity };
  prepared.set(element, preparation);
  if (!reducedSurfaceMotion()) element.style.opacity = '0';
  try {
    element.getBoundingClientRect();
    if (await present() && current()) await animateWindowSurface(element, mode, 'enter');
  } finally {
    if (prepared.get(element) === preparation) { element.style.opacity = preparation.opacity; prepared.delete(element); }
  }
}
