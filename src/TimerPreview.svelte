<!-- Intent: keep the current task in view; Hierarchy: widget time and pause; Palette/Depth/Surfaces inherit shared paper system; Typography: Bahnschrift numerals; Spacing: 4px base and 24px preview surround. -->
<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import TimerWidget from './components/TimerWidget.svelte';
  import { preview, previewElapsed, preferences, businessPending } from './lib/preview-store';
  import { businessError } from './lib/native-business';
  import { taskElapsedSeconds } from './lib/preview-display';
  import { isDesktop, openMainWindow, setNativePinned, setNativeWidgetLayout, startNativeWidgetResize } from './lib/native';
  import { createAnimatedWidgetLayout } from './lib/widget-motion';
  import type { WidgetLayout } from './lib/widget-motion';
  import { setWebviewFloor, setWidgetWindowSize, widgetClientSize, widgetWindowSize } from './lib/widget-window';
  import { animateWindowSurface, cancelWindowSurfaceMotion, reducedSurfaceMotion } from './lib/surface-motion';
  import type { WidgetEdge, WidgetSize } from './lib/widget-layout';

  let { layoutEnabled = true }: { layoutEnabled?: boolean } = $props();

  const task = $derived($preview.tasks.find((item) => item.id === ($preview.activeTaskId ?? $preview.selectedTaskId)) ?? $preview.tasks[0] ?? null);
  const elapsedSeconds = $derived(task ? taskElapsedSeconds(task, $preview, $previewElapsed) : 0);
  let windowError = $state('');
  let stage = $state<HTMLElement>();
  let localPending = $state(false);
  const pending = $derived(localPending || $businessPending);
  const native = isDesktop();
  /** 边缘拉伸期间解除了 WebView 下限，视口就是窗口，卡片铺满视口而不使用记录的可见尺寸。 */
  let floorReleased = false;
  /** 卡片先取前后两种尺寸的较大者，窗口边界落地后再收到目标：卡片始终不小于窗口，伸缩途中不露底色。 */
  async function applyWidgetLayout(layout: WidgetLayout): Promise<void> {
    const before = widgetWindowSize();
    const after = widgetClientSize(layout);
    if (native && !floorReleased) setWidgetWindowSize({ width: Math.max(before.width, after.width), height: Math.max(before.height, after.height) });
    await setNativeWidgetLayout(layout);
    if (native && !floorReleased) setWidgetWindowSize(after);
  }
  const layoutQueue = createAnimatedWidgetLayout(applyWidgetLayout, {
    size: widgetWindowSize,
    reduced: reducedSurfaceMotion,
    now: () => performance.now(),
    frame: (callback) => requestAnimationFrame(callback),
    cancel: (id) => cancelAnimationFrame(id),
  });
  $effect(() => { if (!layoutEnabled) layoutQueue.stop(); });
  onDestroy(() => { layoutQueue.dispose(); cancelWindowSurfaceMotion(stage); });
  onMount(() => {
    if (!native && new URLSearchParams(window.location.search).get('from') === 'main') void animateWindowSurface(stage, 'timer', 'enter');
  });
  // 先落地展开尺寸，再启动原生边缘拉伸，防止两种尺寸请求相互覆盖。
  async function resize(edge: WidgetEdge): Promise<void> {
    await layoutQueue.flush();
    await startNativeWidgetResize(edge);
  }
  // 展开尺寸作为 WebView 下限；边缘拉伸期间解除，让视口与窗口一致以便记录新尺寸。
  function updateFloor(size: WidgetSize | null): void {
    if (!native || !layoutEnabled) return;
    const wasReleased = floorReleased;
    floorReleased = size === null;
    // 拉伸期间卡片铺满视口、跟随系统缩放；恢复下限前先记下可见尺寸（此时视口仍等于窗口），下限生效后卡片仍贴住窗口。
    setWidgetWindowSize(size ? wasReleased ? { width: window.innerWidth, height: window.innerHeight } : widgetWindowSize() : null);
    void setWebviewFloor(size).catch(showWindowError);
  }
  // 窗口操作失败保留可访问提示，悬停操作仍可恢复主界面。
  function showWindowError(error: unknown): void { windowError = businessError(error, '窗口调整未成功，请重试。'); }
  // 更新置顶偏好，保存失败时恢复窗口原有状态。
  async function updatePin() {
    if (pending) return;
    localPending = true;
    const previous = $preferences.pinned;
    try {
      const next = !previous;
      await setNativePinned(next);
      try { await preview.setPreferences({ pinned: next }); }
      catch (error) { await setNativePinned(previous); throw error; }
      windowError = '';
    } catch (error) { windowError = businessError(error, '置顶设置未成功，请重试。'); }
    finally { localPending = false; }
  }
  // 开始暂停沿用唯一业务状态，避免窗口自身维护另一个计时器。
  async function toggle() {
    if (pending) return;
    localPending = true;
    try { await preview.toggle(task?.id); windowError = ''; }
    catch (error) { windowError = businessError(error); }
    finally { localPending = false; }
  }
  // 还原主窗口及之前保存的页面会话。
  async function openMain() {
    try { await openMainWindow(); windowError = ''; }
    catch { windowError = '主窗口暂时无法打开'; }
  }
</script>

<svelte:head><title>时迹 · 悬浮计时窗</title></svelte:head>
<main bind:this={stage} class="widget-stage" data-window-surface="timer" data-tauri-drag-region><TimerWidget {task} {elapsedSeconds} {pending} {native} {layoutEnabled} error={windowError} isRunning={$preview.isRunning} pinned={$preferences.pinned} ontoggle={toggle} onpin={updatePin} onopen={openMain} onlayout={(layout) => layoutQueue.request(layout)} onfloor={updateFloor} onresize={resize} onerror={showWindowError} /></main>

<style>
  .widget-stage { position: relative; height: var(--window-surface-height, 100dvh); min-height: 0; display: grid; place-items: center; padding: 0; background: var(--paper); overflow: hidden; }
</style>
