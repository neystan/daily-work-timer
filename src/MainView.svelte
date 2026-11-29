<!-- 已确认主界面：左侧任务栏、居中机械翻页、单一计时视图；沿用Rust唯一业务状态。 -->
<script lang="ts">
  import { onMount, onDestroy, tick, untrack, setContext } from 'svelte';
  import { invoke, isTauri } from '@tauri-apps/api/core';
  import { Clock3, History, Settings, Plus, PanelTop, Sun, Moon, Check, X, ChevronLeft, ChevronRight, Maximize2, Minimize2 } from '@lucide/svelte';
  import Button from './components/Button.svelte';
  import TaskList from './components/TaskList.svelte';
  import FocusTimer from './components/FocusTimer.svelte';
  import BrandMark from './components/BrandMark.svelte';
  import TodayDuration from './components/TodayDuration.svelte';
  import type { TaskEditorSession, HistoryViewSession } from './lib/editor-session';
  import { captureFocus, restoreFocus } from './lib/main-view-session';
  import { resolveFocusTask } from './lib/focus-task';
  import type { MainViewSession } from './lib/main-view-session';
  import { preview, preferences, previewElapsed, businessPending, businessMetadata, nativeBusinessMode, setHistoryVisible } from './lib/preview-store';
  import { businessError } from './lib/native-business';
  import { createSurfaceClock, SURFACE_ELAPSED } from './lib/display-clock';
  import { openTimerWindow, setNativePinned, beginNativeMotion, stepNativeMotion, finishNativeMotion } from './lib/native';
  import { createMorphCover, driveNativeMotion, predictMotionRect, virtualViewport, scheduleWindowMotion, waitForSurfaceLayout } from './lib/surface-morph';
  import { holdWebviewSize } from './lib/widget-window';

  /** 等待若干帧，让 WebView 尺寸变化先传到页面视口。 */
  function nextFrames(count: number): Promise<void> {
    return new Promise((resolve) => { const step = () => (--count <= 0 ? resolve() : requestAnimationFrame(step)); requestAnimationFrame(step); });
  }
  import { calendarDay } from './lib/calendar-clock';
  import { appearance } from './lib/appearance';
  import type { AppearanceTheme } from './lib/appearance';
  import { formatHeaderDateTime, timeZoneLabel, resolveTimeZone } from './lib/time-zone';
  import type { Task, TaskDraft, ManualRecordDraft } from './lib/types';
  import { animateTimerLayout, captureTimerLayout, animateTimerChrome, captureTimerChrome, createImmersiveQueue } from './lib/immersive-mode';

  let { session = null, visible = true, preparing = false }: { session?: MainViewSession | null; visible?: boolean; preparing?: boolean } = $props();
  const surfaceClock = createSurfaceClock(previewElapsed);
  setContext(SURFACE_ELAPSED, surfaceClock.elapsed);
  $effect(() => {
    surfaceClock.setActive(visible || preparing);
    return () => surfaceClock.setActive(false);
  });
  const initial = untrack(() => session);
  let screen = $state<MainViewSession['screen']>(initial?.screen ?? 'focus');
  let sidebarOpen = $state(initial?.sidebarOpen ?? false);
  let sidebarRendered = $state(initial?.sidebarOpen ?? false);
  let sidebarRevision = 0;
  let immersive = $state(initial?.immersive ?? false);
  let immersiveMoving = $state(false);
  let immersiveToggle = $state<HTMLButtonElement>();
  let immersionRevision = 0;
  let nativeImmersionBusy = false;
  let alive = true;
  let nextImmersion: boolean | null = null;
  let layoutAnimation: Animation | null = null;
  let sidebarAnimation: Animation | null = null;
  let sidebarPanel = $state<HTMLElement>();
  const immersiveQueue = createImmersiveQueue(async (enabled) => isTauri() ? invoke<boolean>('native_set_immersive', { enabled }) : enabled);
  onDestroy(() => { alive = false; immersiveQueue.dispose(); layoutAnimation?.cancel(); sidebarAnimation?.cancel(); });
  $effect(() => {
    if (!visible || !isTauri()) return;
    const desired = untrack(() => immersive);
    // 主界面返回或开发热更新后同步原生全屏，隐藏的小窗不发起此操作。
    void immersiveQueue.request(desired).catch((error) => notify(businessError(error, '沉浸模式未能恢复，请重试。'), true));
  });
  let sidebarToggle = $state<HTMLButtonElement>();
  let taskScroll = $state<HTMLDivElement>();
  let filter = $state<'all' | 'pending' | 'completed'>(initial?.filter ?? 'all');
  let editingTask = $state<Task | null>(untrack(() => $preview.tasks.find((task) => task.id === initial?.editingTaskId) ?? null));
  let editorOpen = $state(initial?.editorOpen ?? false);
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
      screen, filter, sidebarOpen, immersive, sidebarScroll: taskScroll?.scrollTop ?? 0, editingTaskId: editingTask?.id ?? null, editorOpen,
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

  // 外观在主区直接切换，独立保存失败时提示，保留当前会话的选择。
  function changeAppearance(theme: AppearanceTheme) {
    if (!appearance.setTheme(theme)) notify('外观已切换，暂未保存。请重试。', true);
  }

  // 右上角用单个按钮切换两种已保存的外观，不改变业务偏好。
  function toggleAppearance(): void { changeAppearance($appearance === 'dark' ? 'light' : 'dark'); }

  // 通过同一计时面完成沉浸切换；原生请求串行，快速反向点击以最后一次为准。
  async function setImmersive(enabled: boolean): Promise<void> {
    if (!visible || enabled && !focusTask) return;
    if (isTauri()) { await morphImmersive(enabled); return; }
    const request = ++immersionRevision;
    const previous = immersive;
    const before = captureTimerLayout(mainSurface?.querySelector('.focus-timer-face'));
    const chrome = captureTimerChrome(mainSurface);
    immersiveMoving = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (enabled) navigate('focus');
    immersive = enabled;
    await tick();
    if (request !== immersionRevision || !visible) return;
    layoutAnimation = animateTimerLayout(mainSurface.querySelector('.focus-timer-face'), before);
    const currentAnimation = layoutAnimation;
    if (currentAnimation) void currentAnimation.finished.catch(() => {}).finally(() => {
      if (layoutAnimation === currentAnimation) immersiveMoving = false;
    });
    else immersiveMoving = false;
    animateTimerChrome(chrome, enabled);
    try {
      const actual = await immersiveQueue.request(enabled);
      if (request !== immersionRevision || !visible) return;
      if (actual !== enabled) immersive = actual;
    } catch (error) {
      if (request !== immersionRevision) return;
      immersive = previous;
      notify(businessError(error, '沉浸模式未能切换，请重试。'), true);
    }
    if (request === immersionRevision) { await tick(); immersiveToggle?.focus({ preventScroll: true }); }
  }

  /** 窗口边界和计时画面共用进度，抵达终点才提交系统全屏，快速反向保留最后意图。 */
  async function morphImmersive(enabled: boolean): Promise<void> {
    if (nativeImmersionBusy) { nextImmersion = enabled; return; }
    if (enabled === immersive) return;
    nativeImmersionBusy = true;
    try { await scheduleWindowMotion(() => animateNativeImmersion(enabled)); }
    finally {
      nativeImmersionBusy = false;
      const next = nextImmersion; nextImmersion = null;
      if (next !== null && next !== immersive && visible) void morphImmersive(next);
    }
  }

  /** 排队结束后重新确认可见性，隐藏的小窗不会接到旧沉浸请求。 */
  async function animateNativeImmersion(enabled: boolean): Promise<void> {
    if (!alive || !visible || enabled === immersive) return;
    const previous = immersive;
    const cover = createMorphCover(mainSurface);
    let restoreViewport: (() => void) | undefined;
    let token: number | undefined;
    let held = false;
    try {
      const plan = await beginNativeMotion(enabled ? 'immersive' : 'windowed');
      token = plan.token;
      layoutAnimation?.cancel();
      sidebarAnimation?.cancel();
      if (enabled) navigate('focus');
      restoreViewport = virtualViewport(mainSurface, plan.to.width / plan.scaleFactor, plan.to.height / plan.scaleFactor);
      immersive = enabled;
      await tick();
      await waitForSurfaceLayout();
      cover.target(mainSurface);
      // 画布接管且真实界面冻结后，WebView 固定为两端较大的尺寸并贴住左上角：逐帧只移动窗口，不再重排网页。
      held = true;
      await holdWebviewSize({ width: Math.max(plan.from.width, plan.to.width) / plan.scaleFactor, height: Math.max(plan.from.height, plan.to.height) / plan.scaleFactor });
      // 先按这一步的目标位置绘制再移动窗口：画面与窗口原点在同一次合成中更新，时钟不随旧原点回跳。
      await driveNativeMotion((progress) => stepNativeMotion(plan.token, progress), (progress, actual) => cover.paint(plan, progress, actual), undefined, undefined, () => alive && visible, (progress) => predictMotionRect(plan.from, plan.to, progress));
      cover.thaw();
      const result = await finishNativeMotion(plan.token);
      if (!result) throw new Error('沉浸模式已由其他窗口操作接管。');
      token = undefined;
      // 窗口已到终点，WebView 收回客户区尺寸（左上角不动，画面不位移），等视口更新后再撤画布。
      if (held) {
        held = false;
        await holdWebviewSize(null);
        await nextFrames(2);
      }
      immersive = result.immersive;
    } catch (error) {
      if (held) { held = false; await holdWebviewSize(null).catch(() => {}); }
      if (token !== undefined) await finishNativeMotion(token, true).catch(() => null);
      immersive = previous;
      notify(businessError(error, '沉浸模式未能切换，请重试。'), true);
    } finally {
      restoreViewport?.();
      await tick();
      // 真实界面回到正常视口后的头一两帧可能带临时滚动条或尚未落定的布局；画布多盖两帧再撤。
      await nextFrames(2);
      cover.dispose();
      immersiveToggle?.focus({ preventScroll: true });
    }
  }

  // 侧栏在有限动画结束后才隐藏，关闭立即禁用交互，展开保留原来的滚动位置。
  async function setSidebar(opening: boolean): Promise<void> {
    const request = ++sidebarRevision;
    const before = captureTimerLayout(mainSurface?.querySelector('.focus-timer-face'));
    const oldPanel = sidebarPanel?.getBoundingClientRect();
    sidebarAnimation?.cancel();
    sidebarOpen = opening;
    if (opening) sidebarRendered = true;
    await tick();
    if (request !== sidebarRevision || !visible) return;
    layoutAnimation = animateTimerLayout(mainSurface.querySelector('.focus-timer-face'), before);
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches && sidebarPanel && oldPanel) {
      sidebarAnimation = sidebarPanel.animate(opening ? [
        { clipPath: 'inset(0 100% 0 0)', opacity: .45 },
        { clipPath: 'inset(0 0 0 0)', opacity: 1 },
      ] : [{ opacity: 1 }, { opacity: 0, transform: 'translateX(-12px)' }], { duration: opening ? 220 : 140, easing: 'cubic-bezier(.16,1,.3,1)' });
      try { await sidebarAnimation.finished; } catch { return; }
    }
    if (request === sidebarRevision) sidebarRendered = opening;
  }

  // 按当前展开意图反向切换，快速重复点击取消旧动画。
  function toggleSidebar(): void { void setSidebar(!sidebarOpen); }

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

  // 查看卡片仅选择主区任务，已运行的任务和计时记录保持原样。
  async function selectSidebarTask(task: Task) {
    await runAction(async () => { await preview.select(task.id); screen = 'focus'; });
  }

  // 勾选与主完成按钮共用补时逻辑；取消只去掉标记，不扣回累计时间。
  async function completeSidebarTask(task: Task) {
    await runAction(() => task.completed ? preview.complete(task.id) : preview.finish(task.id));
  }

  // 开始成功后收起任务栏，并将焦点留在主暂停按钮；不改变业务计时。
  async function afterStarted() {
    screen = 'focus';
    if (sidebarOpen) void setSidebar(false);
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
    if (!visible || event.key !== 'Escape' || event.defaultPrevented || mainSurface?.querySelector('dialog[open]') || document.querySelector('[role="menu"]')) return;
    if (immersive) { event.preventDefault(); void setImmersive(false); return; }
    if (screen !== 'focus' || !sidebarOpen) return;
    event.preventDefault();
    toggleSidebar();
    sidebarToggle?.focus({ preventScroll: true });
  }

</script>

<svelte:head><title>时迹</title></svelte:head>
<svelte:window onkeydown={handleSidebarEscape} />

<div bind:this={mainSurface} class="main-view">
  <div class="app-shell daily-shell" class:immersive class:immersive-moving={immersiveMoving}>
    <header class="daily-header">
      <button class="daily-brand" inert={immersive} aria-hidden={immersive} onclick={() => navigate('focus')} aria-label="时迹，返回计时"><BrandMark /><span>时迹</span></button>
      <div class="daily-header-actions">
        <button class="text-button theme-toggle" type="button" inert={immersive} aria-hidden={immersive} onclick={toggleAppearance} aria-pressed={$appearance === 'dark'} aria-label={$appearance === 'dark' ? '切换为浅色' : '切换为深色'} title={$appearance === 'dark' ? '切换为浅色' : '切换为深色'}>{#if $appearance === 'dark'}<Moon size={16} /><span>深色</span>{:else}<Sun size={16} /><span>浅色</span>{/if}</button>
        <button class="text-button widget-toggle" inert={immersive} aria-hidden={immersive} onclick={openWidget}><PanelTop size={16} /><span>桌面小窗</span></button>
        <button bind:this={immersiveToggle} class="text-button immersive-toggle" type="button" aria-pressed={immersive} aria-label={immersive ? '退出沉浸模式' : '进入沉浸模式'} title={immersive ? '退出沉浸模式（Esc）' : '沉浸模式'} onclick={() => setImmersive(!immersive)} disabled={!immersive && !focusTask}>{#if immersive}<Minimize2 size={18} />{:else}<Maximize2 size={16} /><span>沉浸模式</span>{/if}</button>
      </div>
    </header>

    <nav class="daily-nav" aria-label="主导航" inert={immersive} aria-hidden={immersive}>
      <button aria-current={screen === 'focus' ? 'page' : undefined} onclick={() => navigate('focus')} title="计时"><Clock3 size={21} strokeWidth={1.7} /><span>计时</span></button>
      <button aria-current={screen === 'history' ? 'page' : undefined} onclick={() => navigate('history')} title="记录"><History size={21} strokeWidth={1.7} /><span>记录</span></button>
      <button class="nav-settings" aria-current={screen === 'settings' ? 'page' : undefined} onclick={() => navigate('settings')} title="设置"><Settings size={21} strokeWidth={1.7} /><span>设置</span></button>
    </nav>

    <main class="daily-content" class:focus-content={screen === 'focus'}>
      {#if screen === 'focus'}
        <h1 class="sr-only">当前任务计时</h1>
        <div class="focus-workspace" class:with-sidebar={sidebarOpen}>
          <aside bind:this={sidebarPanel} class="task-sidebar" class:sidebar-collapsed={!sidebarRendered} aria-label="任务" inert={immersive} aria-hidden={immersive}>
            <div class="sidebar-heading"><button bind:this={sidebarToggle} class="sidebar-toggle" aria-expanded={sidebarOpen} aria-controls="task-sidebar-content" onclick={toggleSidebar}>{#if sidebarOpen}<ChevronLeft size={16} />{:else}<ChevronRight size={16} />{/if}<span>任务</span><span class="sidebar-count">{$preview.tasks.length}</span></button></div>
            <div bind:this={taskScroll} id="task-sidebar-content" class="sidebar-scroll" hidden={!sidebarRendered} inert={!sidebarOpen || immersive}>
              <div class="sidebar-toolbar">
                <div class="sidebar-filters" role="group" aria-label="任务筛选">
                  <button aria-pressed={filter === 'all'} onclick={() => filter = 'all'}>全部<span>{$preview.tasks.length}</span></button>
                  <button aria-pressed={filter === 'pending'} onclick={() => filter = 'pending'}>未完成<span>{$preview.tasks.length - completedCount}</span></button>
                  <button aria-pressed={filter === 'completed'} onclick={() => filter = 'completed'}>已完成<span>{completedCount}</span></button>
                </div>
                <Button variant="primary" onclick={() => editTask(null)} disabled={pending}><Plus size={16} />新建任务</Button>
              </div>

              {#if visibleTasks.length}
                <TaskList tasks={visibleTasks} currentTaskId={focusTask?.id ?? null} activeTaskId={$preview.activeTaskId} isRunning={$preview.isRunning} {pending} visible={visible && sidebarOpen && !immersive}
                  onselect={selectSidebarTask} ontoggle={toggleSidebarTask} oncomplete={completeSidebarTask} onedit={editTask}
                  ondelete={(task) => removal = { type: 'task', id: task.id, title: task.title }} onreorder={(source, target) => runAction(() => preview.reorder(source, target))} />
              {:else}
                <div class="sidebar-empty"><p>{!$preview.tasks.length ? '暂无任务' : filter === 'completed' ? '暂无已完成任务' : '暂无未完成任务'}</p>{#if filter !== 'all'}<Button variant="ghost" onclick={() => filter = 'all'}>查看全部</Button>{/if}</div>
              {/if}
            </div>
          </aside>

          <div class="focus-primary">
            {#if focusTask}
              <FocusTimer task={focusTask} visible={visible && screen === 'focus'} {immersive} onstarted={afterStarted} />
            {:else}
              <section class="work-empty"><p>暂无任务</p><Button variant="primary" onclick={() => editTask(null)}><Plus size={16} />新建任务</Button></section>
            {/if}
          </div>
        </div>
      {:else if screen === 'history'}
        {#await import('./components/HistoryView.svelte') then { default: HistoryView }}
          <HistoryView {visible} timeZone={$preferences.timeZone} loaded={$businessMetadata.historyLoaded} bind:this={historyView} session={historySession} tasks={$preview.tasks} records={$preview.records} blockedRecordId={$preview.isRunning ? $preview.activeRecordId : null} onsave={onSaveRecord} ondelete={askRemoveRecord} />
        {/await}
      {:else}
        {#await import('./components/SettingsView.svelte') then { default: SettingsView }}
          <SettingsView {pending} timeZone={$preferences.timeZone} dataFile={$businessMetadata.dataFile} nativeMode={nativeBusinessMode} soundEnabled={$preferences.soundEnabled} onsoundchange={(value) => runAction(() => preview.setPreferences({ soundEnabled: value }))} ontimezonechange={(value) => runAction(async () => { await preview.setPreferences({ timeZone: value }); notify('时区已更新'); })} onexport={exportData} onimport={chooseImport} />
        {/await}
      {/if}
    </main>
    <footer class="focus-footer" class:with-sidebar={screen === 'focus' && sidebarOpen} inert={immersive} aria-hidden={immersive}>
      {#if screen === 'focus'}<div class="focus-total"><span>今日累计</span><strong><TodayDuration /></strong></div>{/if}
      <time class="footer-date" title={timeZoneLabel(resolveTimeZone($preferences.timeZone))}>{dateText}</time>
    </footer>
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

{#if toast && (!immersive || toastError)}<div class="toast" role="status">{#if toastError}<X size={16} />{:else}<Check size={16} />{/if}{toast}</div>{/if}
</div>

<style>
  .main-view { container-type: inline-size; container-name: main-window; }
  .daily-shell { height: var(--main-surface-height, 100dvh); min-height: 640px; min-width: 760px; width: 100%; max-width: none; margin: 0; border: 0; border-radius: 0; display: grid; grid-template-columns: 72px minmax(0, 1fr); grid-template-rows: 64px minmax(0, 1fr) 56px; overflow: hidden; background: var(--page); }
  .daily-header { grid-column: 1 / -1; display: flex; align-items: center; padding: 0 24px; border-bottom: 1px solid var(--rule); }
  .daily-brand { display: inline-flex; align-items: center; gap: 12px; min-height: 44px; padding: 0; white-space: nowrap; font-size: 17px; font-weight: 600; }
  .daily-nav { grid-column: 1; grid-row: 2 / 4; min-width: 0; overflow: hidden; display: flex; flex-direction: column; align-items: stretch; gap: 8px; padding: 16px 8px 12px; border-right: 1px solid var(--rule); }
  .daily-nav button { min-height: 64px; display: inline-flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; padding: 8px 4px; color: var(--ink-secondary); border-radius: var(--radius-control); font-size: 12px; }
  .daily-nav button:hover { color: var(--ink); background: var(--field); }
  .daily-nav button[aria-current='page'] { color: var(--accent); background: var(--selected); font-weight: 600; }
  .daily-nav .nav-settings { margin-top: auto; }
  .daily-header-actions { margin-left: auto; display: flex; align-items: center; gap: 20px; white-space: nowrap; }
  .daily-header-actions > button { min-height: 40px; padding: 6px 8px; color: var(--ink-secondary); border-radius: var(--radius-control); }
  .daily-header-actions > button:hover { color: var(--ink); background: var(--hover); }
  .footer-date { margin-left: auto; color: var(--ink-secondary); font-size: 13px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .daily-content { grid-column: 2; grid-row: 2; min-width: 0; min-height: 0; overflow: auto; padding: 32px; }
  .focus-content { padding: 0; overflow: hidden; }
  /* 计时面缩回普通布局前保留可见边界，避免顶底圆弧先被主区裁切。 */
  .immersive-moving .focus-content { overflow: visible; }
  .immersive-moving .focus-primary { position: relative; z-index: 8; }
  .focus-workspace { --sidebar-width: 300px; position: relative; height: 100%; display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); }
  .focus-primary { grid-column: 1; grid-row: 1; min-width: 0; min-height: 0; display: flex; padding: 12px 24px; }
  /* 宽屏空间足够时不挪动；圆环会被侧栏挡住时，只让出需要的宽度。 */
  .with-sidebar .focus-primary { margin-left: clamp(0px, calc(var(--sidebar-width) + var(--sidebar-width) + var(--main-surface-height, 100dvh) - 144px - 100%), var(--sidebar-width)); }
  .focus-footer { --sidebar-width: 300px; grid-column: 2; grid-row: 3; display: flex; justify-content: space-between; align-items: center; gap: 16px; min-width: 0; min-height: 56px; margin: 0 24px; border-top: 1px solid var(--rule); transition: margin-left 220ms cubic-bezier(.16,1,.3,1); }
  .focus-footer.with-sidebar { margin-left: calc(var(--sidebar-width) + 24px); }
  .focus-total { display: flex; align-items: baseline; gap: 12px; color: var(--ink-secondary); white-space: nowrap; }
  .focus-total strong { color: var(--ink); font-weight: 500; font-variant-numeric: tabular-nums; }
  .task-sidebar { position: absolute; z-index: 4; inset: 0 auto 0 0; width: var(--sidebar-width); min-height: 0; display: flex; flex-direction: column; border-right: 1px solid var(--rule); background: var(--page); box-shadow: var(--shadow-float); }
  .sidebar-heading { min-height: 64px; padding: 0 20px; display: flex; align-items: center; flex-shrink: 0; }
  .sidebar-toggle { display: inline-flex; align-items: center; gap: 8px; min-height: 44px; padding: 0; white-space: nowrap; }
  .sidebar-toggle:hover { color: var(--sage); }
  .sidebar-count { color: var(--ink-secondary); font-variant-numeric: tabular-nums; }
  .sidebar-collapsed { inset: 12px auto auto 20px; width: max-content; border: 0; background: transparent; box-shadow: none; }
  .sidebar-collapsed .sidebar-heading { padding: 0; }
  .sidebar-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 0 16px 16px; }
  .sidebar-scroll[hidden] { display: none; }
  .sidebar-toolbar { display: flex; flex-direction: column; gap: 8px; margin-bottom: 8px; }
  .sidebar-filters { display: flex; }
  .sidebar-filters button { flex: 1; min-height: 40px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 0 8px; color: var(--ink-secondary); border-radius: var(--radius-control); }
  .sidebar-filters button span { font-size: 13px; font-weight: 400; font-variant-numeric: tabular-nums; }
  .sidebar-filters button[aria-pressed='true'] { background: var(--field); color: var(--ink); font-weight: 600; }
  .sidebar-filters button:hover { background: var(--field); }
  .sidebar-empty { display: grid; justify-items: center; gap: 16px; padding: 40px 8px; color: var(--ink-secondary); }
  .work-empty { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: center; align-items: center; gap: 16px; color: var(--ink-secondary); }
  .daily-shell.immersive { min-height: 0; min-width: 0; grid-template-columns: 0 minmax(0, 1fr); grid-template-rows: 0 minmax(0, 1fr) 0; }
  .immersive .daily-header { padding: 0; border: 0; pointer-events: none; }
  .immersive .daily-brand, .immersive .theme-toggle, .immersive .widget-toggle,
  .immersive .daily-nav, .immersive .task-sidebar, .immersive .focus-footer { visibility: hidden; opacity: 0; pointer-events: none; }
  .immersive .daily-content { padding: 0; }
  .immersive .focus-primary { margin-left: 0; padding: 4px; }
  .immersive .focus-footer { min-height: 0; border: 0; }
  .immersive .immersive-toggle { position: fixed; z-index: 12; top: 12px; right: 14px; min-width: 40px; min-height: 40px; padding: 10px; pointer-events: auto; opacity: .55; background: transparent; transition: opacity 120ms ease-out, background 120ms ease-out; }
  .immersive .immersive-toggle:hover, .immersive .immersive-toggle:focus-visible { opacity: 1; background: var(--hover); }
  @container main-window (max-width: 1000px) {
    .daily-shell { grid-template-columns: 64px minmax(0, 1fr); }
    .daily-header { padding: 0 20px; }
    .daily-header-actions { gap: 12px; }
    .focus-workspace, .focus-footer { --sidebar-width: 280px; }
    .focus-primary { padding: 12px; }
    .focus-footer { margin-right: 16px; margin-left: 16px; flex-wrap: wrap; gap: 0; padding: 4px 0; }
    .focus-footer.with-sidebar { margin-left: calc(var(--sidebar-width) + 16px); }
  }

  @media (prefers-reduced-motion: reduce) { .immersive .immersive-toggle, .focus-footer { transition: none; } }

</style>
