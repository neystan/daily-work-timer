<!-- Intent: keep the active task readable while working; Hierarchy: 72px clock then pause; Palette: existing paper/graphite/sage with ochre overtime; Depth/Surfaces: shared quiet panel; Typography: Bahnschrift tabular clock; Spacing: existing 4px grid and 44px actions. -->
<script lang="ts">
  import { getContext } from 'svelte';
  import type { Readable } from 'svelte/store';
  import { SURFACE_ELAPSED } from '../lib/display-clock';
  import { Pause, Play } from '@lucide/svelte';
  import Button from './Button.svelte';
  import { preview, previewElapsed, businessPending } from '../lib/preview-store';
  import { businessError } from '../lib/native-business';
  import { taskElapsedSeconds } from '../lib/preview-display';
  import { cycleLabel, formatClock, formatDuration } from '../lib/preview-model';
  import type { Task } from '../lib/types';

  let { task }: { task: Task } = $props();
  const surfaceElapsed = getContext<Readable<number> | undefined>(SURFACE_ELAPSED) ?? previewElapsed;
  const runningHere = $derived($preview.activeTaskId === task.id && $preview.isRunning);
  const elapsedSeconds = $derived(taskElapsedSeconds(task, $preview, $surfaceElapsed));
  const remaining = $derived(task.targetMinutes * 60 - elapsedSeconds);
  const rulerMax = $derived(Math.max(task.targetMinutes * 60 * 1.2, elapsedSeconds));
  const goalPosition = $derived(task.targetMinutes * 60 / rulerMax * 100);
  const elapsedPosition = $derived(Math.min(100, elapsedSeconds / rulerMax * 100));
  let localPending = $state(false);
  let error = $state('');
  const pending = $derived(localPending || $businessPending);
  async function act(operation: () => Promise<void>) {
    if (pending) return;
    localPending = true;
    try { await operation(); error = ''; }
    catch (cause) { error = businessError(cause); }
    finally { localPending = false; }
  }
</script>

<section class="focus-panel" class:focus-overtime={remaining < 0}>
  <div class="focus-top"><span class="eyebrow">当下这一件</span><span class="focus-status"><i class:status-running={runningHere}></i>{runningHere ? '正在专注' : '已暂停'}</span></div>
  <h2 class="focus-title">{task.title}</h2>
  <span class="focus-cycle">{cycleLabel(task)}<span> · </span>计划 {task.targetMinutes} 分钟</span>
  {#if task.note}<p class="focus-task-note">{task.note}</p>{/if}
  <div class="clock-block"><span class="clock-caption">{remaining < 0 ? '已超出计划' : '剩余时间'}</span><div class="focus-clock" class:clock-long={formatClock(Math.abs(remaining)).length > 5}>{formatClock(Math.abs(remaining))}</div></div>
  <div class="time-ruler" aria-label={`已投入${formatDuration(elapsedSeconds)}，目标${task.targetMinutes}分钟`}>
    <div class="ruler-track"><span class="ruler-filled" style:width={`${Math.min(elapsedPosition, goalPosition)}%`}></span>{#if elapsedPosition > goalPosition}<span class="ruler-overtime" style:left={`${goalPosition}%`} style:width={`${elapsedPosition - goalPosition}%`}></span>{/if}<i class="goal-notch" style:left={`${goalPosition}%`}></i></div>
    <div class="ruler-ticks" aria-hidden="true">{#each Array(13) as _, i}<i class:tall-tick={i % 3 === 0}></i>{/each}</div>
    <div class="ruler-labels"><span>已投入 <b>{formatDuration(elapsedSeconds)}</b></span><span>目标 {task.targetMinutes} 分</span></div>
  </div>
  <Button variant="primary" class="focus-action" onclick={() => act(() => preview.toggle(task.id))} disabled={pending || task.availability !== 'active' && !runningHere}>{#if runningHere}<Pause size={17} />暂停计时{:else}<Play size={17} />{$preview.activeTaskId === task.id ? '继续计时' : '开始计时'}{/if}</Button>
  <label class="focus-complete"><input type="checkbox" checked={task.completed} disabled={pending} onchange={(event) => { event.currentTarget.checked = task.completed; void act(() => preview.complete(task.id)); }} /><span>{task.completed ? '已标记完成，仍可继续计时' : '标记这件事已完成'}</span></label>
  {#if error}<p class="field-error" role="alert">{error}</p>{/if}
</section>
