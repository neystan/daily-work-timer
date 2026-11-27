<script lang="ts">
  import { getContext } from 'svelte';
  import type { Readable } from 'svelte/store';
  import { Pause, Play } from '@lucide/svelte';
  import { SURFACE_ELAPSED } from '../lib/display-clock';
  import { preview, previewElapsed, businessPending } from '../lib/preview-store';
  import { businessError } from '../lib/native-business';
  import { taskElapsedSeconds } from '../lib/preview-display';
  import { formatClock, formatDuration } from '../lib/preview-model';
  import type { Task } from '../lib/types';
  import FlipClock from './FlipClock.svelte';

  let { task, visible = true, onstarted }: { task: Task; visible?: boolean; onstarted?: () => void } = $props();
  const surfaceElapsed = getContext<Readable<number> | undefined>(SURFACE_ELAPSED) ?? previewElapsed;
  const runningHere = $derived($preview.activeTaskId === task.id && $preview.isRunning);
  const elapsedSeconds = $derived(taskElapsedSeconds(task, $preview, $surfaceElapsed));
  const remaining = $derived(task.targetMinutes * 60 - elapsedSeconds);
  const progress = $derived(Math.min(100, elapsedSeconds / Math.max(1, task.targetMinutes * 60) * 100));
  const availability = $derived(task.availability === 'expired' ? '已过有效期' : task.availability === 'scheduled' ? '未到开始时间' : '');
  const pausedStatus = $derived(elapsedSeconds === 0 && $preview.activeTaskId !== task.id ? '未开始' : '已暂停');
  let primaryButton: HTMLButtonElement;
  let localPending = $state(false);
  let error = $state('');
  const pending = $derived(localPending || $businessPending);

  // 串行执行现有业务操作，保留失败提示和全局忙碌状态。
  async function act(operation: () => Promise<void>): Promise<boolean> {
    if (pending) return false;
    localPending = true;
    try { await operation(); error = ''; return true; }
    catch (cause) { error = businessError(cause); return false; }
    finally { localPending = false; }
  }

  // 只在成功开始或继续当前任务后通知宿主收起侧栏。
  async function toggleTimer(): Promise<void> {
    const wasRunning = runningHere;
    const id = task.id;
    const succeeded = await act(() => preview.toggle(id));
    const state = preview.current();
    if (succeeded && !wasRunning && state.isRunning && state.activeTaskId === id) onstarted?.();
  }

  // 完成标记独立于计时，等待业务结果后再显示最终勾选状态。
  function toggleCompleted(event: Event): void {
    (event.currentTarget as HTMLInputElement).checked = task.completed;
    void act(() => preview.complete(task.id));
  }

  // 侧栏收起或任务切换后，将键盘焦点送回主要计时操作。
  export function focusPrimary(): void {
    primaryButton?.focus({ preventScroll: true });
  }
</script>

<section class="focus-timer" class:is-overtime={remaining < 0} aria-label="当前任务计时">
  <div class="focus-timer-context">
    <h2 class="focus-timer-title" title={task.title}>{task.title}</h2>
    {#if task.note}<p class="focus-timer-note" title={task.note}>{task.note}</p>{/if}
    <p class="focus-timer-status" class:is-running={runningHere}>
      <span class="focus-timer-status-dot" aria-hidden="true"></span>
      {runningHere ? '正在计时' : availability || pausedStatus}
    </p>
  </div>

  <div class="focus-timer-clock-stage">
    <span class="focus-timer-caption">{remaining < 0 ? '超时' : '剩余时间'}</span>
    <FlipClock value={formatClock(Math.abs(remaining))} label={remaining < 0 ? '超时' : '剩余时间'} resetKey={task.id} animate={runningHere} {visible} />
  </div>

  <div class="focus-timer-controls">
    <button
      bind:this={primaryButton}
      type="button"
      class="focus-timer-toggle"
      data-focus-key="main-timer-toggle"
      onclick={toggleTimer}
      disabled={pending || task.availability !== 'active' && !runningHere}
      aria-busy={pending}
    >
      {#if runningHere}<Pause size={18} />暂停{:else}<Play size={18} />{$preview.activeTaskId === task.id ? '继续' : '开始'}{/if}
    </button>
    <label class="focus-timer-complete" title={task.completed ? '取消完成标记，计时状态保持不变' : '标记完成，计时状态保持不变'}>
      <input type="checkbox" checked={task.completed} disabled={pending} onchange={toggleCompleted} />
      <span>{task.completed ? '已完成' : '完成'}</span>
    </label>
  </div>

  <div class="focus-timer-progress" aria-label={`已投入${formatDuration(elapsedSeconds)}，目标${task.targetMinutes}分钟`}>
    <div class="focus-timer-track"><span style:width={`${progress}%`}></span></div>
    <div class="focus-timer-progress-values"><span>已投入 <b>{formatClock(elapsedSeconds)}</b></span><span>目标 {task.targetMinutes} 分钟</span></div>
  </div>
  {#if error}<p class="focus-timer-error" role="alert">{error}</p>{/if}
</section>

<style>
  .focus-timer {
    container-type: inline-size;
    flex: 1;
    width: 100%;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 24px;
    color: var(--ink);
  }
  .focus-timer-context { width: 100%; max-width: 640px; text-align: center; }
  .focus-timer-title {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
    overflow-wrap: anywhere;
    font-size: 24px;
    line-height: 1.4;
    letter-spacing: -.02em;
  }
  .focus-timer-note {
    margin-top: 6px;
    color: var(--ink-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .focus-timer-status { display: flex; justify-content: center; align-items: center; gap: 7px; margin-top: 8px; color: var(--ink-secondary); }
  .focus-timer-status-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
  .focus-timer-status.is-running { color: var(--sage); }
  .focus-timer-clock-stage { display: flex; flex-direction: column; align-items: center; gap: 8px; width: 100%; min-width: 0; }
  .focus-timer-caption { color: var(--ink-secondary); }
  .focus-timer-controls { display: flex; align-items: center; justify-content: center; gap: 24px; flex-shrink: 0; }
  .focus-timer-toggle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-width: 120px;
    min-height: 44px;
    padding: 10px 20px;
    border-radius: var(--radius-control);
    background: var(--sage);
    color: var(--on-accent);
    font-weight: 600;
    line-height: 24px;
    transition: background 120ms ease-out;
  }
  .focus-timer-toggle:hover:not(:disabled) { background: var(--sage-strong); }
  .focus-timer-toggle:active:not(:disabled) { transform: translateY(1px); }
  .focus-timer-toggle:disabled { opacity: .5; }
  .focus-timer-complete { display: inline-flex; gap: 8px; min-height: 44px; align-items: center; color: var(--ink-secondary); cursor: pointer; }
  .focus-timer-complete input { width: 17px; height: 17px; margin: 0; cursor: pointer; accent-color: var(--sage); }
  .focus-timer-complete:has(input:disabled) { cursor: default; opacity: .5; }
  .focus-timer-complete input:disabled { cursor: default; }
  .focus-timer-progress { width: min(100%, 480px); flex-shrink: 0; }
  .focus-timer-track { height: 3px; border-radius: 2px; background: var(--rule); overflow: hidden; }
  .focus-timer-track span { display: block; height: 100%; background: var(--sage); }
  .focus-timer-progress-values { margin-top: 8px; display: flex; justify-content: space-between; gap: 12px; color: var(--ink-secondary); font-variant-numeric: tabular-nums; }
  .focus-timer-progress-values b { color: var(--ink); font-weight: 500; }
  .focus-timer-error { width: min(100%, 480px); color: var(--danger); overflow-wrap: anywhere; }
  .is-overtime .focus-timer-caption { color: var(--ochre); }
  .is-overtime .focus-timer-clock-stage { --flip-ink: var(--ochre); }
  .is-overtime .focus-timer-track span { background: var(--ochre); }
  @media (max-height: 760px) {
    .focus-timer { gap: 16px; }
    .focus-timer-title { font-size: 22px; }
  }
  @media (max-height: 680px) {
    .focus-timer { gap: 12px; }
    .focus-timer-clock-stage { gap: 6px; }
    .focus-timer-status { margin-top: 6px; }
  }
  @container (max-width: 360px) {
    .focus-timer-progress-values { flex-wrap: wrap; gap: 4px 12px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .focus-timer-toggle { transition: none; }
  }
</style>
