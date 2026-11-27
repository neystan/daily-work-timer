<!-- Intent: read invested time within the task ledger; Hierarchy: compact minutes then target; Palette/Depth/Surfaces: existing ledger tokens; Typography: stable tabular task figures; Spacing: existing 4px grid and task-time footprint. -->
<script lang="ts">
  import { getContext } from 'svelte';
  import type { Readable } from 'svelte/store';
  import { SURFACE_ELAPSED } from '../lib/display-clock';
  import { preview, previewElapsed } from '../lib/preview-store';
  import { taskElapsedSeconds } from '../lib/preview-display';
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

<div class="task-time" class:task-overtime={elapsedSeconds > task.targetMinutes * 60}>
  <span class="task-time-value">{Math.floor(elapsedSeconds / 60)}<span> / {task.targetMinutes} 分</span></span>
  <span class="task-track" aria-hidden="true"><i style:width={`${Math.min(100, elapsedSeconds / (task.targetMinutes * 60) * 100)}%`}></i></span>
</div>
