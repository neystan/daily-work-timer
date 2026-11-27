<script lang="ts">
  let { size = 28 }: { size?: number } = $props();
</script>

<svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true" class="brand-mark">
  <path d="M22.5 5.5A12.3 12.3 0 1 0 28.3 16" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" />
  <path d="M16 8.5V16L21 19" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />
  <path d="M26 5.5V9.5" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" />
</svg>

<style>
  .brand-mark { color: var(--accent); flex: 0 0 auto; }
</style>
