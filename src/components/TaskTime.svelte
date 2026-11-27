<script lang="ts">
  import { getContext } from 'svelte';
  import type { Readable } from 'svelte/store';
  import { SURFACE_ELAPSED } from '../lib/display-clock';
  import { preview, previewElapsed } from '../lib/preview-store';
  import { taskElapsedSeconds } from '../lib/preview-display';
  import { formatClock } from '../lib/preview-model';
  import type { Task } from '../lib/types';

  let { task }: { task: Task } = $props();
  const surfaceElapsed = getContext<Readable<number> | undefined>(SURFACE_ELAPSED) ?? previewElapsed;
  let extraSeconds = $state(0);
  $effect(() => {
    if ($preview.isRunning && $preview.activeTaskId === task.id) {
      return surfaceElapsed.subscribe((seconds) => { extraSeconds = seconds; });
    }
    extraSeconds = 0;
  });
  const elapsedSeconds = $derived(taskElapsedSeconds(task, $preview, extraSeconds));
</script>

<span class="task-time-text" class:task-overtime={elapsedSeconds > task.targetMinutes * 60} aria-label={`已用 ${formatClock(elapsedSeconds)}，目标 ${formatClock(task.targetMinutes * 60)}`}>
  {formatClock(elapsedSeconds)} / {formatClock(task.targetMinutes * 60)}
</span>

<style>
  .task-time-text { display: block; color: var(--ink-secondary); font: 14px/1.5 var(--font-clock); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .task-overtime { color: var(--warning); }
</style>
