<!-- Intent: reliable action; Hierarchy: sage primary, quiet secondary; Palette: paper/ink/sage; Depth: surface tint; Surfaces: shared control tokens; Typography: 14px/500; Spacing: 4px grid, 44px hit target. -->
<script lang="ts">
  import type { HTMLButtonAttributes } from 'svelte/elements';
  import type { Snippet } from 'svelte';

  type Props = HTMLButtonAttributes & {
    variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
    size?: 'default' | 'small' | 'icon';
    children?: Snippet;
  };

  let { variant = 'secondary', size = 'default', children, class: className = '', type = 'button', ...rest }: Props = $props();
</script>

<button {type} class={`button button--${variant} button--${size} ${className}`} {...rest}>
  {#if children}{@render children()}{/if}
</button>
