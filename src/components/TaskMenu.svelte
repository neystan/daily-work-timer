<script lang="ts">
  import { tick } from 'svelte';
  import { MoreHorizontal, Pencil, Trash2 } from '@lucide/svelte';
  let { title, pending = false, visible = true, onedit, ondelete }: {
    title: string;
    pending?: boolean;
    visible?: boolean;
    onedit: () => void;
    ondelete: () => void;
  } = $props();
  const menuId = $props.id();
  let open = $state(false);
  let left = $state(0);
  let top = $state(0);
  let trigger: HTMLButtonElement;
  let menu = $state<HTMLDivElement>();

  /** 挂到页面根部，避免侧栏滚动容器裁剪菜单。 */
  function portalMenu(node: HTMLDivElement) {
    document.body.appendChild(node);
    return {
      /** 组件关闭时移除根节点上的浮层，避免残留。 */
      destroy() { node.remove(); },
    };
  }

  /** 根据按钮位置放置菜单，底部空间不足时向上展开。 */
  function positionMenu() {
    if (!menu) return;
    const anchor = trigger.getBoundingClientRect();
    const bounds = menu.getBoundingClientRect();
    const gutter = 8;
    left = Math.max(gutter, Math.min(anchor.right - bounds.width, window.innerWidth - bounds.width - gutter));
    const below = anchor.bottom + 4;
    const above = anchor.top - bounds.height - 4;
    top = Math.max(gutter, Math.min(below + bounds.height <= window.innerHeight - gutter ? below : above,
      window.innerHeight - bounds.height - gutter));
  }

  /** 关闭时按操作来源决定是否把焦点交还给触发按钮。 */
  function closeMenu(restoreFocus = false, action?: () => void) {
    open = false;
    if (restoreFocus) trigger?.focus();
    action?.();
  }

  /** 菜单挂载后再测量并聚焦操作项，兼容鼠标与键盘打开。 */
  async function openMenu(lastItem = false) {
    if (pending) return;
    open = true;
    await tick();
    if (!open || !menu) return;
    positionMenu();
    const buttons = menu.querySelectorAll<HTMLButtonElement>('button');
    buttons[lastItem ? buttons.length - 1 : 0]?.focus();
  }

  /** 触发按钮再次点击时收起已经展开的菜单。 */
  function toggleMenu() {
    if (open) closeMenu(true);
    else void openMenu();
  }

  /** 触发按钮支持方向键直接进入首项或末项。 */
  function handleTriggerKeydown(event: KeyboardEvent) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    void openMenu(event.key === 'ArrowUp');
  }

  /** 保留 Tab 逐项访问，方向键也可切换；离开菜单后恢复页面顺序。 */
  function handleMenuKeydown(event: KeyboardEvent) {
    if (!menu) return;
    const buttons = [...menu.querySelectorAll<HTMLButtonElement>('button')];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Tab') {
      const next = index + (event.shiftKey ? -1 : 1);
      if (next >= 0 && next < buttons.length) {
        event.preventDefault();
        buttons[next].focus();
        return;
      }
      closeMenu(true);
      if (event.shiftKey) event.preventDefault();
      return;
    }
    let next = index;
    if (event.key === 'ArrowDown') next = (index + 1) % buttons.length;
    else if (event.key === 'ArrowUp') next = (index - 1 + buttons.length) % buttons.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = buttons.length - 1;
    else return;
    event.preventDefault();
    buttons[next]?.focus();
  }

  /** 外部点击只收起菜单，让被点击控件正常取得焦点。 */
  function handleOutsidePointer(event: PointerEvent) {
    if (open && !trigger?.contains(event.target as Node) && !menu?.contains(event.target as Node)) closeMenu();
  }

  /** Escape 关闭菜单并恢复触发按钮的键盘焦点。 */
  function handleWindowKeydown(event: KeyboardEvent) {
    if (open && event.key === 'Escape') {
      event.preventDefault();
      closeMenu(true);
    }
  }

  /** 视口或任意祖先滚动后关闭菜单，避免菜单脱离任务。 */
  function closeForViewportChange() { closeMenu(); }

  $effect(() => {
    if ((pending || !visible) && open) closeMenu();
  });
  $effect(() => {
    if (!open) return;
    window.addEventListener('scroll', closeForViewportChange, true);
    window.addEventListener('resize', closeForViewportChange);
    return () => {
      window.removeEventListener('scroll', closeForViewportChange, true);
      window.removeEventListener('resize', closeForViewportChange);
    };
  });
</script>

<svelte:window onpointerdown={handleOutsidePointer} onkeydown={handleWindowKeydown} />
<button bind:this={trigger} class="icon-button task-menu-trigger" class:menu-open={open} aria-label={`更多操作 ${title}`} title="任务操作" aria-haspopup="menu" aria-expanded={open} aria-controls={menuId} disabled={pending} onclick={toggleMenu} onkeydown={handleTriggerKeydown}><MoreHorizontal size={17} /></button>
{#if open}
  <div use:portalMenu bind:this={menu} id={menuId} class="task-menu-options" style:left={`${left}px`} style:top={`${top}px`} role="menu" tabindex="-1" aria-label={`任务操作 ${title}`} onkeydown={handleMenuKeydown}>
    <button role="menuitem" tabindex="-1" onclick={() => closeMenu(true, onedit)}><Pencil size={14} />编辑任务</button>
    <button role="menuitem" tabindex="-1" class="destructive" onclick={() => closeMenu(true, ondelete)}><Trash2 size={14} />删除任务</button>
  </div>
{/if}

<style>
  .task-menu-trigger { min-width: 44px; width: 44px; height: 44px; }
  .task-menu-trigger.menu-open { background: var(--field); color: var(--ink); }
  .task-menu-options { position: fixed; z-index: 120; display: grid; gap: 4px; width: 156px; padding: 4px; background: var(--page); color: var(--ink); border-radius: 10px; box-shadow: var(--shadow-float); }
  .task-menu-options button { display: flex; align-items: center; gap: 12px; padding: 12px; min-height: 44px; border-radius: 6px; font-size: 14px; text-align: left; }
  .task-menu-options button:hover { background: var(--field); }
  .task-menu-options .destructive { color: var(--danger); }.task-menu-options .destructive:hover { background: var(--danger-soft); }
</style>
