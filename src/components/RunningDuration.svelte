<!-- Intent: keep one running duration live; Hierarchy/Palette/Depth/Surfaces/Typography/Spacing: inherit the surrounding record text without an extra layout element. -->
<script lang="ts">
  import { getContext } from 'svelte';
  import type { Readable } from 'svelte/store';
  import { SURFACE_ELAPSED } from '../lib/display-clock';
  import { previewElapsed, businessMetadata, preferences } from '../lib/preview-store';
  import { allocationElapsed } from '../lib/history-projection';
  import { formatRecordDuration as formatDuration } from '../lib/record-duration';
  let { seconds, date }: { seconds: number; date?: string } = $props();
  const surfaceElapsed = getContext<Readable<number> | undefined>(SURFACE_ELAPSED) ?? previewElapsed;
</script>

{formatDuration(seconds + allocationElapsed(date, $businessMetadata.updatedAt, $surfaceElapsed, $preferences.timeZone))}
