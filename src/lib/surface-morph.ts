import { reducedSurfaceMotion } from './surface-motion.ts';

export interface MotionRect { x: number; y: number; width: number; height: number }
export interface MotionPlan { token: number; from: MotionRect; to: MotionRect; scaleFactor: number }
export type MotionTarget = 'main' | 'timer' | 'immersive' | 'windowed';
export interface MotionResult { mode: 'main' | 'timer'; revision: number; immersive: boolean }
interface SurfaceSnapshot { canvas: HTMLElement; clock: MotionRect; scroll: { element: Element; x: number; y: number }[] }
interface FrameSource {
  now: () => number;
  frame: (callback: () => void) => number;
  cancel: (id: number) => void;
}

let modeHandler: ((target: 'main' | 'timer') => Promise<void>) | null = null;
let modePending: Promise<void> | null = null;
let geometryPending: Promise<unknown> = Promise.resolve();

/** 沉浸与主小窗切换共用几何队列，两个前端入口不能同时准备或还原画布。 */
export function scheduleWindowMotion<T>(operation: () => Promise<T>): Promise<T> {
  const next = geometryPending.then(operation);
  geometryPending = next.catch(() => {});
  return next;
}

/** 单个 WebView 的宿主负责预备两种布局，窗口入口只提交切换意图。 */
export function registerModeMorph(handler: typeof modeHandler): () => void {
  modeHandler = handler;
  return () => { if (modeHandler === handler) modeHandler = null; };
}

/** 重复点击共享同一次空间过渡，避免两个窗口几何请求同时运行。 */
export function requestModeMorph(target: 'main' | 'timer', fallback: () => Promise<void>): Promise<void> {
  if (modePending) return modePending;
  modePending = (modeHandler ? modeHandler(target) : fallback()).finally(() => { modePending = null; });
  return modePending;
}

/** 同一缓动同时用于原生边界与画面，目标矩形始终保留负坐标显示器位置。 */
export function interpolateRect(from: MotionRect, to: MotionRect, progress: number): MotionRect {
  const p = Math.max(0, Math.min(1, progress));
  return { x: from.x + (to.x - from.x) * p, y: from.y + (to.y - from.y) * p,
    width: from.width + (to.width - from.width) * p, height: from.height + (to.height - from.height) * p };
}

/** 给内在文字和 ResizeObserver 一次布局机会，后台暂停 RAF 时也在短超时内释放。 */
export function waitForSurfaceLayout(): Promise<void> {
  return new Promise((resolve) => {
    let frame: number | undefined;
    /** 任一入口完成都清除另一项预约，避免在结束后留下回调。 */
    function finish(): void {
      clearTimeout(timer);
      if (frame !== undefined) cancelAnimationFrame(frame);
      resolve();
    }
    const timer = setTimeout(finish, 80);
    frame = requestAnimationFrame(finish);
  });
}

/** 由实际窗口回执反算画布位置，数字在屏幕空间沿同一条路径移动。 */
export function clockTransform(clock: MotionRect, screenClock: MotionRect, actual: MotionRect, scale: number): string {
  const sx = screenClock.width / (clock.width * scale), sy = screenClock.height / (clock.height * scale);
  return `translate(${(screenClock.x - actual.x) / scale - clock.x * sx}px, ${(screenClock.y - actual.y) / scale - clock.y * sy}px) scale(${sx}, ${sy})`;
}

/** 仅在有限过渡期间预约帧；逐帧等待原生回执，不堆积 IPC 或另起独立 CSS 时间线。 */
export async function driveNativeMotion(step: (progress: number) => Promise<MotionRect | null>, paint: (progress: number, actual: MotionRect) => void,
  reduced = reducedSurfaceMotion(), source: FrameSource = { now: () => performance.now(), frame: (callback) => requestAnimationFrame(callback), cancel: (id) => cancelAnimationFrame(id) },
  current: () => boolean = () => true): Promise<void> {
  const start = source.now();
  let progress = reduced ? 1 : 0;
  while (current()) {
    const eased = 1 - (1 - progress) ** 3;
    const actual = await step(eased);
    if (!actual || !current()) throw new Error('窗口过渡已由新的窗口操作接管。');
    paint(eased, actual);
    if (progress === 1) return;
    await new Promise<void>((resolve) => {
      let id: number | undefined;
      let settled = false;
      /** 后台窗口的 RAF 可能暂停，用单次兜底释放本帧，不留下永远占用的几何队列。 */
      function finish(): void {
        if (settled) return;
        settled = true;
        clearTimeout(watchdog);
        resolve();
      }
      const watchdog = setTimeout(() => { if (id !== undefined) source.cancel(id); finish(); }, 80);
      id = source.frame(finish);
    });
    progress = Math.min(1, Math.max(progress, (source.now() - start) / 360));
  }
  throw new Error('窗口过渡已取消。');
}

/** 冻结临时画布的计算样式，真实窗口缩放时不会触发其中媒体查询和容器单位的二次布局。 */
function snapshotSurface(surface: HTMLElement): SurfaceSnapshot {
  const bounds = surface.getBoundingClientRect();
  const readout = surface.querySelector<HTMLElement>('.flip-clock,.clock');
  const rect = readout?.getBoundingClientRect() ?? bounds;
  const canvas = surface.cloneNode(true) as HTMLElement;
  const originals = [surface, ...surface.querySelectorAll<Element>('*')];
  const copies = [canvas, ...canvas.querySelectorAll<Element>('*')];
  const scroll: SurfaceSnapshot['scroll'] = [];
  for (let i = 0; i < originals.length; i++) {
    const copy = copies[i] as HTMLElement | SVGElement;
    const computed = getComputedStyle(originals[i]);
    for (const name of computed) copy.style.setProperty(name, computed.getPropertyValue(name));
    copy.style.setProperty('transition', 'none');
    copy.style.setProperty('animation', 'none');
    copy.removeAttribute('id');
    copy.removeAttribute('autofocus');
    if (originals[i].scrollTop || originals[i].scrollLeft) scroll.push({ element: copy, x: originals[i].scrollLeft, y: originals[i].scrollTop });
  }
  Object.assign(canvas.style, { position: 'absolute', inset: 'auto', left: '0', top: '0', width: `${bounds.width}px`, height: `${bounds.height}px`, margin: '0', opacity: '1', visibility: 'visible', transform: 'none', transformOrigin: '0 0', pointerEvents: 'none' });
  canvas.removeAttribute('hidden');
  canvas.inert = true;
  canvas.setAttribute('aria-hidden', 'true');
  return { canvas, scroll, clock: { x: rect.left - bounds.left, y: rect.top - bounds.top, width: Math.max(1, rect.width), height: Math.max(1, rect.height) } };
}

/** 副本接入布局后恢复滚动位置，窗口收拢首帧仍保持用户正在看的任务和记录。 */
function appendSnapshot(layer: HTMLElement, snapshot: SurfaceSnapshot): void {
  layer.append(snapshot.canvas);
  for (const item of snapshot.scroll) { item.element.scrollLeft = item.x; item.element.scrollTop = item.y; }
}

/** 临时固定画布遮住准备中的真实布局；完成或失败后立即释放，不增加 WebView。 */
export function createMorphCover(surface: HTMLElement) {
  const from = snapshotSurface(surface);
  const layer = document.createElement('div');
  layer.dataset.windowMorph = '';
  layer.setAttribute('aria-hidden', 'true');
  Object.assign(layer.style, { position: 'fixed', inset: '0', overflow: 'hidden', zIndex: '2147483646', background: getComputedStyle(document.documentElement).getPropertyValue('--page').trim() || getComputedStyle(surface).backgroundColor, pointerEvents: 'auto' });
  document.body.append(layer);
  appendSnapshot(layer, from);
  let to: SurfaceSnapshot | null = null;
  return {
    /** 目标在固定虚拟视口完成测量后复制，先保留透明，避免闪出终态。 */
    target(element: HTMLElement): void { to?.canvas.remove(); to = snapshotSurface(element); to.canvas.style.opacity = '0'; appendSnapshot(layer, to); },
    /** 数字的屏幕矩形只插值一次，两种表现形式在同一位置完成交接。 */
    paint(plan: MotionPlan, progress: number, actual: MotionRect): void {
      if (!to) return;
      const scale = plan.scaleFactor;
      const first = { x: plan.from.x + from.clock.x * scale, y: plan.from.y + from.clock.y * scale, width: from.clock.width * scale, height: from.clock.height * scale };
      const last = { x: plan.to.x + to.clock.x * scale, y: plan.to.y + to.clock.y * scale, width: to.clock.width * scale, height: to.clock.height * scale };
      const clock = interpolateRect(first, last, progress);
      from.canvas.style.transform = clockTransform(from.clock, clock, actual, scale);
      to.canvas.style.transform = clockTransform(to.clock, clock, actual, scale);
      from.canvas.style.opacity = `${1 - Math.max(0, Math.min(1, (progress - .28) / .48))}`;
      to.canvas.style.opacity = `${Math.max(0, Math.min(1, (progress - .28) / .48))}`;
    },
    /** 清除临时副本和交互遮罩，真实组件继续使用原来的业务状态。 */
    dispose(): void { layer.remove(); to = null; },
  };
}

/** 目标测量时固定虚拟视口，隐藏准备过程而不暂停其中的组件挂载。 */
export function virtualViewport(element: HTMLElement, width: number, height: number): () => void {
  const original = element.style.cssText;
  Object.assign(element.style, { position: 'fixed', left: '-100000px', top: '0', width: `${width}px`, height: `${height}px`, opacity: '0', pointerEvents: 'none' });
  element.dataset.motionMeasure = '';
  element.style.setProperty('--window-surface-height', `${height}px`);
  element.style.setProperty('--main-surface-height', `${height}px`);
  return () => { element.style.cssText = original; delete element.dataset.motionMeasure; };
}
