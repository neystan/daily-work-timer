<!-- Intent: keep the current task in view; Hierarchy: widget time and pause; Palette/Depth/Surfaces inherit shared paper system; Typography: Bahnschrift numerals; Spacing: 4px base and 24px preview surround. -->
<script lang="ts">
  import TimerWidget from './components/TimerWidget.svelte';
  import { preview, previewElapsed, preferences, businessPending } from './lib/preview-store';
  import { businessError } from './lib/native-business';
  import { taskElapsedSeconds } from './lib/preview-display';
  import { openMainWindow, setNativePinned } from './lib/native';

  const task = $derived($preview.tasks.find((item) => item.id === ($preview.activeTaskId ?? $preview.selectedTaskId)) ?? $preview.tasks[0] ?? null);
  const elapsedSeconds = $derived(task ? taskElapsedSeconds(task, $preview, $previewElapsed) : 0);
  let windowError = $state('');
  let localPending = $state(false);
  const pending = $derived(localPending || $businessPending);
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
  async function toggle() {
    if (pending) return;
    localPending = true;
    try { await preview.toggle(task?.id); windowError = ''; }
    catch (error) { windowError = businessError(error); }
    finally { localPending = false; }
  }
  async function openMain() {
    try { await openMainWindow(); windowError = ''; }
    catch { windowError = '主窗口暂时无法打开'; }
  }
</script>

<svelte:head><title>时迹 · 悬浮计时窗</title></svelte:head>
<main class="widget-stage" data-tauri-drag-region><TimerWidget {task} {elapsedSeconds} {pending} isRunning={$preview.isRunning} pinned={$preferences.pinned} ontoggle={toggle} onpin={updatePin} onopen={openMain} />{#if windowError}<span class="window-error" role="status" data-tauri-drag-region="deep">{windowError}</span>{/if}</main>

<style>
  .widget-stage { min-height: 100dvh; display: grid; place-items: center; padding: 20px; background: var(--paper); }
  .window-error { color: var(--danger); font-size: 11px; }
</style>
