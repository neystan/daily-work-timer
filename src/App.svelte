<!-- 保留主界面与草稿，单窗口切换小窗；外观只更新共享变量，不重建业务组件。 -->
<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte';
  import { isTauri } from '@tauri-apps/api/core';
  import TimerPreview from './TimerPreview.svelte';
  import { preferences, businessStatus, retryBusiness } from './lib/preview-store';
  import { setNativePinned, subscribeNativeWindowMode, presentNativeMode } from './lib/native';
  import type { NativeWindowMode } from './lib/native';
  import { captureFocus, restoreFocus } from './lib/main-view-session';
  import { isResourceProbe } from './lib/resource-probe';
  import { initializeAppearance } from './lib/appearance';
  import { animateWindowSurface, cancelWindowSurfaceMotion, presentWindowSurface } from './lib/surface-motion';
  import { registerModeMorph, createMorphCover, driveNativeMotion, virtualViewport, scheduleWindowMotion, waitForSurfaceLayout } from './lib/surface-morph';
  import { beginNativeMotion, stepNativeMotion, finishNativeMotion } from './lib/native';
  import { setWebviewFloor, setWidgetWindowSize, webviewFloorHeight } from './lib/widget-window';

  const stopAppearance = initializeAppearance();
  onDestroy(stopAppearance);
  const desktopViewport = isTauri();

  const initialMode: NativeWindowMode = isResourceProbe(window.__DAILY_TIMER_RESOURCE_PROBE__, isTauri())
    && window.__DAILY_TIMER_MINIMAL_PROBE__ === true ? 'timer' : 'main';
  let windowMode = $state<NativeWindowMode>(initialMode);
  let MainView = $state<typeof import('./MainView.svelte').default>();
  let mainSurface: HTMLDivElement;
  let timerSurface = $state<HTMLDivElement>();
  let preparingMode = $state<NativeWindowMode | null>(null);
  let morphing = $state(false);
  let error = $state('');
  let loaded = $state(false);
  const nativePin = { applied: undefined as boolean | undefined };
  $effect(() => {
    if ($businessStatus.status !== 'ready') return;
    loaded = true;
    // Only mirror the loaded preference to the native shell; never write defaults to storage.
    const pinned = $preferences.pinned;
    if (nativePin.applied === pinned) return;
    nativePin.applied = pinned;
    void setNativePinned(pinned).catch(() => {
      if (nativePin.applied === pinned) nativePin.applied = undefined;
      error = '置顶偏好暂未同步，请在设置中重试。';
    });
  });

  onMount(() => {
    // 桌面根视口始终裁切溢出，避免原生客户区和WebView尺寸先后更新时短暂露出滚动条。
    if (desktopViewport) document.documentElement.classList.add('desktop-surface');
    let active = true;
    let revision = 0;
    let latestNativeRevision = -1;
    let cancelReady: (() => void) | undefined;
    let returnFocus: ReturnType<typeof captureFocus> = null;
    const suspendedDialogs = new Set<HTMLDialogElement>();
    const pendingCloseEvents = new WeakMap<HTMLDialogElement, number>();
    function suspendDialogs() {
      for (const dialog of mainSurface.querySelectorAll<HTMLDialogElement>('dialog[open]')) {
        suspendedDialogs.add(dialog);
        pendingCloseEvents.set(dialog, (pendingCloseEvents.get(dialog) ?? 0) + 1);
        dialog.close();
      }
    }
    function preserveDraft(event: Event) {
      if (!(event.target instanceof HTMLDialogElement)) return;
      const count = pendingCloseEvents.get(event.target) ?? 0;
      if (!count) return;
      pendingCloseEvents.set(event.target, count - 1);
      event.stopImmediatePropagation();
    }
    mainSurface.addEventListener('close', preserveDraft, true);
    const observer = new MutationObserver(() => {
      if (windowMode === 'timer') suspendDialogs();
    });
    observer.observe(mainSurface, { subtree: true, attributes: true, attributeFilter: ['open'] });
    // 业务首次加载或开发热更新时等待真实页面可挂载，不把加载占位当成目标就绪。
    function waitForData(): Promise<boolean> {
      if (loaded) return Promise.resolve(true);
      return new Promise((resolve) => {
        let stop = () => {};
        cancelReady = () => { stop(); resolve(false); };
        stop = businessStatus.subscribe((status) => {
          if (status.status === 'ready') {
            queueMicrotask(() => stop());
            resolve(true);
          }
        });
      });
    }
    const showMode = async (mode: NativeWindowMode, nativeRevision?: number) => {
      // 命令返回值与系统事件共用版本门槛，迟到响应不能绕过订阅器覆盖托盘恢复。
      if (nativeRevision !== undefined) {
        if (nativeRevision < latestNativeRevision) return;
        latestNativeRevision = nativeRevision;
      }
      cancelReady?.(); cancelReady = undefined;
      const currentRevision = ++revision;
      const changingMode = mode !== windowMode;
      if (changingMode || nativeRevision !== undefined) cancelWindowSurfaceMotion(windowMode === 'main' ? mainSurface : document.querySelector<HTMLElement>('[data-window-surface="timer"]'));
      if (mode === 'timer' && windowMode === 'main') {
        returnFocus = captureFocus(mainSurface);
        suspendDialogs();
      }
      windowMode = mode;
      document.documentElement.classList.toggle('timer-surface', mode === 'timer');
      // 回到主界面后窗口已大于小窗展开尺寸，解除 WebView 下限不会改变画面。
      if (mode === 'main') { setWidgetWindowSize(null); void setWebviewFloor(null).catch(() => {}); }
      if (mode === 'timer') {
        // Keep an already mounted page: repeated reconstruction increased measured memory.
        if (!await waitForData() || !active || revision !== currentRevision) return;
        await tick();
        if (active && revision === currentRevision && (changingMode || nativeRevision !== undefined)) {
          if (morphing) { if (nativeRevision !== undefined) await presentNativeMode(mode, nativeRevision); }
          else await presentWindowSurface(document.querySelector<HTMLElement>('[data-window-surface="timer"]'), 'timer', () => nativeRevision === undefined ? Promise.resolve(true) : presentNativeMode(mode, nativeRevision), () => active && revision === currentRevision);
        }
        return;
      }
      try {
        if (!MainView) {
          const module = await import('./MainView.svelte');
          if (!active || revision !== currentRevision || windowMode !== 'main') return;
          MainView = module.default;
        }
        if (!await waitForData() || !active || revision !== currentRevision) return;
        await tick();
        if (!active || revision !== currentRevision || windowMode !== 'main') return;
        if (morphing) { if (nativeRevision !== undefined) await presentNativeMode(mode, nativeRevision); }
        else if (changingMode || nativeRevision !== undefined) await presentWindowSurface(mainSurface, 'main', () => nativeRevision === undefined ? Promise.resolve(true) : presentNativeMode(mode, nativeRevision), () => active && revision === currentRevision);
        else if (new URLSearchParams(window.location.search).get('from') === 'timer') await animateWindowSurface(mainSurface, 'main', 'enter');
        if (!active || revision !== currentRevision || windowMode !== 'main') return;
        for (const dialog of suspendedDialogs) {
          // An awaited save may have closed the editor while its surface was hidden.
          if (dialog.isConnected && !dialog.open && dialog.dataset.requestedOpen !== 'false') dialog.showModal();
        }
        suspendedDialogs.clear();
        restoreFocus(mainSurface, returnFocus);
        returnFocus = null;
      } catch {
        if (active && revision === currentRevision) error = '主界面暂时无法加载，请重新打开应用。';
      }
    };

    /** 先准备两种固定布局，再沿同一屏幕路径收拢或展开，真实业务组件始终保留。 */
    async function morphMode(target: NativeWindowMode): Promise<void> {
      if (target === windowMode || !await waitForData() || !active) return;
      const previous = windowMode;
      const source = previous === 'main' ? mainSurface : timerSurface;
      if (!source) throw new Error('当前计时窗口暂时无法准备。');
      const cover = createMorphCover(source);
      let restoreViewport: (() => void) | undefined;
      let token: number | undefined;
      morphing = true;
      preparingMode = target;
      try {
        if (target === 'main' && !MainView) MainView = (await import('./MainView.svelte')).default;
        await tick();
        const destination = target === 'main' ? mainSurface : timerSurface;
        if (!destination || !active) throw new Error('目标窗口暂时无法准备。');
        let widget: { width: number; height: number } | undefined;
        if (target === 'timer') {
          restoreViewport = virtualViewport(destination, 160, 52);
          await tick();
          // 组件的内在文字测量在挂载后的微任务完成，原生窗口尚未开始改变。
          await waitForSurfaceLayout();
          const face = destination.querySelector<HTMLElement>('.timer-widget');
          widget = { width: parseFloat(face?.style.width ?? '') || 160, height: parseFloat(face?.style.height ?? '') || 52 };
          const expanded = { width: parseFloat(face?.style.getPropertyValue('--widget-expanded-width') ?? '') || 232, height: parseFloat(face?.style.getPropertyValue('--widget-expanded-height') ?? '') || 82 };
          restoreViewport(); restoreViewport = undefined;
          // 收拢前给 WebView 设展开尺寸下限：窗口缩到小于展开态后网页贴住左下角，之后悬停只移动窗口边界。
          await setWebviewFloor(expanded);
        }
        if (!active) throw new Error('窗口页面已重新加载。');
        const plan = await beginNativeMotion(target, widget);
        token = plan.token;
        if (target === 'timer') setWidgetWindowSize({ width: plan.to.width / plan.scaleFactor, height: plan.to.height / plan.scaleFactor });
        const floorHeight = webviewFloorHeight(plan.scaleFactor);
        restoreViewport = virtualViewport(destination, plan.to.width / plan.scaleFactor, plan.to.height / plan.scaleFactor);
        await tick();
        await waitForSurfaceLayout();
        cover.target(destination);
        await driveNativeMotion((progress) => stepNativeMotion(plan.token, progress), (progress, actual) => cover.paint(plan, progress, actual, floorHeight), undefined, undefined, () => active);
        cover.thaw();
        const committed = await finishNativeMotion(plan.token);
        if (!committed) throw new Error('窗口切换已由其他操作接管。');
        token = undefined;
        await showMode(committed.mode, committed.revision);
      } catch (error) {
        if (token !== undefined) await finishNativeMotion(token, true).catch(() => null);
        if (target === 'timer') { setWidgetWindowSize(null); await setWebviewFloor(null).catch(() => {}); }
        throw error;
      } finally {
        restoreViewport?.();
        preparingMode = null;
        await tick();
        cover.dispose();
        morphing = false;
      }
    }
    const stopMorph = registerModeMorph((target) => scheduleWindowMotion(() => morphMode(target)));

    void showMode(initialMode);
    const stop = subscribeNativeWindowMode(({ mode, revision: nativeRevision }) => {
      void showMode(mode, nativeRevision).catch(() => { if (active) error = '窗口暂时无法显示，请重新打开主窗口。'; });
    }, () => { if (active) error = '窗口显示暂未同步，请稍后重试。'; });
    return () => {
      active = false;
      revision++;
      cancelReady?.();
      stop();
      stopMorph();
      observer.disconnect();
      mainSurface.removeEventListener('close', preserveDraft, true);
      suspendedDialogs.clear();
      cancelWindowSurfaceMotion(mainSurface);
      document.documentElement.classList.remove('timer-surface');
      if (desktopViewport) document.documentElement.classList.remove('desktop-surface');
    };
  });
</script>

<svelte:head><title>时迹</title></svelte:head>

<div bind:this={mainSurface} data-window-surface="main" hidden={windowMode === 'timer' && preparingMode !== 'main'} inert={windowMode === 'timer' || morphing}>
  {#if MainView && loaded}
    <MainView visible={windowMode === 'main'} preparing={preparingMode === 'main'} />
  {:else}
    <main class="empty-state" aria-busy={$businessStatus.status === 'loading'}><p>{$businessStatus.status === 'error' ? '时间账页暂时无法打开' : '正在打开时间账页…'}</p></main>
  {/if}
</div>
{#if (windowMode === 'timer' || preparingMode === 'timer') && loaded}<div bind:this={timerSurface} style="height:100dvh" inert={morphing}><TimerPreview layoutEnabled={!morphing} /></div>{/if}
{#if $businessStatus.status === 'error'}
  <div class="toast business-error" role="alert"><span>{$businessStatus.error || '保存暂时失败，请重试。'}</span><button class="text-button" onclick={() => { void retryBusiness().catch(() => {}); }}>重试</button></div>
{/if}
{#if error}<div class="toast" role="status">{error}</div>{/if}
