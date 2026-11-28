<script lang="ts">
  import { onDestroy } from 'svelte';
  import { GripVertical, Pause, Play } from '@lucide/svelte';
  import type { Task } from '../lib/types';
  import { cycleLabel } from '../lib/preview-model';
  import TaskMenu from './TaskMenu.svelte';
  import TaskTime from './TaskTime.svelte';

  interface Props {
    tasks: Task[];
    currentTaskId: string | null;
    activeTaskId: string | null;
    isRunning: boolean;
    pending?: boolean;
    visible?: boolean;
    onselect: (task: Task) => void;
    ontoggle: (task: Task) => void;
    oncomplete: (task: Task) => void;
    onedit: (task: Task) => void;
    ondelete: (task: Task) => void;
    onreorder: (sourceId: string, targetId: string) => Promise<unknown>;
  }
  interface DragSession {
    id: string;
    pointerId: number;
    handle: HTMLButtonElement;
    row: HTMLLIElement;
    startX: number;
    startY: number;
    offsetX: number;
    offsetY: number;
    ghost: HTMLLIElement | null;
  }

  let { tasks, currentTaskId, activeTaskId, isRunning, pending = false, visible = true,
    onselect, ontoggle, oncomplete, onedit, ondelete, onreorder }: Props = $props();
  let list: HTMLUListElement;
  let draggedId = $state<string | null>(null);
  let dropId = $state<string | null>(null);
  let drag: DragSession | null = null;
  let suppressPointerClick = false;

  // 统一结束拖动并清理全局监听；取消、隐藏与卸载都不会提交排序。
  function clearDrag() {
    const previous = drag;
    drag = null;
    previous?.ghost?.remove();
    if (previous?.handle.hasPointerCapture(previous.pointerId)) previous.handle.releasePointerCapture(previous.pointerId);
    draggedId = null;
    dropId = null;
    window.removeEventListener('pointermove', moveDrag);
    window.removeEventListener('pointerup', finishDrag);
    window.removeEventListener('pointercancel', cancelDrag);
    window.removeEventListener('keydown', cancelWithEscape, true);
    window.removeEventListener('blur', cancelForWindowBlur);
    document.removeEventListener('visibilitychange', cancelWhenHidden);
  }

  // 取消整次手势，后续即使很晚才松手，也不能触发手柄的点击上移。
  function cancelActiveDrag() {
    if (drag) suppressPointerClick = true;
    clearDrag();
  }

  // 切换窗口时不等待操作系统补发指针事件，立即撤销拖动。
  function cancelForWindowBlur() { cancelActiveDrag(); }

  // 页面隐藏时撤销拖动，重新显示后不会遗留副本或指针监听。
  function cancelWhenHidden() { if (document.hidden) cancelActiveDrag(); }

  // 手柄先记录抓取点，超过移动阈值后才生成完整卡片的拖动副本。
  function beginDrag(event: PointerEvent, id: string) {
    if (pending || !visible || event.button !== 0 || !event.isPrimary) return;
    clearDrag();
    suppressPointerClick = false;
    const handle = event.currentTarget as HTMLButtonElement;
    const row = handle.closest<HTMLLIElement>('.sidebar-row');
    if (!row) return;
    const bounds = row.getBoundingClientRect();
    drag = { id, pointerId: event.pointerId, handle, row, startX: event.clientX, startY: event.clientY,
      offsetX: event.clientX - bounds.left, offsetY: event.clientY - bounds.top, ghost: null };
    handle.setPointerCapture(event.pointerId);
    window.addEventListener('pointermove', moveDrag);
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', cancelDrag);
    window.addEventListener('keydown', cancelWithEscape, true);
    window.addEventListener('blur', cancelForWindowBlur);
    document.addEventListener('visibilitychange', cancelWhenHidden);
  }

  // 副本挂到根节点避开侧栏裁剪，保留完整任务外观且不参与交互或辅助读取。
  function createGhost(session: DragSession) {
    const bounds = session.row.getBoundingClientRect();
    const ghost = session.row.cloneNode(true) as HTMLLIElement;
    ghost.classList.add('task-drag-ghost');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.inert = true;
    ghost.style.cssText = `position:fixed;left:0;top:0;width:${bounds.width}px;height:${bounds.height}px;z-index:150;pointer-events:none;margin:0;background:${getComputedStyle(session.row).backgroundColor};box-shadow:var(--shadow-float);border-radius:var(--radius-control);`;
    document.body.appendChild(ghost);
    session.ghost = ghost;
    draggedId = session.id;
  }

  // 只在鼠标移动时跟随卡片并处理边缘滚动，不设置常驻动画或计时器。
  function moveDrag(event: PointerEvent) {
    const session = drag;
    if (!session || event.pointerId !== session.pointerId) return;
    if (!session.ghost && Math.hypot(event.clientX - session.startX, event.clientY - session.startY) < 5) return;
    event.preventDefault();
    if (!session.ghost) createGhost(session);
    session.ghost!.style.transform = `translate3d(${event.clientX - session.offsetX}px,${event.clientY - session.offsetY}px,0)`;
    const scroll = list.closest<HTMLElement>('.sidebar-scroll');
    if (scroll) {
      const bounds = scroll.getBoundingClientRect();
      if (event.clientY < bounds.top + 28) scroll.scrollTop -= 12;
      else if (event.clientY > bounds.bottom - 28) scroll.scrollTop += 12;
    }
    const candidate = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLLIElement>('.sidebar-row');
    dropId = candidate && list.contains(candidate) && candidate.dataset.taskId !== session.id ? candidate.dataset.taskId ?? null : null;
  }

  // 松手只提交一次排序，拖动产生的后续 click 不再触发手柄上移。
  function finishDrag(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const source = drag.id;
    const target = dropId;
    const moved = drag.ghost !== null;
    suppressPointerClick = moved;
    clearDrag();
    if (moved && target && source !== target && !pending) void onreorder(source, target);
  }

  // 系统取消指针时撤销拖动，不改变任务顺序。
  function cancelDrag(event: PointerEvent) {
    if (drag?.pointerId === event.pointerId) cancelActiveDrag();
  }

  // 先捕获 Escape 取消拖动，防止同一次按键顺便关闭任务侧栏。
  function cancelWithEscape(event: KeyboardEvent) {
    if (drag && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancelActiveDrag();
    }
  }

  // 保留手柄点击和键盘激活时的上移操作，拖动结束后的点击则忽略。
  function moveUp(event: MouseEvent, id: string) {
    if (pending) return;
    if (event.detail !== 0 && suppressPointerClick) { suppressPointerClick = false; return; }
    const index = tasks.findIndex((task) => task.id === id);
    if (index > 0) void onreorder(id, tasks[index - 1].id);
  }

  // 勾选动作由宿主决定补时或取消标记，界面始终等待业务确认后的值。
  function completeTask(event: Event, task: Task) {
    (event.currentTarget as HTMLInputElement).checked = task.completed;
    oncomplete(task);
  }

  $effect(() => {
    if (!visible || pending || drag && !tasks.some((task) => task.id === drag!.id)) cancelActiveDrag();
  });
  onDestroy(cancelActiveDrag);
</script>

<ul bind:this={list} class="sidebar-list">
  {#each tasks as task (task.id)}
    <li data-task-id={task.id} class="sidebar-row" class:sidebar-current={currentTaskId === task.id} class:sidebar-completed={task.completed}
      class:sidebar-dragging={draggedId === task.id} class:sidebar-drop={dropId === task.id}>
      <button class="sidebar-select" type="button" aria-label={`查看任务 ${task.title}`} title={task.availability === 'active' ? task.title : `${task.title} · ${task.availability === 'scheduled' ? '未到开始时间' : '已过有效期'}`} aria-pressed={currentTaskId === task.id} disabled={pending} onclick={() => onselect(task)}></button>
      <label class="sidebar-check" title={task.completed ? '取消完成标记，保留已投入时间' : '补足目标时间并暂停'}>
        <input type="checkbox" checked={task.completed} disabled={pending || !task.completed && task.availability !== 'active'} onchange={(event) => completeTask(event, task)} aria-label={`${task.completed ? '取消完成' : '完成'} ${task.title}`} />
      </label>
      <strong class="sidebar-task-title" title={task.title}>{task.title}</strong>
      <span class="sidebar-meta" title={task.availability === 'active' ? task.note || undefined : task.availability === 'scheduled' ? '未到开始时间' : '已过有效期'}>{cycleLabel(task)}</span>
      <div class="sidebar-more"><TaskMenu title={task.title} {pending} {visible} onedit={() => onedit(task)} ondelete={() => ondelete(task)} /></div>
      <button type="button" class="sidebar-drag icon-button" title="拖动排序，或点击上移" aria-label={`向上移动 ${task.title}，也可拖动排序`} disabled={pending}
        onpointerdown={(event) => beginDrag(event, task.id)} onclick={(event) => moveUp(event, task.id)}><GripVertical size={15} /></button>
      <div class="sidebar-time"><TaskTime {task} /></div>
      <button type="button" class="sidebar-play icon-button" onclick={() => ontoggle(task)} disabled={pending || task.availability !== 'active' && !(activeTaskId === task.id && isRunning)} aria-label={`${activeTaskId === task.id && isRunning ? '暂停' : '开始'} ${task.title}`}>
        {#if activeTaskId === task.id && isRunning}<Pause size={16} />{:else}<Play size={16} />{/if}
      </button>
    </li>
  {/each}
</ul>

<style>
  .sidebar-list { margin: 0; padding: 0; list-style: none; }
  .sidebar-row { position: relative; display: grid; grid-template-columns: 24px minmax(0, 1fr) auto 36px; grid-template-rows: 36px 32px; column-gap: 6px; padding: 4px; border-bottom: 1px solid var(--rule); background: var(--page); }
  .sidebar-row:hover { background: var(--field); }
  .sidebar-current, .sidebar-current:hover { background: var(--selected); }
  .sidebar-dragging { opacity: .35; }
  .sidebar-drop { outline: 2px solid var(--accent); outline-offset: -2px; }
  .sidebar-select { position: absolute; inset: 0; z-index: 0; width: 100%; height: 100%; padding: 0; border-radius: 0; }
  .sidebar-select:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }
  .sidebar-check, .sidebar-more, .sidebar-drag, .sidebar-play { position: relative; z-index: 1; }
  .sidebar-check { grid-column: 1; grid-row: 1; display: flex; align-items: center; justify-content: center; }
  .sidebar-check input { margin: 0; cursor: pointer; }
  .sidebar-task-title { grid-column: 2; grid-row: 1; align-self: center; min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-weight: 600; pointer-events: none; }
  .sidebar-completed .sidebar-task-title { color: var(--ink-secondary); }
  .sidebar-meta { grid-column: 3; grid-row: 1; align-self: center; max-width: 84px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: var(--ink-secondary); font-size: 12px; pointer-events: none; }
  .sidebar-more { grid-column: 4; grid-row: 1; align-self: center; }
  .sidebar-more :global(.task-menu-trigger) { width: 36px; min-width: 36px; height: 36px; }
  .sidebar-drag { grid-column: 1; grid-row: 2; width: 24px; min-width: 24px; height: 32px; padding: 0; cursor: grab; touch-action: none; }
  .sidebar-drag:active { cursor: grabbing; }
  .sidebar-time { position: relative; z-index: 1; grid-column: 2 / 4; grid-row: 2; min-width: 0; align-self: center; pointer-events: none; }
  .sidebar-time :global(.elapsed-editor) { pointer-events: auto; }
  .sidebar-time :global(.task-time-text) { overflow: hidden; text-overflow: ellipsis; }
  .sidebar-play { grid-column: 4; grid-row: 2; width: 36px; min-width: 36px; height: 32px; padding: 0; color: var(--accent); }
</style>
