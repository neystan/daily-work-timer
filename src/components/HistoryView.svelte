<!-- Intent: 对照每天与每项任务的投入；Hierarchy: 账页记录为主体、时长右对齐、汇总退后；Palette: 纸白石墨苔绿；Depth: 表面与页线；Surfaces: 近白账页、弹窗轻浮层；Typography: 18/14/12、数字等宽；Spacing: 4px 网格、24px 分区、44px 控件。 -->
<script lang="ts">
  import { tick, untrack, getContext } from 'svelte';
  import type { Readable } from 'svelte/store';
  import { Pencil, Plus, Trash2, X } from '@lucide/svelte';
  import Button from './Button.svelte';
  import StatisticsDashboard from './StatisticsDashboard.svelte';
  import { formatRecordDuration as formatDuration } from '../lib/record-duration';
  import { calendarDateLabel, dateTimeInput, inputInstant, zonedDateTime } from '../lib/time-zone';
  import type { ManualRecordDraft, StudyRecord, Task } from '../lib/types';
  import { businessError } from '../lib/native-business';
  import { historyRows, projectRunningHistory } from '../lib/history-projection';
  import { previewElapsed, businessMetadata } from '../lib/preview-store';
  import { SURFACE_ELAPSED } from '../lib/display-clock';
  import type { HistoryRow } from '../lib/history-projection';
  import type { HistoryViewSession } from '../lib/editor-session';

  let { tasks, records, timeZone = 'system', visible = true, loaded = true, blockedRecordId = null, session = null, onsave, ondelete }: {
    tasks: Task[];
    timeZone?: string;
    visible?: boolean;
    loaded?: boolean;
    records: StudyRecord[];
    blockedRecordId?: string | null;
    session?: HistoryViewSession | null;
    onsave: (draft: ManualRecordDraft, id?: string) => void | Promise<void>;
    ondelete: (id: string) => void;
  } = $props();

  type GroupMode = 'date' | 'task' | 'all';
  const initialSession = untrack(() => session);
  let mode = $state<GroupMode>(initialSession?.mode ?? 'date');
  let selectedDate = $state(initialSession?.selectedDate ?? '');
  let selectedTask = $state(initialSession?.selectedTask ?? '');
  let dialog = $state<HTMLDialogElement>();
  let editorOpen = $state(initialSession?.editorOpen ?? false);
  let editingId = $state<string | undefined>(initialSession?.editingId);
  let manualTaskId = $state(initialSession?.manualTaskId ?? '');
  let startedAt = $state(initialSession?.startedAt ?? '');
  let durationMinutes = $state(initialSession?.durationMinutes ?? '30');
  let errors = $state<Record<string, string>>({ ...initialSession?.errors });
  let saving = $state(false);
  let statistics = $state<StatisticsDashboard>();
  let detailsOpen = $state(initialSession?.statistics?.detailsOpen ?? false);
  let rangeFrom = $state('');
  let rangeTo = $state('');
  const surfaceElapsed = getContext<Readable<number> | undefined>(SURFACE_ELAPSED) ?? previewElapsed;
  const projectedRecords = $derived(projectRunningHistory(records, blockedRecordId, $businessMetadata.updatedAt, $surfaceElapsed, timeZone));

  // 保存图表与记录编辑会话，小窗返回时不丢失范围和草稿。
  export function snapshot(): HistoryViewSession {
    return {
      statistics: statistics ? { ...statistics.snapshot(), detailsOpen } : initialSession?.statistics,
      mode, selectedDate, selectedTask, editorOpen, editingId, manualTaskId,
      startedAt, durationMinutes, errors: { ...errors },
    };
  }

  const modes: { id: GroupMode; label: string }[] = [{ id: 'date', label: '按日期' }, { id: 'task', label: '按任务' }, { id: 'all', label: '全部记录' }];
  const rangedDateRows = $derived(historyRows(projectedRecords, { mode: 'date', selectedDate: '', selectedTask: '' }, timeZone).filter((row) => (!rangeFrom || row.groupDate! >= rangeFrom) && (!rangeTo || row.groupDate! <= rangeTo)));
  let dates = $derived([...new Set(rangedDateRows.map((row) => row.groupDate!))].sort().reverse());
  let taskOptions = $derived.by(() => {
    const options = tasks.map((task) => ({ id: task.id, title: task.title }));
    const known = new Set(options.map((option) => option.id));
    for (const record of records) {
      if (!known.has(record.taskId)) { options.push({ id: record.taskId, title: '已移除的任务' }); known.add(record.taskId); }
    }
    return options;
  });
  let filteredRows = $derived.by(() => {
    const rows = rangedDateRows.filter((row) => (!selectedDate || row.groupDate === selectedDate) && (!selectedTask || row.record.taskId === selectedTask));
    if (mode === 'date' || selectedDate) return rows;
    const joined = new Map<string, HistoryRow>();
    for (const row of rows) {
      const before = joined.get(row.record.id);
      joined.set(row.record.id, before ? { ...before, displaySeconds: before.displaySeconds + row.displaySeconds } : { ...row, groupDate: undefined });
    }
    return [...joined.values()];
  });
  let recordCount = $derived(new Set(filteredRows.map((row) => row.record.id)).size);
  let totalSeconds = $derived(filteredRows.reduce((sum, row) => sum + row.displaySeconds, 0));
  let groups = $derived.by(() => {
    const result = new Map<string, HistoryRow[]>();
    for (const row of filteredRows) {
      const key = mode === 'date' ? row.groupDate! : mode === 'task' ? row.record.taskId : 'all';
      const group = result.get(key) ?? [];
      group.push(row); result.set(key, group);
    }
    return [...result.entries()];
  });

  $effect(() => {
    if (!visible || !loaded) return;
    if (selectedDate && !dates.includes(selectedDate)) selectedDate = '';
    if (selectedTask && !taskOptions.some((task) => task.id === selectedTask)) selectedTask = '';
  });

  $effect(() => {
    if (!dialog) return;
    if (editorOpen && visible && !dialog.open) {
      dialog.showModal();
      dialog.querySelector<HTMLSelectElement>('#record-task')?.focus();
    }
    else if ((!editorOpen || !visible) && dialog.open) dialog.close();
  });

  function taskTitle(id: string) { return tasks.find((task) => task.id === id)?.title ?? '已移除的任务'; }
  function dateLabel(date: string) {
    return calendarDateLabel(date);
  }
  function openEditor(record?: StudyRecord) {
    editingId = record?.id;
    manualTaskId = record?.taskId ?? (tasks.some((task) => task.id === selectedTask) ? selectedTask : tasks[0]?.id ?? '');
    startedAt = dateTimeInput(record?.startedAt ?? Date.now(), timeZone);
    durationMinutes = record ? String(Math.round(record.durationSeconds / 60 * 100) / 100) : '30';
    errors = {};
    editorOpen = true;
  }
  function closeEditor() { if (!saving) editorOpen = false; }
  function cancelEditor(event: Event) { event.preventDefault(); closeEditor(); }
  async function saveRecord(event: SubmitEvent) {
    event.preventDefault();
    if (saving) return;
    const nextErrors: Record<string, string> = {};
    if (editingId && editingId === blockedRecordId) nextErrors.durationMinutes = '请先暂停当前计时，再修改这条记录。';
    if (!tasks.some((task) => task.id === manualTaskId)) nextErrors.taskId = '请选择一个现有任务。';
    const original = records.find((record) => record.id === editingId)?.startedAt;
    const exactStartedAt = inputInstant(startedAt, timeZone, original);
    if (!exactStartedAt) nextErrors.startedAt = '请选择有效的开始时间；夏令时跳过的时间无法使用。';
    if (!durationMinutes.trim() || !Number.isFinite(Number(durationMinutes)) || Math.round(Number(durationMinutes) * 60) < 1 || !Number.isSafeInteger(Math.round(Number(durationMinutes) * 60))) nextErrors.durationMinutes = '请填写有效分钟数，实际用时需至少 1 秒。';
    errors = nextErrors;
    if (Object.keys(nextErrors).length) {
      await tick();
      dialog?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    saving = true;
    try {
      await onsave({ taskId: manualTaskId, startedAt: exactStartedAt, durationMinutes: Number(durationMinutes) }, editingId);
      editorOpen = false;
    } catch (error) { errors = { ...errors, save: businessError(error) }; }
    finally { saving = false; }
  }
  function clearFilters() { selectedDate = ''; selectedTask = ''; }
</script>

<section class="history-view" aria-labelledby="history-title">
  <header class="view-header">
    <div><h1 id="history-title">学习统计</h1></div>
    <Button variant="primary" onclick={() => openEditor()} disabled={!tasks.length}><Plus size={18} strokeWidth={1.7} />补记时间</Button>
  </header>

  <StatisticsDashboard bind:this={statistics} records={projectedRecords} {tasks} {timeZone} {loaded} session={initialSession?.statistics} onrangechange={(from, to) => { rangeFrom = from; rangeTo = to; }} />

  <details class="record-details" bind:open={detailsOpen}>
  <summary>记录明细</summary>
  <div class="history-toolbar">
    <div class="view-switch" role="group" aria-label="记录排列方式">
      {#each modes as item}<button type="button" aria-pressed={mode === item.id} onclick={() => mode = item.id}>{item.label}</button>{/each}
    </div>
    <div class="filters">
      <label class="filter-label"><span>日期</span><select class="field" bind:value={selectedDate} aria-label="筛选日期"><option value="">全部日期</option>{#each dates as date}<option value={date}>{date}</option>{/each}</select></label>
      <label class="filter-label task-filter"><span>任务</span><select class="field" bind:value={selectedTask} aria-label="筛选任务"><option value="">全部任务</option>{#each taskOptions as task}<option value={task.id}>{task.title}</option>{/each}</select></label>
    </div>
  </div>

  <p class="history-summary" aria-live="polite"><span>{recordCount} 笔记录</span><span class="summary-separator" aria-hidden="true">·</span>总投入 <strong>{formatDuration(totalSeconds)}</strong>{#if selectedDate || selectedTask}<button class="text-button clear-filter" type="button" onclick={clearFilters}>清除筛选</button>{/if}</p>

  {#if !loaded}
    <p class="muted" role="status">正在读取历史记录…</p>
  {:else if filteredRows.length}
    <div class="history-ledger">
      {#each groups as [key, entries] (key)}
        <section class="record-group" aria-label={mode === 'date' ? dateLabel(key) : mode === 'task' ? taskTitle(key) : '全部记录'}>
          <div class="group-heading"><h2>{mode === 'date' ? dateLabel(key) : mode === 'task' ? taskTitle(key) : '全部记录'}</h2><span>{formatDuration(entries.reduce((sum, row) => sum + row.displaySeconds, 0))}</span></div>
          <div class="table-scroll">
            <table class="data-table records-table">
              <thead><tr><th scope="col">开始时间</th><th scope="col">任务</th><th scope="col" class="duration-column">投入时长</th><th scope="col" class="actions-column"><span class="visually-hidden">操作</span></th></tr></thead>
              <tbody>{#each entries as row (row.record.id)}
                {@const record = row.record}
                <tr>
                  <td class="timestamp"><time datetime={row.displayStartedAt}>{mode === 'date' ? zonedDateTime(row.displayStartedAt, timeZone).slice(11, 16) : `${zonedDateTime(row.displayStartedAt, timeZone).slice(5, 10)} ${zonedDateTime(row.displayStartedAt, timeZone).slice(11, 16)}`}</time></td>
                  <td><span class="record-task">{taskTitle(record.taskId)}</span><span class="record-source">{record.source === 'adjustment' ? '时长修正' : record.source === 'completion' ? '完成补时' : record.source === 'manual' ? '手动补记' : '计时记录'}</span></td>
                  <td class="duration-column"><span class="record-duration">{formatDuration(row.displaySeconds)}</span></td>
                  <td class="actions-column"><div class="row-actions">{#if record.source !== 'adjustment'}<Button variant="ghost" size="icon" aria-label={`编辑${taskTitle(record.taskId)}的记录`} disabled={record.id === blockedRecordId} title={record.id === blockedRecordId ? '请先暂停，再编辑当前记录' : '编辑记录'} onclick={() => openEditor(record)}><Pencil size={16} strokeWidth={1.7} /></Button>{/if}<Button variant="ghost" size="icon" aria-label={`删除${taskTitle(record.taskId)}的记录`} disabled={record.id === blockedRecordId} title={record.id === blockedRecordId ? '请先暂停，再删除当前记录' : '删除记录'} onclick={() => ondelete(record.id)}><Trash2 size={16} strokeWidth={1.7} /></Button></div></td>
                </tr>
              {/each}</tbody>
            </table>
          </div>
        </section>
      {/each}
    </div>
  {:else}
    <div class="empty-state history-empty">
      <p>暂无符合范围的记录</p>
      {#if selectedDate || selectedTask}<Button variant="secondary" onclick={clearFilters}>清除筛选</Button>{/if}
    </div>
  {/if}
  </details>
</section>

<dialog bind:this={dialog} data-requested-open={editorOpen} class="record-editor" aria-labelledby="record-editor-title" oncancel={cancelEditor}>
  <form onsubmit={saveRecord} novalidate aria-busy={saving}>
    <header class="editor-header"><div><h2 id="record-editor-title">{editingId ? '编辑记录' : '补记时间'}</h2></div><Button type="button" variant="ghost" size="icon" aria-label="关闭记录编辑器" disabled={saving} onclick={closeEditor}><X size={20} strokeWidth={1.7} /></Button></header>
    <div class="editor-fields" inert={saving}>
      {#if errors.save}<p class="field-error" role="alert">{errors.save}</p>{/if}
      <div class="field-group"><label class="field-label" for="record-task">所属任务</label><select class="field" id="record-task" bind:value={manualTaskId} required aria-invalid={!!errors.taskId} aria-describedby={errors.taskId ? 'record-task-error' : undefined}><option value="" disabled>请选择任务</option>{#if manualTaskId && !tasks.some((task) => task.id === manualTaskId)}<option value={manualTaskId} disabled>已移除的任务，请重新选择</option>{/if}{#each tasks as task}<option value={task.id}>{task.title}</option>{/each}</select>{#if errors.taskId}<p class="field-error" id="record-task-error">{errors.taskId}</p>{/if}</div>
      <div class="field-group"><label class="field-label" for="record-start">开始时间</label><input class="field" id="record-start" type="datetime-local" bind:value={startedAt} required aria-invalid={!!errors.startedAt} aria-describedby={errors.startedAt ? 'record-start-error' : undefined} />{#if errors.startedAt}<p class="field-error" id="record-start-error">{errors.startedAt}</p>{/if}</div>
      <div class="field-group"><label class="field-label" for="record-duration">实际用时 / 分钟</label><input class="field" id="record-duration" type="number" min="0.01" step="any" value={durationMinutes} oninput={(event) => durationMinutes = event.currentTarget.value} required aria-invalid={!!errors.durationMinutes} aria-describedby={errors.durationMinutes ? 'record-duration-error' : undefined} />{#if errors.durationMinutes}<p class="field-error" id="record-duration-error">{errors.durationMinutes}</p>{/if}</div>
    </div>
    <footer class="editor-footer"><Button type="button" variant="secondary" disabled={saving} onclick={closeEditor}>取消</Button><Button type="submit" variant="primary" disabled={saving}>{saving ? '正在保存…' : '保存记录'}</Button></footer>
  </form>
</dialog>

<style>
  .history-view { display: grid; gap: 24px; }
  .record-details { border-top: 1px solid var(--rule); padding-top: 20px; }
  .record-details > summary { width: max-content; color: var(--ink-secondary); cursor: pointer; margin-bottom: 20px; }
  .history-summary { margin: 20px 0; }
  .view-header { display: flex; justify-content: space-between; align-items: center; gap: 24px; }
  h1 { margin: 4px 0 8px; font-size: 28px; font-weight: 600; letter-spacing: -.03em; }
  .history-toolbar { display: flex; align-items: flex-end; justify-content: space-between; gap: 24px; flex-wrap: wrap; }
  .view-switch { display: flex; gap: 4px; padding: 4px; background: var(--field); border-radius: var(--radius-control); }
  .view-switch button { min-height: 44px; padding: 0 16px; border: 0; border-radius: 4px; color: var(--ink-secondary); background: transparent; font: inherit; font-size: 13px; cursor: pointer; }
  .view-switch button:hover { color: var(--ink); background: var(--page); }
  .view-switch button[aria-pressed="true"] { color: var(--sage); background: var(--paper); font-weight: 600; }
  .view-switch button:active { transform: scale(.98); }
  .view-switch button:focus-visible { outline: 2px solid var(--sage); outline-offset: 2px; }
  .filters { display: flex; align-items: center; gap: 12px; }
  .filter-label { display: flex; align-items: center; gap: 8px; color: var(--ink-secondary); font-size: 13px; }
  .filter-label .field { min-height: 44px; width: 156px; }
  .task-filter .field { width: 180px; }
  .history-summary { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px; margin: 0; color: var(--ink-secondary); font-size: 13px; }
  .history-summary strong { font-weight: 600; color: var(--ink); font-variant-numeric: tabular-nums; }
  .summary-separator { color: var(--ink-muted); }
  .clear-filter { margin-left: 8px; min-height: 44px; }
  .history-ledger { display: grid; gap: 28px; }
  .record-group { min-width: 0; }
  .group-heading { display: flex; justify-content: space-between; align-items: baseline; gap: 16px; padding: 0 16px 12px; }
  .group-heading h2 { margin: 0; font-size: 15px; font-weight: 600; }
  .group-heading > span { color: var(--ink-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  .table-scroll { overflow-x: auto; border-top: 1px solid var(--rule); }
  .records-table { width: 100%; border-collapse: collapse; }
  .records-table th { font-size: 12px; font-weight: 400; color: var(--ink-muted); padding: 12px 16px; text-align: left; }
  .records-table td { padding: 12px 16px; border-top: 1px solid var(--rule); height: 76px; }
  .records-table tbody tr:hover { background: var(--panel); }
  .timestamp { width: 140px; color: var(--ink-secondary); font-size: 13px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .record-task { display: block; min-width: 140px; font-size: 14px; font-weight: 500; }
  .record-source { display: block; margin-top: 4px; font-size: 12px; color: var(--ink-muted); }
  .records-table .duration-column { text-align: right; width: 160px; white-space: nowrap; }
  .record-duration { font-weight: 600; font-size: 14px; font-variant-numeric: tabular-nums; }
  .actions-column { width: 112px; }
  .row-actions { display: flex; justify-content: flex-end; gap: 4px; }
  .visually-hidden { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .history-empty { min-height: 140px; padding: 24px; }
  .history-empty p { color: var(--ink-muted); margin: 0 0 24px; font-size: 14px; }
  .record-editor { width: min(480px, calc(100vw - 32px)); max-height: calc(100dvh - 48px); padding: 0; border: 1px solid var(--rule); border-radius: var(--radius-panel); background: var(--paper); color: var(--ink); box-shadow: var(--shadow-float); }
  .record-editor::backdrop { background: var(--backdrop); }
  .editor-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; padding: 24px; border-bottom: 1px solid var(--rule); }
  .editor-header h2 { margin: 4px 0 0; font-size: 22px; font-weight: 600; }
  .editor-fields { display: grid; gap: 20px; padding: 24px; }
  .field-group { display: grid; gap: 8px; }
  .field-group .field { width: 100%; min-height: 44px; }
  .field-error { margin: 0; color: var(--danger); font-size: 12px; line-height: 1.5; }
  .field[aria-invalid="true"] { border-color: var(--danger); }
  .editor-footer { display: flex; justify-content: flex-end; gap: 8px; padding: 20px 24px; border-top: 1px solid var(--rule); background: var(--panel); }
  @container main-window (max-width: 720px) { .view-header { align-items: flex-start; } .history-toolbar { gap: 16px; } .filters { flex-wrap: wrap; } .filter-label { flex: 1; } .filter-label .field { flex: 1; min-width: 136px; width: 100%; } .records-table th, .records-table td { padding-left: 12px; padding-right: 12px; } }
  @container main-window (max-width: 440px) { .view-header { flex-wrap: wrap; gap: 16px; } .view-switch { width: 100%; } .view-switch button { flex: 1; padding: 0 12px; } .filters { width: 100%; } }
</style>
