<!-- Intent: return to work without rebuilding the task page on every switch; Hierarchy: the established task clock; Palette/Depth/Surfaces/Typography/Spacing: inherit the confirmed paper, graphite and sage system without changing its layout. -->
<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { isTauri } from '@tauri-apps/api/core';
  import TimerPreview from './TimerPreview.svelte';
  import { preferences, businessStatus, retryBusiness } from './lib/preview-store';
  import { setNativePinned, subscribeNativeWindowMode } from './lib/native';
  import type { NativeWindowMode } from './lib/native';
  import { captureFocus, restoreFocus } from './lib/main-view-session';
  import { isResourceProbe } from './lib/resource-probe';

  const initialMode: NativeWindowMode = isResourceProbe(window.__DAILY_TIMER_RESOURCE_PROBE__, isTauri())
    && window.__DAILY_TIMER_MINIMAL_PROBE__ === true ? 'timer' : 'main';
  let windowMode = $state<NativeWindowMode>(initialMode);
  let MainView = $state<typeof import('./MainView.svelte').default>();
  let mainSurface: HTMLDivElement;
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
    let active = true;
    let revision = 0;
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
    const showMode = async (mode: NativeWindowMode) => {
      const currentRevision = ++revision;
      if (mode === 'timer' && windowMode === 'main') {
        returnFocus = captureFocus(mainSurface);
        suspendDialogs();
      }
      windowMode = mode;
      document.documentElement.classList.toggle('timer-surface', mode === 'timer');
      if (mode === 'timer') {
        // Keep an already mounted page: repeated reconstruction increased measured memory.
        return;
      }
      try {
        if (!MainView) {
          const module = await import('./MainView.svelte');
          if (!active || revision !== currentRevision || windowMode !== 'main') return;
          MainView = module.default;
        }
        await tick();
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

    void showMode(initialMode);
    const stop = subscribeNativeWindowMode(({ mode }) => {
      if (mode !== windowMode) void showMode(mode);
    }, () => { if (active) error = '窗口显示暂未同步，请稍后重试。'; });
    return () => {
      active = false;
      revision++;
      stop();
      observer.disconnect();
      mainSurface.removeEventListener('close', preserveDraft, true);
      suspendedDialogs.clear();
      document.documentElement.classList.remove('timer-surface');
    };
  });
</script>

<svelte:head><title>每日 · 工作计时器</title></svelte:head>

<div bind:this={mainSurface} hidden={windowMode === 'timer'} inert={windowMode === 'timer'}>
  {#if MainView && loaded}
    <MainView visible={windowMode === 'main'} />
  {:else}
    <main class="empty-state" aria-busy={$businessStatus.status === 'loading'}><p>{$businessStatus.status === 'error' ? '时间账页暂时无法打开' : '正在打开时间账页…'}</p></main>
  {/if}
</div>
{#if windowMode === 'timer' && loaded}<TimerPreview />{/if}
{#if $businessStatus.status === 'error'}
  <div class="toast business-error" role="alert"><span>{$businessStatus.error || '保存暂时失败，请重试。'}</span><button class="text-button" onclick={() => { void retryBusiness().catch(() => {}); }}>重试</button></div>
{/if}
{#if error}<div class="toast" role="status">{error}</div>{/if}
