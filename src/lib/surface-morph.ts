import { reducedSurfaceMotion } from './surface-motion.ts';

export interface MotionRect { x: number; y: number; width: number; height: number }
export interface MotionPlan { token: number; from: MotionRect; to: MotionRect; scaleFactor: number }
export type MotionTarget = 'main' | 'timer' | 'immersive' | 'windowed';
export interface MotionResult { mode: 'main' | 'timer'; revision: number; immersive: boolean }
interface SurfaceSnapshot { canvas: HTMLElement; clock: MotionRect; scroll: { element: Element; x: number; y: number }[] }
interface MotionClock { now: () => number }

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

/** 窗口过渡时长；原生窗口每秒只能落地有限次尺寸，时长与缓动共同决定每步位移。 */
const MOTION_DURATION = 260;

/** 正弦缓入缓出：峰值速度约为平均值的 1.6 倍，避免缓出曲线把最大位移集中在最慢的首段。 */
export function easeWindowMotion(progress: number): number {
  const p = Math.max(0, Math.min(1, progress));
  return p === 1 ? 1 : (1 - Math.cos(Math.PI * p)) / 2;
}

/** 与原生插值相同的取整（半数远离零），用于在窗口移动之前按目标位置绘制画布。 */
export function predictMotionRect(from: MotionRect, to: MotionRect, progress: number): MotionRect {
  const round = (value: number) => Math.sign(value) * Math.round(Math.abs(value));
  const rect = interpolateRect(from, to, progress);
  return { x: round(rect.x), y: round(rect.y), width: Math.max(1, round(rect.width)), height: Math.max(1, round(rect.height)) };
}

const sameRect = (a: MotionRect, b: MotionRect) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/**
 * 串行提交原生几何：收到回执即绘制并发出下一步，不再额外等待动画帧，也不堆积 IPC。
 * 提供 predict 时先按这一步的目标位置绘制再移动窗口，画面与窗口尽量在同一次合成中更新；回执不同才重绘。
 */
export async function driveNativeMotion(step: (progress: number) => Promise<MotionRect | null>, paint: (progress: number, actual: MotionRect) => void,
  reduced = reducedSurfaceMotion(), clock: MotionClock = { now: () => performance.now() },
  current: () => boolean = () => true, predict?: (progress: number) => MotionRect): Promise<void> {
  const start = clock.now();
  let progress = reduced ? 1 : 0;
  while (current()) {
    const eased = easeWindowMotion(progress);
    const ahead = predict?.(eased);
    if (ahead) paint(eased, ahead);
    const actual = await step(eased);
    if (!actual || !current()) throw new Error('窗口过渡已由新的窗口操作接管。');
    if (!ahead || !sameRect(ahead, actual)) paint(eased, actual);
    if (progress === 1) return;
    progress = Math.min(1, Math.max(progress, (clock.now() - start) / MOTION_DURATION));
  }
  throw new Error('窗口过渡已取消。');
}

/** 复制界面结构并固定画布尺寸；样式仍由原类名提供，视口相关高度改由变量固定，不逐项复制计算样式。 */
function snapshotSurface(surface: HTMLElement): SurfaceSnapshot {
  const bounds = surface.getBoundingClientRect();
  const readout = surface.querySelector<HTMLElement>('.flip-clock,.clock');
  const rect = readout?.getBoundingClientRect() ?? bounds;
  const canvas = surface.cloneNode(true) as HTMLElement;
  const originals = surface.querySelectorAll<Element>('*');
  const copies = canvas.querySelectorAll<Element>('*');
  const scroll: SurfaceSnapshot['scroll'] = [];
  if (surface.scrollTop || surface.scrollLeft) scroll.push({ element: canvas, x: surface.scrollLeft, y: surface.scrollTop });
  for (let i = 0; i < originals.length; i++) {
    if (originals[i].scrollTop || originals[i].scrollLeft) scroll.push({ element: copies[i], x: originals[i].scrollLeft, y: originals[i].scrollTop });
  }
  for (const node of [canvas, ...canvas.querySelectorAll('[id],[autofocus]')]) { node.removeAttribute('id'); node.removeAttribute('autofocus'); }
  canvas.removeAttribute('hidden');
  delete canvas.dataset.motionMeasure;
  Object.assign(canvas.style, { position: 'absolute', inset: 'auto', left: '0', top: '0', width: `${bounds.width}px`, height: `${bounds.height}px`, margin: '0', opacity: '1', visibility: 'visible', transform: 'none', transformOrigin: '0 0', pointerEvents: 'none', contain: 'strict', willChange: 'transform, opacity' });
  // 画布各自成为合成层：逐帧的位移、缩放和淡入只在合成器里完成，不再重新光栅化整页副本，画面不落后于窗口几十毫秒。
  canvas.style.setProperty('--main-surface-height', `${bounds.height}px`);
  canvas.style.setProperty('--window-surface-height', `${bounds.height}px`);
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
  const root = document.documentElement;
  // 根视口在过渡期间不出现滚动条：窗口缩到小窗尺寸时主界面仍按最小宽高排版，会溢出视口。
  root.dataset.windowMorphing = '';
  /** 画布已经接管画面，解除对真实界面的渲染冻结，让终态在遮罩下提前完成布局。 */
  function thaw(): void { delete root.dataset.windowMorphFrozen; }
  return {
    /** 目标在固定虚拟视口完成测量后复制，先保留透明；此后冻结遮罩下的真实界面，窗口缩放不再逐帧重排它们。 */
    target(element: HTMLElement): void { to?.canvas.remove(); to = snapshotSurface(element); to.canvas.style.opacity = '0'; appendSnapshot(layer, to); root.dataset.windowMorphFrozen = ''; },
    thaw,
    /** 数字的屏幕矩形只插值一次，两种表现形式在同一位置完成交接。 */
    paint(plan: MotionPlan, progress: number, actual: MotionRect, floorHeight = 0): void {
      if (!to) return;
      const scale = plan.scaleFactor;
      // 小窗下 WebView 可高于窗口并贴住左下角，画布按 WebView 在屏幕上的真实原点换算。
      const origin = (rect: MotionRect): MotionRect => ({ ...rect, y: rect.y + rect.height - Math.max(rect.height, floorHeight) });
      const source = origin(plan.from);
      actual = origin(actual);
      const first = { x: source.x + from.clock.x * scale, y: source.y + from.clock.y * scale, width: from.clock.width * scale, height: from.clock.height * scale };
      const last = { x: plan.to.x + to.clock.x * scale, y: plan.to.y + to.clock.y * scale, width: to.clock.width * scale, height: to.clock.height * scale };
      const clock = interpolateRect(first, last, progress);
      from.canvas.style.transform = clockTransform(from.clock, clock, actual, scale);
      to.canvas.style.transform = clockTransform(to.clock, clock, actual, scale);
      from.canvas.style.opacity = `${1 - Math.max(0, Math.min(1, (progress - .28) / .48))}`;
      to.canvas.style.opacity = `${Math.max(0, Math.min(1, (progress - .28) / .48))}`;
    },
    /** 清除临时副本和交互遮罩，真实组件继续使用原来的业务状态。 */
    dispose(): void { thaw(); layer.remove(); to = null; delete root.dataset.windowMorphing; },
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
