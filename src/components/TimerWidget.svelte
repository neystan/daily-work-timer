<!--
  Intent: A person returning to their work can read the current task and pause in one click.
  Hierarchy: The 40px clock leads; the 44px timer action follows; pin and open stay quiet.
  Palette: Paper and graphite keep the desk calm, sage marks progress, ochre means overtime.
  Depth: One restrained floating shadow gives the small window a clear edge above the desk.
  Surfaces: Paper holds content; sage-soft is reserved for the pressed pin and running detail.
  Typography: Bahnschrift tabular figures hold steady; 14px task and 12px metadata recede.
  Spacing: A 4px grid, 16px side inset and fixed 44px controls protect the compact layout.
  States: Shared Button owns hover/focus/disabled; local pressed feedback respects reduced motion.
-->
<script lang="ts">
  import { ArrowUpRight, Pause, Pin, Play } from '@lucide/svelte';
  import type { Task } from '../lib/types';
  import { formatClock } from '../lib/preview-model';
  import Button from './Button.svelte';

  interface Props {
    task: Task | null;
    elapsedSeconds?: number;
    isRunning: boolean;
    pinned: boolean;
    pending?: boolean;
    ontoggle: () => void;
    onpin: () => void;
    onopen: () => void;
  }

  let { task, elapsedSeconds: elapsedOverride, isRunning, pinned, pending = false, ontoggle, onpin, onopen }: Props = $props();

  const targetSeconds = $derived(Math.max(1, (task?.targetMinutes ?? 0) * 60));
  const elapsedSeconds = $derived(Math.max(0, elapsedOverride ?? task?.elapsedSeconds ?? 0));
  const overtime = $derived(task !== null && elapsedSeconds > targetSeconds);
  const clock = $derived(formatClock(Math.abs(targetSeconds - elapsedSeconds)));
  const progress = $derived(Math.min(100, (elapsedSeconds / targetSeconds) * 80));
  const status = $derived(isRunning ? '专注中' : elapsedSeconds > 0 ? '已暂停' : '待开始');
</script>

<!-- Bare regions cover layout gaps; deep regions include only noninteractive copy/decorations. -->
<section class="timer-widget" class:overtime class:running={isRunning && task !== null} aria-label="悬浮计时器" data-tauri-drag-region>
  <header class="widget-header" data-tauri-drag-region>
    <div class="task-copy" data-tauri-drag-region="deep">
      {#if task}
        <span class="task-title" title={task.title}>{task.title}</span>
        <span class="task-state">
          <span class="state-dot" aria-hidden="true"></span>{status}
        </span>
      {:else}
        <span class="empty-heading">专注计时</span>
      {/if}
    </div>
    <div class="quiet-controls" data-tauri-drag-region>
      <Button
        variant="ghost"
        size="icon"
        class={`widget-icon pin-control${pinned ? ' is-pinned' : ''}`}
        aria-label={pinned ? '取消置顶' : '置顶计时器'}
        aria-pressed={pinned}
        title={pinned ? '取消置顶' : '置顶计时器'}
        onclick={onpin}
        disabled={pending}
        data-tauri-drag-region="false"
      >
        <Pin size={16} strokeWidth={1.75} aria-hidden="true" />
      </Button>
      {#if task}
        <Button
          variant="ghost"
          size="icon"
          class="widget-icon open-control"
          aria-label="打开主窗口"
          title="打开主窗口"
          onclick={onopen}
          data-tauri-drag-region="false"
        >
          <ArrowUpRight size={18} strokeWidth={1.75} aria-hidden="true" />
        </Button>
      {/if}
    </div>
  </header>

  {#if task}
    <div class="timer-row" data-tauri-drag-region>
      <div class="clock-readout" data-tauri-drag-region="deep">
        <span class="clock" class:long-clock={clock.length > 8} aria-label={`${overtime ? '超时' : '剩余'} ${clock}`}>{clock}</span>
        <span class="clock-label">{overtime ? '超时' : '剩余'}</span>
      </div>
      <Button
        variant="primary"
        size="icon"
        class="widget-icon timer-action"
        aria-label={isRunning ? '暂停计时' : '开始计时'}
        title={isRunning ? '暂停计时' : '开始计时'}
        disabled={pending || task.availability !== 'active' && !isRunning}
        onclick={ontoggle}
        data-tauri-drag-region="false"
      >
        {#if isRunning}
          <Pause size={19} strokeWidth={2} aria-hidden="true" />
        {:else}
          <Play size={18} strokeWidth={2} aria-hidden="true" />
        {/if}
      </Button>
    </div>
    <div
      class="time-ruler"
      role="img"
      aria-label={`已用 ${formatClock(elapsedSeconds)}，目标 ${formatClock(targetSeconds)}${overtime ? '，已超时' : ''}`}
      data-tauri-drag-region="deep"
    >
      <span class="ruler-track"></span>
      <span class="ruler-fill" style:width={`${progress}%`}></span>
      <span class="ruler-ticks"></span>
      <span class="target-mark" title="计划目标"></span>
    </div>
  {:else}
    <div class="empty-content" data-tauri-drag-region>
      <p data-tauri-drag-region="deep">选择一个任务开始</p>
      <Button variant="secondary" size="small" class="empty-open" onclick={onopen} data-tauri-drag-region="false">
        打开主窗口<ArrowUpRight size={14} strokeWidth={1.75} aria-hidden="true" />
      </Button>
    </div>
  {/if}
</section>

<style>
  .timer-widget {
    box-sizing: border-box;
    width: 304px;
    max-width: 100%;
    min-height: 136px;
    padding: 8px 16px 16px;
    color: var(--ink);
    background: var(--paper);
    border: 1px solid var(--rule);
    border-radius: 16px;
    box-shadow: 0 4px 16px color-mix(in srgb, var(--ink) 8%, transparent);
  }

  .widget-header {
    display: flex;
    align-items: center;
    min-height: 44px;
    gap: 4px;
  }

  .task-copy {
    display: flex;
    flex: 1 1 0;
    flex-direction: column;
    justify-content: center;
    min-width: 0;
    gap: 4px;
  }

  .task-title {
    overflow: hidden;
    color: var(--ink);
    font-size: 14px;
    font-weight: 600;
    line-height: 20px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .task-state,
  .empty-heading {
    color: var(--ink-secondary);
    font-size: 12px;
    font-weight: 400;
    line-height: 16px;
  }

  .task-state {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .state-dot {
    width: 4px;
    height: 4px;
    flex: 0 0 4px;
    border-radius: 50%;
    background: var(--ink-muted);
  }

  .running .state-dot {
    background: var(--sage);
  }

  .quiet-controls {
    display: flex;
    flex: 0 0 auto;
    gap: 0;
  }

  .timer-widget :global(.widget-icon) {
    width: 44px;
    min-width: 44px;
    height: 44px;
    min-height: 44px;
    padding: 0;
    flex-shrink: 0;
  }

  .timer-widget :global(.pin-control),
  .timer-widget :global(.open-control) {
    color: var(--ink-muted);
  }

  .timer-widget :global(.pin-control.is-pinned) {
    color: var(--sage);
    background: var(--sage-soft);
  }

  .timer-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: 48px;
  }

  .clock-readout {
    display: flex;
    align-items: baseline;
    flex: 1 1 0;
    min-width: 0;
    gap: 8px;
    white-space: nowrap;
  }

  .clock {
    font-family: Bahnschrift, 'Segoe UI Variable Text', sans-serif;
    font-size: 40px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    letter-spacing: -1.2px;
    line-height: 1;
  }

  .clock.long-clock {
    font-size: 32px;
  }

  .clock-label {
    color: var(--ink-secondary);
    font-size: 12px;
    line-height: 16px;
  }

  .overtime .clock,
  .overtime .clock-label {
    color: var(--ochre);
  }

  .time-ruler {
    position: relative;
    height: 12px;
    margin-top: 4px;
  }

  .ruler-track,
  .ruler-fill {
    position: absolute;
    top: 5px;
    left: 0;
    height: 3px;
    border-radius: 1px;
  }

  .ruler-track {
    width: 100%;
    background: var(--rule);
  }

  .ruler-fill {
    background: var(--sage);
  }

  .ruler-ticks {
    position: absolute;
    inset: 3px 0 4px;
    background: repeating-linear-gradient(to right, var(--paper) 0 1px, transparent 1px 8px);
    opacity: 0.75;
  }

  .target-mark {
    position: absolute;
    top: 1px;
    bottom: 0;
    left: 80%;
    width: 1px;
    background: var(--ink-secondary);
  }

  .overtime .ruler-fill {
    background: var(--ochre);
  }

  .empty-content {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 60px;
    gap: 8px;
  }

  .empty-content p {
    margin: 0;
    color: var(--ink-secondary);
    font-size: 13px;
    line-height: 20px;
  }

  .timer-widget :global(.empty-open) {
    min-height: 44px;
    flex-shrink: 0;
    gap: 4px;
    padding-inline: 8px;
    font-size: 12px;
  }

  .timer-widget :global(.widget-icon:not(:disabled):active) {
    transform: scale(0.97);
  }

  .timer-widget :global(.widget-icon:disabled),
  .timer-widget :global(.empty-open:disabled) {
    cursor: not-allowed;
  }

  @media (prefers-reduced-motion: reduce) {
    .timer-widget :global(.widget-icon:not(:disabled):active) {
      transform: none;
    }
  }
</style>
