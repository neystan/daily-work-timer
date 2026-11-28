<!-- Intent: show today's invested time quietly; Hierarchy/Palette/Depth/Surfaces/Typography/Spacing: inherit the existing summary text without an extra layout element. -->
<script lang="ts">
  import { getContext } from 'svelte';
  import type { Readable } from 'svelte/store';
  import { SURFACE_ELAPSED } from '../lib/display-clock';
  import { preview, previewElapsed, nativeBusinessMode, businessMetadata, preferences } from '../lib/preview-store';
  import { projectNativeToday } from '../lib/native-business';
  import { formatClock } from '../lib/preview-model';
  import { calendarDay } from '../lib/calendar-clock';
  import { historyRows, allocationElapsed } from '../lib/history-projection';
  const surfaceElapsed = getContext<Readable<number> | undefined>(SURFACE_ELAPSED) ?? previewElapsed;

  const seconds = $derived(historyRows($preview.records, { mode: 'date', selectedDate: $calendarDay.date, selectedTask: '' }, $preferences.timeZone)
    .reduce((total, row) => total + row.displaySeconds, 0));
  let extraSeconds = $state(0);
  $effect(() => {
    if ($preview.isRunning) return surfaceElapsed.subscribe((seconds) => { extraSeconds = seconds; });
    extraSeconds = 0;
  });
  const nativeSeconds = $derived(projectNativeToday({
    state: { isRunning: $preview.isRunning },
    todaySeconds: $businessMetadata.todaySeconds, updatedAt: $businessMetadata.updatedAt,
  }, Math.max($calendarDay.now, $businessMetadata.updatedAt + extraSeconds * 1000), $preferences.timeZone));
  const previewExtra = $derived(allocationElapsed($calendarDay.date, $businessMetadata.updatedAt, extraSeconds, $preferences.timeZone));
  const total = $derived(nativeBusinessMode ? nativeSeconds : seconds + previewExtra);
</script>

{total < 0 ? '−' : ''}{formatClock(Math.abs(total))}
