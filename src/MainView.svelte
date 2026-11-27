<!-- Intent: choose the next meaningful task and return to work; Hierarchy: current time > task ledger > metadata; Palette: paper/graphite/sage; Depth: quiet tonal surfaces; Surfaces: warm canvas and near-white sheet; Typography: 14px UI, 28px title, 76px Bahnschrift timer; Spacing: 4px grid, 24px groups, 44px actions. -->
<script lang="ts">
  import { onMount, tick, untrack, setContext } from 'svelte';
  import { BookOpen, ListTodo, History, Settings, Plus, Play, Pause, Pencil, Trash2, GripVertical, ArrowUpRight, PanelTop, Volume2, VolumeX, Check, X, CalendarDays, MoreHorizontal } from '@lucide/svelte';
  import Button from './components/Button.svelte';
  import TaskMenu from './components/TaskMenu.svelte';
  import FocusTimer from './components/FocusTimer.svelte';
  import TaskTime from './components/TaskTime.svelte';
  import TodayDuration from './components/TodayDuration.svelte';
  import type { TaskEditorSession, HistoryViewSession } from './lib/editor-session';
  import { captureFocus, restoreFocus } from './lib/main-view-session';
  import type { MainViewSession } from './lib/main-view-session';
  import { preview, preferences, previewElapsed, businessPending, businessMetadata, nativeBusinessMode, setHistoryVisible } from './lib/preview-store';
  import { businessError } from './lib/native-business';
  import { createSurfaceClock, SURFACE_ELAPSED } from './lib/display-clock';
  import { openTimerWindow, setNativePinned } from './lib/native';
  import { cycleLabel } from './lib/preview-model';
  import { calendarDay } from './lib/calendar-clock';
  import { formatDateHeading } from './lib/time-zone';
  import type { Task, TaskDraft, ManualRecordDraft } from './lib/types';

  let { session = null, visible = true }: { session?: MainViewSession | null; visible?: boolean } = $props();
  const surfaceClock = createSurfaceClock(previewElapsed);
  setContext(SURFACE_ELAPSED, surfaceClock.elapsed);
  $effect(() => {
    surfaceClock.setActive(visible);
    return () => surfaceClock.setActive(false);
  });
  const initial = untrack(() => session);
  let screen = $state<'tasks' | 'history' | 'settings'>(initial?.screen ?? 'tasks');
  let filter = $state<'all' | 'pending' | 'completed'>(initial?.filter ?? 'all');
  let editingTask = $state<Task | null>(untrack(() => $preview.tasks.find((task) => task.id === initial?.editingTaskId) ?? null));
  let editorOpen = $state(initial?.editorOpen ?? false);
  let draggedId = $state<string | null>(null);
  let dropId = $state<string | null>(null);
  let toast = $state('');
  let toastError = $state(false);
  let toastTimeout: ReturnType<typeof setTimeout>;
  let removal = $state<MainViewSession['removal']>(initial?.removal ?? null);
  let removeDialog: HTMLDialogElement;
  let importInput: HTMLInputElement;
  let mainSurface: HTMLDivElement;
  let taskEditor = $state<{ snapshot: () => TaskEditorSession }>();
  let historyView = $state<{ snapshot: () => HistoryViewSession }>();
  let editorSession = $state.raw<TaskEditorSession | null>(initial?.editorDraft ?? null);
  let historySession = $state.raw<HistoryViewSession | null>(initial?.history ?? null);
  let localPending = $state(false);
  const pending = $derived(localPending || $businessPending);
  $effect(() => {
    void setHistoryVisible(visible && screen === 'history').catch((error) => notify(businessError(error, '历史记录无法读取，请重试。'), true));
    return () => { void setHistoryVisible(false); };
  });

  const dateText = $derived(formatDateHeading($calendarDay.now, $preferences.timeZone));
  const focusTask = $derived($preview.tasks.find((task) => task.id === ($preview.isRunning ? $preview.activeTaskId : $preview.selectedTaskId)) ?? $preview.tasks[0] ?? null);
  const completedCount = $derived($preview.tasks.filter((task) => task.completed).length);
  const visibleTasks = $derived($preview.tasks.filter((task) => filter === 'all' || (filter === 'completed' ? task.completed : !task.completed)));

  function notify(message: string, failed = false) {
    toastError = failed;
    toast = message;
    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => toast = '', 3200);
  }

  export function snapshot(): MainViewSession {
    return {
      screen, filter, editingTaskId: editingTask?.id ?? null, editorOpen,
      editorDraft: editorOpen ? taskEditor?.snapshot() ?? editorSession : null,
      history: screen === 'history' ? historyView?.snapshot() ?? historySession : historySession,
      removal: removal ? { ...removal } : null,
      focus: captureFocus(mainSurface), scroll: { x: window.scrollX, y: window.scrollY },
    };
  }

  async function restoreSession() {
    // A component imported for the first time mounts after its module is available.
    if (screen === 'history') await import('./components/HistoryView.svelte');
    if (editorOpen) await import('./components/TaskEditor.svelte');
    await tick();
    if (!mainSurface?.isConnected) return;
    restoreFocus(mainSurface, initial?.focus ?? null);
    if (initial) window.scrollTo(initial.scroll.x, initial.scroll.y);
  }
  onMount(() => { void restoreSession(); return () => clearTimeout(toastTimeout); });

  function navigate(next: MainViewSession['screen']) {
    if (next === screen) return;
    if (screen === 'history') historySession = historyView?.snapshot() ?? historySession;
    screen = next;
  }

  function editTask(task: Task | null) { editingTask = task; editorSession = null; editorOpen = true; }
  async function onSaveTask(draft: TaskDraft, id?: string) {
    if (id === $preview.activeTaskId && $preview.isRunning && (editingTask?.cycle !== draft.cycle || (draft.cycle === 'custom' && editingTask?.customMinutes !== draft.customMinutes))) {
      throw new Error('更换周期前，请先暂停当前计时。');
    }
    await preview.saveTask(draft, id);
    notify(id ? '任务已更新' : '新任务已加入安排');
    return true;
  }

  async function onSaveRecord(draft: ManualRecordDraft, id?: string) {
    if (id === $preview.activeRecordId && $preview.isRunning) throw new Error('请先暂停，再修改当前记录。');
    await preview.saveRecord(draft, id);
    notify(id ? '记录已修正，实际用时已更新' : '学习记录已补记');
  }

  function askRemoveRecord(id: string) {
    if (id === $preview.activeRecordId && $preview.isRunning) { notify('请先暂停，再删除当前记录。'); return; }
    const record = $preview.records.find((item) => item.id === id);
    removal = { type: 'record', id, title: $preview.tasks.find((task) => task.id === record?.taskId)?.title ?? '学习记录' };
  }

  $effect(() => {
    if (removal && removeDialog && !removeDialog.open) removeDialog.showModal();
    if (!removal && removeDialog?.open) removeDialog.close();
  });

  async function confirmRemoval() {
    if (!removal || pending) return;
    if (removal.type === 'record' && removal.id === $preview.activeRecordId && $preview.isRunning) {
      removal = null;
      notify('请先暂停，再删除当前记录。');
      return;
    }
    localPending = true;
    try {
      if (removal.type === 'task') await preview.removeTask(removal.id);
      else await preview.removeRecord(removal.id);
      removal = null;
      notify('已删除，相关实际用时已更新');
    } catch (error) { notify(businessError(error), true); }
    finally { localPending = false; }
  }

  async function openWidget() {
    try { await setNativePinned($preferences.pinned); await openTimerWindow(); }
    catch { notify('桌面小窗暂时无法打开，请稍后重试。', true); }
  }

  async function changePin(value: boolean) {
    if (pending) return;
    const previous = $preferences.pinned;
    localPending = true;
    try {
      await setNativePinned(value);
      try { await preview.setPreferences({ pinned: value }); }
      catch (error) { await setNativePinned(previous); throw error; }
    } catch (error) { notify(businessError(error, '置顶设置未成功，请重试。'), true); }
    finally { localPending = false; }
  }

  async function exportData() {
    if (pending) return;
    if (nativeBusinessMode) {
      await runAction(async () => { if (await preview.exportData() !== null) notify('数据备份已导出'); });
      return;
    }
    const url = URL.createObjectURL(new Blob([JSON.stringify(preview.snapshot(), null, 2)], { type: 'application/json' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = '每日计时器-界面预览.json';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify('预览数据已导出');
  }

  async function importData(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      const result = preview.importSnapshot(JSON.parse(await file.text()));
      notify(`已加入 ${result.tasks} 个任务、${result.records} 条记录；已有内容保持本地版本。`);
    } catch (error) { notify(businessError(error, '文件无法读取，请重新选择。'), true); }
    input.value = '';
  }

  async function chooseImport() {
    if (pending) return;
    if (!nativeBusinessMode) { importInput.click(); return; }
    await runAction(async () => {
      const result = await preview.importData();
      if (result) notify(`已加入 ${result.tasks} 个任务、${result.records} 条记录，跳过 ${result.skipped} 项已有内容。`);
    });
  }

  async function runAction(action: () => Promise<unknown>) {
    if (pending) return;
    localPending = true;
    try { await action(); }
    catch (error) { notify(businessError(error), true); }
    finally { localPending = false; }
  }

  function dropTask(event: DragEvent, targetId: string) {
    event.preventDefault();
    const sourceId = draggedId || event.dataTransfer?.getData('text/plain');
    if (sourceId && sourceId !== targetId) void runAction(() => preview.reorder(sourceId, targetId));
    draggedId = null;
    dropId = null;
  }

  function moveTaskUp(id: string) {
    const index = $preview.tasks.findIndex((task) => task.id === id);
    if (index > 0) void runAction(() => preview.reorder(id, $preview.tasks[index - 1].id));
  }
</script>

<svelte:head><title>每日 · 工作计时器</title></svelte:head>

<div bind:this={mainSurface}>
<div class="app-shell">
  <header class="app-header">
    <button class="brand" onclick={() => navigate('tasks')} aria-label="每日工作计时器，返回任务">
      <span class="brand-mark" aria-hidden="true"><i></i><i></i><i></i></span>
      <span>每日<span class="brand-divider">/</span><span class="brand-description">工作计时器</span></span>
    </button>
    <nav class="main-nav" aria-label="主导航">
      <button class:nav-active={screen === 'tasks'} aria-current={screen === 'tasks' ? 'page' : undefined} onclick={() => navigate('tasks')}><ListTodo size={16} />任务</button>
      <button class:nav-active={screen === 'history'} aria-current={screen === 'history' ? 'page' : undefined} onclick={() => navigate('history')}><History size={16} />记录</button>
      <button class:nav-active={screen === 'settings'} aria-current={screen === 'settings' ? 'page' : undefined} onclick={() => navigate('settings')}><Settings size={16} />设置</button>
    </nav>
    <button class="header-widget text-button" onclick={openWidget}><PanelTop size={16} /><span>桌面小窗</span><ArrowUpRight size={13} /></button>
  </header>

  <main class="main-content">
    {#if screen === 'tasks'}
      <section class="page-heading">
        <div><p class="eyebrow date-label"><CalendarDays size={13} />{dateText}</p><h1>今天的专注</h1><p class="page-subtitle">安排任务，记录每一段实际投入。</p></div>
        <Button variant="primary" onclick={() => editTask(null)}><Plus size={17} />新建任务</Button>
      </section>

      <div class="workspace">
        <section class="task-ledger" aria-label="任务安排">
          <div class="ledger-heading"><h2>我的安排<span class="count">{$preview.tasks.length}</span></h2><span class="ledger-meta">拖动排序</span></div>
          <div class="task-filters" aria-label="任务筛选">
            <button class:filter-active={filter === 'all'} aria-pressed={filter === 'all'} onclick={() => filter = 'all'}>全部<span>{$preview.tasks.length}</span></button>
            <button class:filter-active={filter === 'pending'} aria-pressed={filter === 'pending'} onclick={() => filter = 'pending'}>未完成<span>{$preview.tasks.length - completedCount}</span></button>
            <button class:filter-active={filter === 'completed'} aria-pressed={filter === 'completed'} onclick={() => filter = 'completed'}>已完成<span>{completedCount}</span></button>
          </div>

          {#if visibleTasks.length}
            <ul class="task-list">
              {#each visibleTasks as task (task.id)}
                <li class="task-row" class:task-selected={$preview.selectedTaskId === task.id} class:task-completed={task.completed} class:task-dragging={draggedId === task.id} class:task-drop={dropId === task.id && draggedId !== task.id}
                  ondragover={(event) => { event.preventDefault(); dropId = task.id; }} ondrop={(event) => dropTask(event, task.id)}>
                  <button class="drag-handle icon-button" aria-label={`向上移动 ${task.title}，也可拖动排序`} title="拖动排序，或点击上移" draggable="true"
                    ondragstart={(event) => { draggedId = task.id; event.dataTransfer?.setData('text/plain', task.id); if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'; }}
                    ondragend={() => { draggedId = null; dropId = null; }} onclick={() => moveTaskUp(task.id)}><GripVertical size={15} /></button>
                  <label class="task-check" title="完成标记不影响计时"><input type="checkbox" checked={task.completed} disabled={pending} onchange={(event) => { event.currentTarget.checked = task.completed; void runAction(() => preview.complete(task.id)); }} aria-label={`标记${task.title}${task.completed ? '为未完成' : '为完成'}`} /><span class="check-visual">{#if task.completed}<Check size={13} strokeWidth={2.5} />{/if}</span></label>
                  <button class="task-summary" disabled={pending} onclick={() => runAction(() => preview.select(task.id))} aria-pressed={$preview.selectedTaskId === task.id}>
                    <span class="task-title"><span class="task-title-text" title={task.title}>{task.title}</span>{#if $preview.activeTaskId === task.id && $preview.isRunning}<span class="running-indicator" aria-label="正在计时"><i></i><i></i><i></i></span>{/if}</span>
                    <span class="task-description"><span>{cycleLabel(task)}</span><span class="meta-dot">·</span><span>{task.note || '给这件事留一点时间'}</span></span>
                  </button>
                  <TaskTime {task} />
                  <div class="task-actions">
                    <button class="icon-button task-play" class:is-running={$preview.activeTaskId === task.id && $preview.isRunning} onclick={() => runAction(() => preview.toggle(task.id))} disabled={pending || task.availability !== 'active' && !($preview.activeTaskId === task.id && $preview.isRunning)} aria-label={`${$preview.activeTaskId === task.id && $preview.isRunning ? '暂停' : '开始'} ${task.title}`}>
                      {#if $preview.activeTaskId === task.id && $preview.isRunning}<Pause size={16} fill="currentColor" />{:else}<Play size={16} />{/if}
                    </button>
                    <TaskMenu title={task.title} onedit={() => editTask(task)} ondelete={() => removal = { type: 'task', id: task.id, title: task.title }} />
                  </div>
                </li>
              {/each}
            </ul>
          {:else}
            <div class="empty-state"><BookOpen size={28} strokeWidth={1.25} /><h3>{filter === 'completed' ? '每一段投入，都值得被记下' : '给今天留一件想做的事'}</h3><p>{filter === 'completed' ? '完成任务后，在这里查看。完成标记由你决定。' : '从一个小目标开始，时间由你安排。'}</p>{#if filter === 'all'}<Button onclick={() => editTask(null)}><Plus size={16} />创建第一个任务</Button>{:else}<Button variant="ghost" onclick={() => filter = 'all'}>查看全部任务</Button>{/if}</div>
          {/if}

          <div class="ledger-footer"><span><span class="tiny-tick"></span>完成是一枚标记，暂停才会停下计时。</span><span>{completedCount} 项已完成</span></div>
        </section>

        <aside class="focus-column" aria-label="当前任务计时">
          {#if focusTask}
            <FocusTimer task={focusTask} />
            <button class="widget-invitation" onclick={openWidget}><PanelTop size={19} strokeWidth={1.5} /><span><b>让计时留在桌面</b><small>收起主窗口，专注眼前的事</small></span><ArrowUpRight size={16} /></button>
          {:else}
            <section class="focus-panel focus-empty"><BookOpen size={30} strokeWidth={1.25} /><h2>从一件事开始</h2><p>选一个任务，让时间有个去处。</p></section>
          {/if}
        </aside>
      </div>

      <footer class="day-summary"><div><span class="summary-caption">今日已投入</span><strong><TodayDuration /></strong><span class="summary-separator"></span><span class="summary-caption">每一小段，都算数。</span></div><button class="sound-button" disabled={pending} onclick={() => runAction(() => preview.setPreferences({ soundEnabled: !$preferences.soundEnabled }))} aria-pressed={$preferences.soundEnabled}>{#if $preferences.soundEnabled}<Volume2 size={15} />声音提醒已开启{:else}<VolumeX size={15} />声音提醒已关闭{/if}</button></footer>
    {:else if screen === 'history'}
      {#await import('./components/HistoryView.svelte') then { default: HistoryView }}
        <HistoryView {visible} timeZone={$preferences.timeZone} loaded={$businessMetadata.historyLoaded} bind:this={historyView} session={historySession} tasks={$preview.tasks} records={$preview.records} blockedRecordId={$preview.isRunning ? $preview.activeRecordId : null} onsave={onSaveRecord} ondelete={askRemoveRecord} />
      {/await}
    {:else}
      {#await import('./components/SettingsView.svelte') then { default: SettingsView }}
        <SettingsView {pending} timeZone={$preferences.timeZone} dataFile={$businessMetadata.dataFile} nativeMode={nativeBusinessMode} soundEnabled={$preferences.soundEnabled} pinned={$preferences.pinned} onsoundchange={(value) => runAction(() => preview.setPreferences({ soundEnabled: value }))} onpinchange={changePin} ontimezonechange={(value) => runAction(async () => { await preview.setPreferences({ timeZone: value }); notify('时区已更新'); })} onexport={exportData} onimport={chooseImport} />
      {/await}
    {/if}
  </main>
</div>

<input hidden type="file" accept="application/json,.json" bind:this={importInput} onchange={importData} aria-label="导入预览数据文件" />
{#if editorOpen}
  {#await import('./components/TaskEditor.svelte') then { default: TaskEditor }}
    <TaskEditor bind:this={taskEditor} timeZone={$preferences.timeZone} session={editorSession} open={editorOpen} task={editingTask} isRunning={editingTask?.id === $preview.activeTaskId && $preview.isRunning} onclose={() => { editorOpen = false; editorSession = null; }} onsave={onSaveTask} />
  {/await}
{/if}

<dialog bind:this={removeDialog} data-requested-open={!!removal} class="confirm-dialog" onclose={() => removal = null} aria-labelledby="remove-title">
  <div class="dialog-heading"><span class="eyebrow">删除确认</span><button class="icon-button" aria-label="取消删除" onclick={() => removal = null}><X size={18} /></button></div>
  <h2 id="remove-title">删除「{removal?.title}」？</h2><p>{removal?.type === 'task' ? '这个任务及其学习记录会一起删除，相关统计也会更新。' : '这条学习记录会删除，任务与完成标记保持不变。'}删除后无法直接撤销。</p>
  <div class="dialog-actions"><Button disabled={pending} onclick={() => removal = null}>保留</Button><Button disabled={pending} variant="danger" onclick={confirmRemoval}>{pending ? '正在删除…' : '确认删除'}</Button></div>
</dialog>

{#if toast}<div class="toast" role="status">{#if toastError}<X size={16} />{:else}<Check size={16} />{/if}{toast}</div>{/if}
</div>
