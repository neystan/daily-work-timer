<!-- 已确认主界面：左侧任务栏、居中机械翻页、单一计时视图；沿用Rust唯一业务状态。 -->
<script lang="ts">
  import { onMount, tick, untrack, setContext } from 'svelte';
  import { Clock3, History, Settings, Plus, Play, Pause, GripVertical, PanelTop, Volume2, VolumeX, Check, X, ChevronLeft, ChevronRight } from '@lucide/svelte';
  import Button from './components/Button.svelte';
  import TaskMenu from './components/TaskMenu.svelte';
  import FocusTimer from './components/FocusTimer.svelte';
  import BrandMark from './components/BrandMark.svelte';
  import TaskTime from './components/TaskTime.svelte';
  import TodayDuration from './components/TodayDuration.svelte';
  import type { TaskEditorSession, HistoryViewSession } from './lib/editor-session';
  import { captureFocus, restoreFocus } from './lib/main-view-session';
  import { resolveFocusTask } from './lib/focus-task';
  import type { MainViewSession } from './lib/main-view-session';
  import { preview, preferences, previewElapsed, businessPending, businessMetadata, nativeBusinessMode, setHistoryVisible } from './lib/preview-store';
  import { businessError } from './lib/native-business';
  import { createSurfaceClock, SURFACE_ELAPSED } from './lib/display-clock';
  import { openTimerWindow, setNativePinned } from './lib/native';
  import { cycleLabel } from './lib/preview-model';
  import { calendarDay } from './lib/calendar-clock';
  import { formatHeaderDateTime, timeZoneLabel, resolveTimeZone } from './lib/time-zone';
  import type { Task, TaskDraft, ManualRecordDraft } from './lib/types';

  let { session = null, visible = true }: { session?: MainViewSession | null; visible?: boolean } = $props();
  const surfaceClock = createSurfaceClock(previewElapsed);
  setContext(SURFACE_ELAPSED, surfaceClock.elapsed);
  $effect(() => {
    surfaceClock.setActive(visible);
    return () => surfaceClock.setActive(false);
  });
  const initial = untrack(() => session);
  let screen = $state<MainViewSession['screen']>(initial?.screen ?? 'focus');
  let sidebarOpen = $state(initial?.sidebarOpen ?? false);
  let sidebarToggle = $state<HTMLButtonElement>();
  let taskScroll = $state<HTMLDivElement>();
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

  const dateText = $derived(formatHeaderDateTime($calendarDay.now, $preferences.timeZone));
  const focusTask = $derived(resolveFocusTask($preview));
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
      screen, filter, sidebarOpen, sidebarScroll: taskScroll?.scrollTop ?? 0, editingTaskId: editingTask?.id ?? null, editorOpen,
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
    if (initial) {
      window.scrollTo(initial.scroll.x, initial.scroll.y);
      if (taskScroll) taskScroll.scrollTop = initial.sidebarScroll ?? 0;
    }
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
    anchor.download = '时迹-界面预览.json';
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

  // 开始成功后收起任务栏，并将焦点留在主暂停按钮；不改变业务计时。
  async function afterStarted() {
    screen = 'focus';
    sidebarOpen = false;
    await tick();
    mainSurface?.querySelector<HTMLButtonElement>('[data-focus-key="main-timer-toggle"]')?.focus({ preventScroll: true });
  }

  // 只有播放按钮切换任务；暂停同一任务时保留当前侧栏状态。
  async function toggleSidebarTask(task: Task) {
    await runAction(async () => {
      const starting = !($preview.isRunning && $preview.activeTaskId === task.id);
      await preview.toggle(task.id);
      if (starting && preview.current().isRunning && preview.current().activeTaskId === task.id) await afterStarted();
    });
  }

  // 模态编辑和任务菜单自行处理 Escape，关闭侧栏仅改变显示与焦点。
  function handleSidebarEscape(event: KeyboardEvent) {
    if (!visible || screen !== 'focus' || !sidebarOpen || event.key !== 'Escape' || event.defaultPrevented || mainSurface?.querySelector('dialog[open]') || document.querySelector('[role="menu"]')) return;
    event.preventDefault();
    sidebarOpen = false;
    sidebarToggle?.focus({ preventScroll: true });
  }

  function moveTaskUp(id: string) {
    const index = $preview.tasks.findIndex((task) => task.id === id);
    if (index > 0) void runAction(() => preview.reorder(id, $preview.tasks[index - 1].id));
  }
</script>

<svelte:head><title>时迹</title></svelte:head>
<svelte:window onkeydown={handleSidebarEscape} />

<div bind:this={mainSurface}>
  <div class="app-shell daily-shell">
    <header class="daily-header">
      <button class="daily-brand" onclick={() => navigate('focus')} aria-label="时迹，返回计时"><BrandMark /><span>时迹</span></button>
      <div class="daily-header-actions"><time class="header-date" title={timeZoneLabel(resolveTimeZone($preferences.timeZone))}>{dateText}</time><button class="text-button" onclick={openWidget}><PanelTop size={16} /><span>桌面小窗</span></button></div>
    </header>

    <nav class="daily-nav" aria-label="主导航">
      <button aria-current={screen === 'focus' ? 'page' : undefined} onclick={() => navigate('focus')} title="计时"><Clock3 size={21} strokeWidth={1.7} /><span>计时</span></button>
      <button aria-current={screen === 'history' ? 'page' : undefined} onclick={() => navigate('history')} title="记录"><History size={21} strokeWidth={1.7} /><span>记录</span></button>
      <button class="nav-settings" aria-current={screen === 'settings' ? 'page' : undefined} onclick={() => navigate('settings')} title="设置"><Settings size={21} strokeWidth={1.7} /><span>设置</span></button>
    </nav>

    <main class="daily-content" class:focus-content={screen === 'focus'}>
      {#if screen === 'focus'}
        <h1 class="sr-only">当前任务计时</h1>
        <div class="focus-workspace" class:with-sidebar={sidebarOpen}>
          <aside class="task-sidebar" class:sidebar-collapsed={!sidebarOpen} aria-label="任务">
            <div class="sidebar-heading"><button bind:this={sidebarToggle} class="sidebar-toggle" aria-expanded={sidebarOpen} aria-controls="task-sidebar-content" onclick={() => sidebarOpen = !sidebarOpen}>{#if sidebarOpen}<ChevronLeft size={16} />{:else}<ChevronRight size={16} />{/if}<span>任务</span><span class="sidebar-count">{$preview.tasks.length}</span></button></div>
            <div bind:this={taskScroll} id="task-sidebar-content" class="sidebar-scroll" hidden={!sidebarOpen} inert={!sidebarOpen}>
              <div class="sidebar-toolbar">
                <div class="sidebar-filters" role="group" aria-label="任务筛选">
                  <button aria-pressed={filter === 'all'} onclick={() => filter = 'all'}>全部<span>{$preview.tasks.length}</span></button>
                  <button aria-pressed={filter === 'pending'} onclick={() => filter = 'pending'}>未完成<span>{$preview.tasks.length - completedCount}</span></button>
                  <button aria-pressed={filter === 'completed'} onclick={() => filter = 'completed'}>已完成<span>{completedCount}</span></button>
                </div>
                <Button variant="primary" onclick={() => editTask(null)} disabled={pending}><Plus size={16} />新建任务</Button>
              </div>

              {#if visibleTasks.length}
                <ul class="sidebar-list">
                  {#each visibleTasks as task (task.id)}
                    <li class="sidebar-row" class:sidebar-current={focusTask?.id === task.id} class:sidebar-completed={task.completed} class:sidebar-dragging={draggedId === task.id} class:sidebar-drop={dropId === task.id && draggedId !== task.id}
                      ondragover={(event) => { if (draggedId && !pending) { event.preventDefault(); dropId = task.id; } }} ondrop={(event) => dropTask(event, task.id)}>
                      <label class="sidebar-check" title="完成标记不影响计时"><input type="checkbox" checked={task.completed} disabled={pending} onchange={(event) => { event.currentTarget.checked = task.completed; void runAction(() => preview.complete(task.id)); }} aria-label={`${task.completed ? '取消完成' : '标记完成'} ${task.title}`} /></label>
                      <div class="sidebar-summary"><strong class="sidebar-task-title" title={task.title}>{task.title}</strong>{#if $preview.activeTaskId === task.id && $preview.isRunning}<span class="sidebar-running">计时中</span>{/if}<span class="sidebar-meta" title={task.note || undefined}>{task.availability === 'scheduled' ? '未到开始时间' : task.availability === 'expired' ? '已过有效期' : cycleLabel(task)}</span></div>
                      <div class="sidebar-more"><TaskMenu title={task.title} {pending} visible={visible && sidebarOpen} onedit={() => editTask(task)} ondelete={() => removal = { type: 'task', id: task.id, title: task.title }} /></div>
                      <button class="sidebar-drag icon-button" aria-label={`向上移动 ${task.title}，也可拖动排序`} title="拖动排序，或点击上移" draggable={!pending} disabled={pending}
                        ondragstart={(event) => { draggedId = task.id; event.dataTransfer?.setData('text/plain', task.id); if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move'; }}
                        ondragend={() => { draggedId = null; dropId = null; }} onclick={() => moveTaskUp(task.id)}><GripVertical size={15} /></button>
                      <div class="sidebar-time"><TaskTime {task} /></div>
                      <button class="sidebar-play icon-button" onclick={() => toggleSidebarTask(task)} disabled={pending || task.availability !== 'active' && !($preview.activeTaskId === task.id && $preview.isRunning)} aria-label={`${$preview.activeTaskId === task.id && $preview.isRunning ? '暂停' : '开始'} ${task.title}`}>
                        {#if $preview.activeTaskId === task.id && $preview.isRunning}<Pause size={16} />{:else}<Play size={16} />{/if}
                      </button>
                    </li>
                  {/each}
                </ul>
              {:else}
                <div class="sidebar-empty"><p>{!$preview.tasks.length ? '暂无任务' : filter === 'completed' ? '暂无已完成任务' : '暂无未完成任务'}</p>{#if filter !== 'all'}<Button variant="ghost" onclick={() => filter = 'all'}>查看全部</Button>{/if}</div>
              {/if}
            </div>
          </aside>

          <div class="focus-primary">
            {#if focusTask}
              <FocusTimer task={focusTask} visible={visible && screen === 'focus'} onstarted={afterStarted} />
            {:else}
              <section class="work-empty"><p>暂无任务</p><Button variant="primary" onclick={() => editTask(null)}><Plus size={16} />新建任务</Button></section>
            {/if}
          </div>
          <footer class="focus-footer"><div class="focus-total"><span>今日累计</span><strong><TodayDuration /></strong></div><button class="work-sound" disabled={pending} onclick={() => runAction(() => preview.setPreferences({ soundEnabled: !$preferences.soundEnabled }))} aria-pressed={$preferences.soundEnabled}>{#if $preferences.soundEnabled}<Volume2 size={16} /><span>声音提醒已开启</span>{:else}<VolumeX size={16} /><span>声音提醒已关闭</span>{/if}</button></footer>
        </div>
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
  <div class="dialog-heading"><button class="icon-button" aria-label="取消删除" onclick={() => removal = null}><X size={18} /></button></div>
  <h2 id="remove-title">删除「{removal?.title}」？</h2><p>{removal?.type === 'task' ? '这个任务及其学习记录会一起删除，相关统计也会更新。' : '这条学习记录会删除，任务与完成标记保持不变。'}删除后无法直接撤销。</p>
  <div class="dialog-actions"><Button disabled={pending} onclick={() => removal = null}>保留</Button><Button disabled={pending} variant="danger" onclick={confirmRemoval}>{pending ? '正在删除…' : '确认删除'}</Button></div>
</dialog>

{#if toast}<div class="toast" role="status">{#if toastError}<X size={16} />{:else}<Check size={16} />{/if}{toast}</div>{/if}
</div>

<style>
  .daily-shell { height: 100dvh; min-height: 640px; min-width: 760px; width: 100%; max-width: none; margin: 0; border: 0; border-radius: 0; display: grid; grid-template-columns: 72px minmax(0, 1fr); grid-template-rows: 64px minmax(0, 1fr); overflow: hidden; background: var(--page); }
  .daily-header { grid-column: 1 / -1; display: flex; align-items: center; padding: 0 24px; border-bottom: 1px solid var(--rule); }
  .daily-brand { display: inline-flex; align-items: center; gap: 12px; min-height: 44px; padding: 0; white-space: nowrap; font-size: 17px; font-weight: 600; }
  .daily-nav { grid-column: 1; grid-row: 2; display: flex; flex-direction: column; align-items: stretch; gap: 8px; padding: 16px 8px 12px; border-right: 1px solid var(--rule); }
  .daily-nav button { min-height: 64px; display: inline-flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; padding: 8px 4px; color: var(--ink-secondary); border-radius: var(--radius-control); font-size: 12px; }
  .daily-nav button:hover { color: var(--ink); background: var(--field); }
  .daily-nav button[aria-current='page'] { color: var(--accent); background: var(--selected); font-weight: 600; }
  .daily-nav .nav-settings { margin-top: auto; }
  .daily-header-actions { margin-left: auto; display: flex; align-items: center; gap: 20px; white-space: nowrap; }
  .header-date { color: var(--ink-secondary); font-variant-numeric: tabular-nums; }
  .daily-content { grid-column: 2; grid-row: 2; min-width: 0; min-height: 0; overflow: auto; padding: 32px; }
  .focus-content { padding: 0; overflow: hidden; }
  .focus-workspace { position: relative; height: 100%; display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr) auto; }
  .focus-workspace.with-sidebar { grid-template-columns: 300px minmax(0, 1fr); }
  .focus-primary { grid-column: 1; grid-row: 1; min-width: 0; min-height: 0; display: flex; padding: 12px 24px; }
  .with-sidebar .focus-primary, .with-sidebar .focus-footer { grid-column: 2; }
  .focus-footer { grid-column: 1; grid-row: 2; display: flex; justify-content: space-between; align-items: center; gap: 16px; min-height: 56px; margin: 0 24px; border-top: 1px solid var(--rule); }
  .focus-total { display: flex; align-items: baseline; gap: 12px; color: var(--ink-secondary); white-space: nowrap; }
  .focus-total strong { color: var(--ink); font-weight: 500; font-variant-numeric: tabular-nums; }
  .work-sound { min-height: 44px; display: inline-flex; align-items: center; gap: 8px; padding: 0 8px; color: var(--ink-secondary); border-radius: var(--radius-control); }
  .work-sound:hover { background: var(--field); color: var(--ink); }
  .work-sound:disabled { opacity: .5; }
  .task-sidebar { grid-column: 1; grid-row: 1 / 3; min-height: 0; display: flex; flex-direction: column; border-right: 1px solid var(--rule); }
  .sidebar-heading { min-height: 64px; padding: 0 20px; display: flex; align-items: center; flex-shrink: 0; }
  .sidebar-toggle { display: inline-flex; align-items: center; gap: 8px; min-height: 44px; padding: 0; white-space: nowrap; }
  .sidebar-toggle:hover { color: var(--sage); }
  .sidebar-count { color: var(--ink-secondary); font-variant-numeric: tabular-nums; }
  .sidebar-collapsed { position: absolute; top: 12px; left: 20px; width: max-content; border: 0; z-index: 1; }
  .sidebar-collapsed .sidebar-heading { padding: 0; }
  .sidebar-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 0 16px 16px; }
  .sidebar-scroll[hidden] { display: none; }
  .sidebar-toolbar { display: flex; flex-direction: column; gap: 8px; margin-bottom: 8px; }
  .sidebar-filters { display: flex; }
  .sidebar-filters button { flex: 1; min-height: 40px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 0 8px; color: var(--ink-secondary); border-radius: var(--radius-control); }
  .sidebar-filters button span { font-size: 13px; font-weight: 400; font-variant-numeric: tabular-nums; }
  .sidebar-filters button[aria-pressed='true'] { background: var(--field); color: var(--ink); font-weight: 600; }
  .sidebar-filters button:hover { background: var(--field); }
  .sidebar-list { margin: 0; padding: 0; list-style: none; }
  .sidebar-row { display: grid; grid-template-columns: 24px minmax(0, 1fr) 40px; gap: 4px 8px; padding: 12px 4px; border-bottom: 1px solid var(--rule); }
  .sidebar-row:hover { background: var(--field); }
  .sidebar-current { background: var(--sage-soft); }
  .sidebar-completed .sidebar-task-title { color: var(--ink-secondary); }
  .sidebar-dragging { opacity: .5; }
  .sidebar-drop { outline: 1px solid var(--sage); outline-offset: -1px; }
  .sidebar-check { grid-column: 1; grid-row: 1; min-height: 40px; display: flex; justify-content: center; align-items: center; }
  .sidebar-check input { margin: 0; cursor: pointer; }
  .sidebar-summary { grid-column: 2; grid-row: 1; min-width: 0; align-self: center; }
  .sidebar-task-title { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; font-weight: 500; }
  .sidebar-meta { display: block; margin-top: 4px; color: var(--ink-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sidebar-running { color: var(--sage); }
  .sidebar-more { grid-column: 3; grid-row: 1; align-self: start; }
  .sidebar-drag { grid-column: 1; grid-row: 2; width: 24px; min-width: 24px; height: 40px; padding: 0; cursor: grab; }
  .sidebar-time { grid-column: 2; grid-row: 2; align-self: center; min-width: 0; }
  .sidebar-play { grid-column: 3; grid-row: 2; color: var(--sage); }
  .sidebar-empty { display: grid; justify-items: center; gap: 16px; padding: 40px 8px; color: var(--ink-secondary); }
  .work-empty { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: center; align-items: center; gap: 16px; color: var(--ink-secondary); }
  @media (max-width: 1000px) {
    .daily-shell { grid-template-columns: 64px minmax(0, 1fr); }
    .daily-header { padding: 0 20px; }
    .daily-header-actions { gap: 12px; }
    .focus-workspace.with-sidebar { grid-template-columns: 280px minmax(0, 1fr); }
    .focus-primary { padding: 12px; }
    .focus-footer { margin-right: 16px; margin-left: 16px; flex-wrap: wrap; gap: 0; padding: 4px 0; }
    .with-sidebar .work-sound span { display: none; }
  }

</style>
