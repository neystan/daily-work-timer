<script lang="ts">
  import { getContext } from 'svelte';
  import type { Readable } from 'svelte/store';
  import { Check, Pause, Play } from '@lucide/svelte';
  import { SURFACE_ELAPSED } from '../lib/display-clock';
  import { preview, previewElapsed, businessPending } from '../lib/preview-store';
  import { businessError } from '../lib/native-business';
  import { taskElapsedSeconds } from '../lib/preview-display';
  import { formatClock, formatDuration } from '../lib/preview-model';
  import { timerRingProgress } from '../lib/timer-ring';
  import { formatTargetDuration } from '../lib/target-duration';
  import type { Task } from '../lib/types';
  import FlipClock from './FlipClock.svelte';
  import ElapsedEditor from './ElapsedEditor.svelte';

  let { task, visible = true, immersive = false, onstarted }: { task: Task; visible?: boolean; immersive?: boolean; onstarted?: () => void } = $props();
  const surfaceElapsed = getContext<Readable<number> | undefined>(SURFACE_ELAPSED) ?? previewElapsed;
  const runningHere = $derived($preview.activeTaskId === task.id && $preview.isRunning);
  const elapsedSeconds = $derived(taskElapsedSeconds(task, $preview, $surfaceElapsed));
  const remaining = $derived(task.targetMinutes * 60 - elapsedSeconds);
  const progress = $derived(timerRingProgress(elapsedSeconds, task.targetMinutes * 60) * 100);
  const targetDuration = $derived(formatTargetDuration(task.targetMinutes));
  const availability = $derived(task.availability === 'expired' ? '已过有效期' : task.availability === 'scheduled' ? '未到开始时间' : '');
  const pausedStatus = $derived(task.completed ? '已完成 · 已暂停' : elapsedSeconds === 0 && $preview.activeTaskId !== task.id ? '未开始' : '已暂停');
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

  // 完成操作由业务层原子补足本周期目标、暂停并保存完成标记。
  function finishTimer(): void {
    void act(() => preview.finish(task.id));
  }

  // 侧栏收起或任务切换后，将键盘焦点送回主要计时操作。
  export function focusPrimary(): void {
    primaryButton?.focus({ preventScroll: true });
  }

  let face: HTMLDivElement;
  let faceContent: HTMLDivElement;
  let heading: HTMLDivElement;
  let note: HTMLParagraphElement | undefined = $state();
  let headingLimit = $state<number | null>(null);
  let noteLimit = $state<number | null>(null);

  /**
   * 某一行在圆内可用的宽度（布局像素）：取文字上下沿中离圆心较远的一侧求弦长，并与圆环内沿留出间距。
   * 表盘可能正在做布局过渡的整体缩放，几何量都在屏幕空间计算后再按缩放比例换回布局像素。
   */
  function chordWidth(row: HTMLElement | undefined, text: HTMLElement | undefined, faceRect: DOMRect, layoutScale: number): number | null {
    if (!row || !text) return null;
    const rect = row.getBoundingClientRect();
    const radius = faceRect.width / 2;
    const inner = radius * ((immersive ? 49.4 : 48.5) - .35) / 50;
    const safe = inner - Math.max(12 * layoutScale, radius * .05);
    const glyph = parseFloat(getComputedStyle(text).fontSize) * layoutScale * .56;
    const reach = Math.abs((rect.top + rect.bottom) / 2 - (faceRect.top + radius)) + glyph;
    return reach >= safe ? 0 : Math.floor(2 * Math.sqrt(safe * safe - reach * reach) / layoutScale);
  }

  /** 标题行和备注按所在高度的弦长限宽，状态点与文字都留在圆环之内，超出部分仍以省略号收尾。 */
  function fitInsideRing(): void {
    if (!face?.offsetWidth) return;
    const faceRect = face.getBoundingClientRect();
    if (!faceRect.width) return;
    const layoutScale = faceRect.width / face.offsetWidth;
    headingLimit = chordWidth(heading, heading?.querySelector<HTMLElement>('.focus-timer-title') ?? undefined, faceRect, layoutScale);
    noteLimit = chordWidth(note, note, faceRect, layoutScale);
  }

  $effect(() => {
    immersive; note;
    fitInsideRing();
    // 表盘尺寸或任一行高度变化都会改变标题所在的高度；限宽只改宽度，不会再次触发。
    const observer = new ResizeObserver(fitInsideRing);
    observer.observe(face);
    for (const child of faceContent.children) observer.observe(child);
    return () => observer.disconnect();
  });
</script>

<section class="focus-timer" class:is-overtime={remaining < 0} class:is-immersive={immersive} aria-label="当前任务计时">
  <div class="focus-timer-face" bind:this={face}>
  <svg class="focus-timer-ring" viewBox="0 0 100 100" aria-hidden="true">
    <circle class="focus-timer-ring-track" cx="50" cy="50" r={immersive ? 49.4 : 48.5} />
    <circle class="focus-timer-ring-value" cx="50" cy="50" r={immersive ? 49.4 : 48.5} pathLength="100" stroke-dasharray={`${progress} 100`} opacity={progress === 0 ? 0 : 1} />
  </svg>
  <div class="focus-timer-face-content" bind:this={faceContent}>
  <div class="focus-timer-context">
    <div class="focus-timer-heading" bind:this={heading} style:max-width={headingLimit === null ? undefined : `${headingLimit}px`}>
      <span class="focus-timer-status" class:is-running={runningHere} class:is-overtime={runningHere && remaining < 0}
        role="img" aria-label={runningHere ? remaining < 0 ? '正在超时计时' : '正在计时' : availability || pausedStatus}></span>
      <h2 class="focus-timer-title" title={task.title}>{task.title}</h2>
    </div>
    {#if task.note}<p class="focus-timer-note" bind:this={note} title={task.note} style:max-width={noteLimit === null ? undefined : `${noteLimit}px`}>{task.note}</p>{/if}
  </div>

  <div class="focus-timer-clock-stage">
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
    <button type="button" class="focus-timer-complete" onclick={finishTimer} disabled={pending || task.availability !== 'active'} aria-busy={pending} title="补足目标时间并暂停，补时计入累计">
      <Check size={18} /><span>完成</span>
    </button>
  </div>

  <div class="focus-timer-progress" aria-label={`已投入${formatDuration(elapsedSeconds)}，目标${targetDuration}`}>
    <div class="focus-timer-progress-values"><span>已投入 <ElapsedEditor taskId={task.id} seconds={elapsedSeconds} disabled={pending || task.availability !== 'active'} /></span><span>目标 {targetDuration}</span></div>
  </div>
  </div>
  </div>
  {#if error}<p class="focus-timer-error" role="alert">{error}</p>{/if}
</section>

<style>
  .focus-timer {
    container-type: size;
    position: relative;
    flex: 1;
    width: 100%;
    min-width: 0;
    min-height: 0;
    display: grid;
    place-items: center;
    color: var(--ink);
  }
  .focus-timer-face { position: relative; width: min(100cqw, 100cqh); aspect-ratio: 1; }
  .focus-timer-ring { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; pointer-events: none; }
  .focus-timer-ring circle { fill: none; stroke-width: .7; transition: r 280ms cubic-bezier(.16,1,.3,1); }
  .focus-timer-ring-track { stroke: var(--rule); }
  .focus-timer-ring-value { stroke: var(--sage); stroke-linecap: round; transform: rotate(-90deg); transform-origin: 50% 50%; }
  .focus-timer-face-content { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: clamp(12px, 3cqmin, 26px); }
  .focus-timer-context { width: 80%; min-width: 0; text-align: center; transform: translateY(clamp(-18px, -2.5cqmin, -8px)); }
  .focus-timer-heading { display: flex; align-items: center; justify-content: center; gap: 14px; min-width: 0; margin-inline: auto; }
  .focus-timer-title {
    display: block;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font-size: clamp(24px, 6.4cqmin, 56px);
    line-height: 1.4;
    letter-spacing: -.02em;
  }
  .focus-timer-note {
    margin: 6px auto 0;
    color: var(--ink-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .focus-timer-status { display: block; flex: 0 0 10px; width: 10px; height: 10px; border: 1px solid var(--paused-indicator-border); border-radius: 50%; background: var(--paused-indicator); }
  .focus-timer-status.is-running { background: var(--indicator-running); border-color: var(--indicator-running); box-shadow: 0 0 7px color-mix(in srgb, var(--indicator-running) 65%, transparent); }
  .focus-timer-status.is-overtime { background: var(--indicator-overtime); border-color: var(--indicator-overtime); box-shadow: 0 0 7px color-mix(in srgb, var(--indicator-overtime) 65%, transparent); }
  .focus-timer-clock-stage { --focus-clock-width: min(88cqw, 88cqh); display: flex; flex-direction: column; align-items: center; gap: 8px; width: 100%; min-width: 0; }
  .focus-timer-controls { display: flex; align-items: center; justify-content: center; gap: 12px; flex-shrink: 0; }
  .focus-timer-controls button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    min-width: 112px;
    min-height: 44px;
    padding: 10px 20px;
    border-radius: var(--radius-control);
    background: var(--sage);
    color: var(--on-accent);
    font-weight: 600;
    line-height: 24px;
    transition: background 120ms ease-out;
  }
  .focus-timer-controls button:hover:not(:disabled) { background: var(--sage-strong); }
  .focus-timer-controls button:active:not(:disabled) { transform: translateY(1px); }
  .focus-timer-controls button:disabled { opacity: .5; }
  .focus-timer-progress { width: 70%; flex-shrink: 0; }
  .focus-timer-progress-values { display: flex; justify-content: center; gap: 24px; color: var(--ink-secondary); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .focus-timer-progress-values :global(.elapsed-value) { color: var(--ink); font-weight: 500; }
  .focus-timer-error { position: absolute; bottom: 0; width: min(100%, 480px); padding: 8px; color: var(--danger); background: var(--page); text-align: center; overflow-wrap: anywhere; }
  .is-overtime .focus-timer-ring-value { stroke: var(--overtime, #c49b78); }
  @container (max-width: 440px) {
    .focus-timer-face-content { gap: 6px; }
    .focus-timer-note { margin-top: 4px; }
    .focus-timer-heading { gap: 10px; }
    .focus-timer-clock-stage { --focus-clock-width: min(76cqw, 76cqh); gap: 4px; }
    .focus-timer-progress { width: 78%; }
    .focus-timer-progress-values { gap: 12px; }
  }
  @media (prefers-reduced-motion: reduce) {
    .focus-timer-controls button { transition: none; }
    .focus-timer-ring circle { transition: none; }
  }
</style>
