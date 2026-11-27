<!-- Intent: keep edit/delete reachable in a narrow task ledger; Hierarchy: quiet trigger, explicit actions on demand; Palette: page/ink and destructive red; Depth: one popover shadow; Surfaces: opaque page; Typography: 13px/500; Spacing: 4px grid with 44px actions. -->
<script lang="ts">
  import { MoreHorizontal, Pencil, Trash2 } from '@lucide/svelte';
  let { title, onedit, ondelete }: { title: string; onedit: () => void; ondelete: () => void } = $props();
  let open = $state(false);
  let container: HTMLDetailsElement;
  let trigger: HTMLElement;

  function closeWith(action?: () => void) { open = false; trigger?.focus(); action?.(); }
</script>

<svelte:window onpointerdown={(event) => { if (open && !container?.contains(event.target as Node)) open = false; }} onkeydown={(event) => { if (open && event.key === 'Escape') { event.preventDefault(); closeWith(); } }} />
<details bind:this={container} bind:open class="task-menu">
  <summary bind:this={trigger} class="icon-button" aria-label={`更多操作 ${title}`} title="任务操作"><MoreHorizontal size={17} /></summary>
  <div class="task-menu-options">
    <button onclick={() => closeWith(onedit)}><Pencil size={14} />编辑任务</button>
    <button class="destructive" onclick={() => closeWith(ondelete)}><Trash2 size={14} />删除任务</button>
  </div>
</details>

<style>
  .task-menu { position: relative; }
  summary { list-style: none; cursor: pointer; min-width: 44px; width: 44px; height: 44px; }
  summary::-webkit-details-marker { display: none; }
  details[open] summary { background: var(--field); color: var(--ink); }
  .task-menu-options { position: absolute; z-index: 12; top: 48px; right: 0; display: grid; gap: 4px; width: 156px; padding: 4px; background: var(--page); border-radius: 10px; box-shadow: var(--shadow-float); }
  .task-menu-options button { display: flex; align-items: center; gap: 12px; padding: 12px; min-height: 44px; border-radius: 6px; font-size: 13px; text-align: left; }
  .task-menu-options button:hover { background: var(--field); }
  .task-menu-options .destructive { color: var(--danger); }.task-menu-options .destructive:hover { background: var(--danger-soft); }
</style>
