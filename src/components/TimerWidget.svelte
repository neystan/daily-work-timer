<!-- 时间优先；悬停或键盘进入才展开操作，收起态仅保留紧贴数字的细边框。 -->
<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { ArrowUpRight, Pause, Pin, Play } from '@lucide/svelte';
  import type { Task } from '../lib/types';
  import { formatClock } from '../lib/preview-model';
  import { resizeWidget, widgetFontSize, widgetIdleSize, widgetMinimumHeight } from '../lib/widget-layout';
  import type { WidgetEdge, WidgetSize } from '../lib/widget-layout';
  import { nativeCursorInside, onNativeWidgetResizeEnd } from '../lib/native';
  import type { NativeResizeEnd } from '../lib/native';

  interface Props {
    task: Task | null;
    elapsedSeconds?: number;
    isRunning: boolean;
    pinned: boolean;
    pending?: boolean;
    native?: boolean;
    layoutEnabled?: boolean;
    error?: string;
    ontoggle: () => void;
    onpin: () => void;
    onopen: () => void;
    onlayout?: (size: WidgetSize & { expanded: boolean; immediate?: boolean }) => Promise<void>;
    onresize?: (edge: WidgetEdge) => Promise<void>;
    onfloor?: (size: WidgetSize | null) => void;
    onerror?: (error: unknown) => void;
  }
  let { task, elapsedSeconds: elapsedOverride, isRunning, pinned, pending = false, native = false, layoutEnabled = true, error = '', ontoggle, onpin, onopen, onlayout, onresize, onfloor, onerror }: Props = $props();
  let widget: HTMLElement;
  let readout: HTMLSpanElement;
  let hovered = $state(false);
  let keyboardFocus = $state(false);
  let touched = $state(false);
  let closed = $state(false);
  let resizing = $state(false);
  let size = $state<WidgetSize>({ width: 232, height: 82 });
  let measuredWidth = $state(124);
  let measured = $state(false);
  let keyboardInput = false;
  let leaveTimer: ReturnType<typeof setTimeout> | undefined;
  let leaveCheck = 0;
  let alive = true;
  let lastLayout = '';
  let measurementRevision = 0;
  let drag: { edge: WidgetEdge; x: number; y: number; size: WidgetSize; pointer: number } | null = null;
  const edges: WidgetEdge[] = ['North', 'East', 'South', 'West', 'NorthEast', 'NorthWest', 'SouthEast', 'SouthWest'];
  const elapsed = $derived(Math.max(0, elapsedOverride ?? task?.elapsedSeconds ?? 0));
  const target = $derived(Math.max(1, (task?.targetMinutes ?? 0) * 60));
  const overtime = $derived(task !== null && elapsed > target);
  const clock = $derived(task ? formatClock(Math.abs(target - elapsed)) : '00:00');
  const expanded = $derived(resizing || !closed && (hovered || keyboardFocus || touched || !!error));
  // 位数变化只改变边框宽度，字号只跟随用户主动调整的展开宽度。
  const fontSize = $derived(widgetFontSize(size.width));
  const idleSize = $derived(widgetIdleSize(measuredWidth, fontSize));
  const expandedSize = $derived({ width: Math.max(size.width, measuredWidth + 62), height: Math.max(size.height, widgetMinimumHeight(size.width)) });
  const displayedSize = $derived(expanded ? expandedSize : idleSize);
  const status = $derived(isRunning && task ? overtime ? '正在超时计时' : '正在计时' : '已暂停');

  $effect(() => {
    clock; fontSize;
    const revision = ++measurementRevision;
    measured = false;
    void tick().then(() => {
      if (alive && revision === measurementRevision) { measureClock(); measured = true; }
    });
  });
  // 展开尺寸是原生 WebView 的下限：收起与悬停伸缩只裁切窗口，数字不随窗口顶边移动。
  $effect(() => {
    if (native && layoutEnabled && measured) onfloor?.(resizing ? null : expandedSize);
  });
  $effect(() => {
    if (!layoutEnabled) { lastLayout = ''; return; }
    const next = { ...displayedSize, expanded, immediate: lastLayout === '' };
    const key = `${next.width}/${next.height}/${next.expanded}`;
    if (!native || !onlayout || !measured || resizing || key === lastLayout) return;
    lastLayout = key;
    void onlayout(next).catch((failure) => { if (alive) onerror?.(failure); });
  });

  /** 数字使用内在宽度测量，窗口动画和格式位数变化不反向限制文字宽度。 */
  function measureClock(): void { if (readout) measuredWidth = Math.ceil(readout.scrollWidth); }
  /** 指针进入展开；子按钮之间移动不会使操作区闪退。进入也作废尚未完成的离开确认。 */
  function enter() { clearTimeout(leaveTimer); leaveCheck++; hovered = true; closed = false; }
  /** 收起悬停展开；键盘焦点与错误提示仍可各自保持展开。 */
  function collapseHover() { hovered = false; touched = false; }
  /**
   * 离开坐标在卡片外时短暂延迟后收起。坐标仍在卡片内时（窗口伸缩引起的边界事件，或光标从边缘
   * 移到别的子窗口上），按真实光标位置确认：已离开窗口就收起，仍在窗口内就继续确认，直到光标回到卡片或离开。
   */
  function leave(event: PointerEvent) {
    if (native && resizing) return;
    clearTimeout(leaveTimer);
    const check = ++leaveCheck;
    const bounds = widget.getBoundingClientRect();
    const inside = event.clientX > bounds.left && event.clientX < bounds.right && event.clientY > bounds.top && event.clientY < bounds.bottom;
    leaveTimer = setTimeout(() => { if (native && inside) void confirmLeave(check); else collapseHover(); }, 90);
  }
  /** 由原生光标位置确认离开；期间重新进入或开始拉伸都会作废这次确认。 */
  async function confirmLeave(check: number): Promise<void> {
    const stillInside = await nativeCursorInside().catch(() => false);
    if (!alive || check !== leaveCheck || resizing) return;
    if (stillInside) leaveTimer = setTimeout(() => void confirmLeave(check), 150);
    else collapseHover();
  }
  /** 只有键盘引起的焦点才常驻展开。 */
  function focusIn() { if (keyboardInput) { keyboardFocus = true; closed = false; } }
  /** 焦点离开整个小窗时释放键盘展开。 */
  function focusOut(event: FocusEvent) { if (!widget.contains(event.relatedTarget as Node | null)) keyboardFocus = false; }
  /** 触屏点击时间展开控件，不干扰按钮自己的点击事件。 */
  function touchExpand(event: PointerEvent) { if (event.pointerType === 'touch' && !(event.target as HTMLElement).closest('button,.resize-handle')) { touched = true; closed = false; } }
  /** 记录输入方式，普通鼠标点击不产生持续的焦点展开状态。 */
  function pointerInput() { keyboardInput = false; keyboardFocus = false; }
  /** 收起时 Tab 直接展开并进入按钮，避免 inert 后的旧焦点跳到窗口外。 */
  function keydown(event: KeyboardEvent) {
    if (event.key === 'Tab') {
      keyboardInput = true;
      if (!expanded) {
        event.preventDefault(); closed = false; keyboardFocus = true;
        void tick().then(() => {
          if (!alive) return;
          const buttons = widget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
          (event.shiftKey ? buttons[buttons.length - 1] : buttons[0])?.focus();
        });
      }
    }
    if (event.key === 'Escape' && (expanded || widget.contains(document.activeElement))) {
      event.preventDefault(); finishResize(); closed = true; keyboardFocus = false; touched = false;
      if (widget.contains(document.activeElement)) (document.activeElement as HTMLElement)?.blur();
    }
  }
  /** 先展开再交给系统启动八方向缩放；浏览器预览使用同一最小尺寸。 */
  async function beginResize(event: PointerEvent, edge: WidgetEdge) {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault(); event.stopPropagation();
    clearTimeout(leaveTimer); leaveCheck++;
    closed = false; resizing = true;
    drag = { edge, x: event.clientX, y: event.clientY, size: { ...size }, pointer: event.pointerId };
    if (native && onresize) {
      // 先把窗口定在当前展开尺寸（悬停动画可能还没走完），再交给系统拖动。
      try { await tick(); await onlayout?.({ ...expandedSize, expanded: true, immediate: true }); await onresize(edge); }
      catch (failure) { finishResize(); onerror?.(failure); }
    } else (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }
  /** 预览拖动按指针增量缩放；原生缩放由 Windows 维护窗口对边。 */
  function move(event: PointerEvent) {
    if (drag && !native && event.pointerId === drag.pointer) size = resizeWidget(drag.size, drag.edge, event.clientX - drag.x, event.clientY - drag.y);
    if (drag && native && event.buttons === 0) finishResize();
  }
  /** 结束或取消缩放，之后仍按鼠标是否停留决定展开。 */
  function finishResize() {
    if (native && resizing) saveNativeResize();
    drag = null; resizing = false;
  }
  /** 只有明确的边缘拉伸才更新用户尺寸，主动悬停动画的迟到resize回执一律忽略。 */
  function saveNativeResize(): void {
    size = { width: Math.max(180, window.innerWidth), height: Math.max(widgetMinimumHeight(window.innerWidth), window.innerHeight) };
  }
  /** 原生窗口被用户拉伸时保存展开尺寸，主动收起的 resize 不反向覆盖。 */
  function viewportResize() {
    if (native && resizing) saveNativeResize();
  }
  /**
   * 系统拖动循环结束：网页在循环里收不到松开事件，由原生层立即通知并给出最终客户区；
   * 松开时光标已在窗口外（例如缩到最小尺寸后继续拖）就直接收起。
   */
  function nativeResizeEnd(end: NativeResizeEnd) {
    if (!native || !resizing) return;
    if (end.sized) size = { width: Math.max(180, end.width), height: Math.max(widgetMinimumHeight(end.width), end.height) };
    drag = null; resizing = false;
    if (!end.inside) { clearTimeout(leaveTimer); leaveCheck++; collapseHover(); }
  }
  onMount(() => {
    const observer = new ResizeObserver(measureClock);
    observer.observe(readout);
    measureClock();
    window.addEventListener('pointerdown', pointerInput, true);
    window.addEventListener('keydown', keydown);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finishResize);
    window.addEventListener('pointercancel', finishResize);
    window.addEventListener('blur', finishResize);
    window.addEventListener('resize', viewportResize);
    const stopResizeEnd = onNativeWidgetResizeEnd(nativeResizeEnd);
    return () => {
      alive = false;
      clearTimeout(leaveTimer);
      stopResizeEnd();
      observer.disconnect();
      window.removeEventListener('pointerdown', pointerInput, true);
      window.removeEventListener('keydown', keydown);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finishResize);
      window.removeEventListener('pointercancel', finishResize);
      window.removeEventListener('blur', finishResize);
      window.removeEventListener('resize', viewportResize);
    };
  });
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex (收起态以整个小窗作为键盘入口，聚焦后展开组内按钮。) -->
<section bind:this={widget} class="timer-widget" class:expanded class:overtime class:running={isRunning && task !== null} class:resizing class:native
  style:width={`${displayedSize.width}px`} style:height={`${displayedSize.height}px`} style:--widget-font-size={`${fontSize}px`}
  style:--widget-idle-half-width={`${idleSize.width / 2}px`} style:--widget-idle-half-height={`${idleSize.height / 2}px`}
  style:--widget-expanded-width={`${expandedSize.width}px`} style:--widget-expanded-height={`${expandedSize.height}px`}
  role="group" aria-label={`悬浮计时器，${status}，聚焦可展开操作`} tabindex="0" data-tauri-drag-region
  onpointerenter={enter} onpointerleave={leave} onpointerup={touchExpand} onfocusin={focusIn} onfocusout={focusOut}>
  <header class="widget-header" inert={!expanded} data-tauri-drag-region>
    <span class="state-dot" role="img" aria-label={status} data-tauri-drag-region="deep"></span>
    <span class="task-title" title={task?.title ?? ''} data-tauri-drag-region="deep">{task?.title ?? '选择任务'}</span>
    <div class="quiet-controls">
      <button type="button" class="pin-control" aria-label={pinned ? '取消置顶' : '置顶计时器'} title={pinned ? '取消置顶' : '置顶计时器'} aria-pressed={pinned} onclick={onpin} disabled={pending} data-tauri-drag-region="false"><Pin size={15} strokeWidth={1.6} /></button>
      <button type="button" class="open-control" aria-label="打开主窗口" title="打开主窗口" onclick={onopen} data-tauri-drag-region="false"><ArrowUpRight size={16} strokeWidth={1.6} /></button>
    </div>
  </header>
  <div class="timer-row" data-tauri-drag-region>
    <span bind:this={readout} class="clock" role="timer" aria-live="off" aria-label={`${overtime ? '超时' : '剩余'} ${clock}`} data-tauri-drag-region="deep">{clock}</span>
    <button type="button" class="timer-action" aria-label={isRunning ? '暂停计时' : '开始计时'} title={isRunning ? '暂停计时' : '开始计时'} onclick={ontoggle} disabled={pending || !task || task.availability !== 'active' && !isRunning} inert={!expanded} data-tauri-drag-region="false">
      {#if isRunning}<Pause size={18} strokeWidth={1.8} />{:else}<Play size={18} strokeWidth={1.8} />{/if}
    </button>
  </div>
  {#if error}<span class="window-error" role="status">{error}</span>{/if}
  {#each edges as edge}<span class="resize-handle" data-edge={edge} aria-hidden="true" data-tauri-drag-region="false" onpointerdown={(event) => beginResize(event, edge)}></span>{/each}
</section>

<style>
  .timer-widget { position: relative; flex: 0 0 auto; box-sizing: border-box; padding: 8px 12px; color: var(--ink); background: var(--paper); border: 1px solid color-mix(in srgb, var(--ink) 22%, transparent); border-radius: 9px; user-select: none; isolation: isolate; overflow: hidden; transition: width 180ms cubic-bezier(.16,1,.3,1), height 180ms cubic-bezier(.16,1,.3,1); }
  /* 预览抵消父网格的居中位移；原生窗口由同一个左下角锚点向上、右展开。 */
  .timer-widget:not(.native) { transform: translate(calc(50% - var(--widget-idle-half-width)), calc(var(--widget-idle-half-height) - 50%)); }
  /* 原生小窗的 WebView 可大于窗口并贴住左下角；卡片按可见客户区尺寸贴住同一角。 */
  .timer-widget.native { position: absolute; left: 0; bottom: 0; width: var(--widget-window-width, 100%) !important; height: var(--widget-window-height, 100%) !important; transition: none; }
  /* 系统拉伸期间 WebView 与窗口同大，卡片直接铺满视口，跟随每一步缩放。 */
  .timer-widget.native.resizing { width: 100% !important; height: 100% !important; }
  .widget-header { display: flex; align-items: center; gap: 7px; width: calc(var(--widget-expanded-width) - 26px); min-width: 0; height: 22px; opacity: 0; visibility: hidden; transform: translateY(-16px); transition: opacity 80ms ease-out, transform 80ms ease-out, visibility 0s linear 80ms; }
  .expanded .widget-header { opacity: 1; visibility: visible; transform: translateY(0); transition: opacity 120ms ease-out, transform 120ms ease-out, visibility 0s; }
  .task-title { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; line-height: 18px; font-weight: 500; }
  .state-dot { width: 6px; height: 6px; flex: 0 0 6px; border-radius: 50%; background: var(--paused-indicator); opacity: .65; }
  .running .state-dot { opacity: 1; background: var(--indicator-running); box-shadow: 0 0 5px color-mix(in srgb, var(--indicator-running) 55%, transparent); }
  .running.overtime .state-dot { background: var(--indicator-overtime); box-shadow: 0 0 5px color-mix(in srgb, var(--indicator-overtime) 55%, transparent); }
  .quiet-controls { display: flex; gap: 2px; margin-right: -4px; flex: 0 0 auto; }
  button { display: inline-flex; align-items: center; justify-content: center; padding: 0; width: 24px; height: 24px; border: 0; border-radius: 4px; color: var(--ink-secondary); background: transparent; }
  button:hover { color: var(--ink); background: var(--hover); }
  button:disabled { opacity: .45; }
  .pin-control[aria-pressed='true'] { color: var(--accent); }
  .timer-row { position: absolute; inset: 0; min-width: 0; pointer-events: none; }
  .clock { position: absolute; display: block; width: max-content; left: 7px; bottom: 5px; min-width: 0; font-family: var(--digits); font-variant-numeric: tabular-nums; font-size: var(--widget-font-size); font-weight: 400; line-height: 1.15; letter-spacing: 0; white-space: nowrap; transform: translateY(.08em); pointer-events: auto; }
  .overtime .clock { color: var(--overtime); }
  /* 操作区保留最终横坐标，让收起的边框遮住它，避免按钮追着右边界扫过数字。 */
  .timer-action { position: absolute; left: calc(var(--widget-expanded-width) - 42px); bottom: 7px; width: 28px; height: 30px; color: var(--accent); opacity: 0; visibility: hidden; pointer-events: auto; transition: opacity 80ms ease-out, visibility 0s linear 80ms; }
  .expanded .timer-action { opacity: 1; visibility: visible; transition: opacity 120ms ease-out, visibility 0s; }
  .window-error { position: absolute; inset: auto 6px 0; z-index: 8; max-height: 32px; overflow: auto; color: var(--danger); background: var(--paper); font-size: 11px; }
  .resize-handle { position: absolute; z-index: 5; touch-action: none; }
  [data-edge='North'] { left: 8px; right: 8px; top: 0; height: 5px; cursor: n-resize; }
  [data-edge='South'] { left: 8px; right: 8px; bottom: 0; height: 5px; cursor: s-resize; }
  [data-edge='East'] { top: 8px; bottom: 8px; right: 0; width: 5px; cursor: e-resize; }
  [data-edge='West'] { top: 8px; bottom: 8px; left: 0; width: 5px; cursor: w-resize; }
  [data-edge='NorthEast'] { right: 0; top: 0; width: 9px; height: 9px; cursor: ne-resize; }
  [data-edge='NorthWest'] { left: 0; top: 0; width: 9px; height: 9px; cursor: nw-resize; }
  [data-edge='SouthEast'] { right: 0; bottom: 0; width: 9px; height: 9px; cursor: se-resize; }
  [data-edge='SouthWest'] { left: 0; bottom: 0; width: 9px; height: 9px; cursor: sw-resize; }
  .resizing { transition: none; }
  @media (prefers-reduced-motion: reduce) { .timer-widget, .widget-header, .clock, .timer-action { transition: none; } }
</style>
