/**
 * Browser-only interaction preview, to be replaced by Rust snapshots and events.
 * Task elapsed values are simple aggregates of the demonstration records. This
 * model does not implement calendar/custom-cycle resets, persistence, background
 * clocks, or production timer recovery. The checkbox mark remains independent;
 * the explicit finish action pauses and credits the missing target duration.
 */
import type { ManualRecordDraft, PreviewState, StudyRecord, Task, TaskDraft } from './types.ts';
import { MAX_ELAPSED_SECONDS } from './elapsed-input.ts';

const nonnegativeInteger = (value: number): number =>
  Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;

const newId = (prefix: string): string => `${prefix}-${crypto.randomUUID()}`;

function formatLocalDateTime(date: Date): string {
  const part = (value: number) => String(value).padStart(2, '0');
  return `${String(date.getFullYear()).padStart(4, '0')}-${part(date.getMonth() + 1)}-${part(date.getDate())}T${part(date.getHours())}:${part(date.getMinutes())}:${part(date.getSeconds())}`;
}

export function localDateTime(value: string): string {
  const local = localTimestamp(value);
  // Only an explicit offset permits ISO parsing; offset-free fields stay local.
  const timestamp = local ?? (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? new Date(value).getTime() : NaN);
  return Number.isFinite(timestamp) ? formatLocalDateTime(new Date(timestamp)) : value;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isCycle = (value: unknown): value is Task['cycle'] =>
  value === 'daily' || value === 'weekly' || value === 'custom' || value === 'total';

function importedTask(value: unknown): Task {
  if (!isObject(value) || !isText(value.id) || !isText(value.title) || !isCycle(value.cycle)
    || !isFiniteNumber(value.targetMinutes) || value.targetMinutes <= 0
    || !isFiniteNumber(value.elapsedSeconds) || value.elapsedSeconds < 0) {
    throw new Error('导入任务格式无效，请检查任务名称、周期和时长。');
  }
  return {
    id: value.id, title: value.title, cycle: value.cycle,
    targetMinutes: value.targetMinutes, elapsedSeconds: value.elapsedSeconds,
    note: typeof value.note === 'string' ? value.note : '',
    completed: typeof value.completed === 'boolean' ? value.completed : false,
    availability: value.availability === 'expired' || value.availability === 'scheduled' ? value.availability : 'active',
    customMinutes: isFiniteNumber(value.customMinutes) && value.customMinutes > 0 ? value.customMinutes : 60,
    validFrom: typeof value.validFrom === 'string' ? value.validFrom : '',
    validUntil: typeof value.validUntil === 'string' ? value.validUntil : '',
  };
}

function importedRecord(value: unknown): StudyRecord {
  if (!isObject(value) || !isText(value.id) || !isText(value.taskId) || !isText(value.startedAt)
    || !isFiniteNumber(value.durationSeconds) || (value.durationSeconds < 0 && value.source !== 'adjustment')
    || (value.source === 'adjustment' && (value.durationSeconds === 0 || Math.abs(value.durationSeconds as number) > MAX_ELAPSED_SECONDS))
    || (value.source !== 'timer' && value.source !== 'manual' && value.source !== 'completion' && value.source !== 'adjustment')) {
    throw new Error('导入记录格式无效，请检查任务、开始时间和时长。');
  }
  return {
    id: value.id, taskId: value.taskId, startedAt: value.startedAt,
    durationSeconds: value.durationSeconds, source: value.source,
  };
}

export function mergePreviewState(local: PreviewState, incoming: unknown): { state: PreviewState; addedTasks: number; addedRecords: number } {
  if (!isObject(incoming) || !Array.isArray(incoming.tasks) || !Array.isArray(incoming.records)) {
    throw new Error('导入数据格式无效，需要任务和学习记录列表。');
  }
  // Validate the entire batch before merging, so a bad element rejects all of it.
  const incomingTasks = incoming.tasks.map(importedTask);
  const incomingRecords = incoming.records.map(importedRecord);
  const localTaskIds = new Set(local.tasks.map((task) => task.id));
  const taskIds = new Set(localTaskIds);
  const recordIds = new Set(local.records.map((record) => record.id));
  const newTasks: Task[] = [];
  const newRecords: StudyRecord[] = [];
  const elapsedByLocalTask = new Map<string, number>();

  for (const task of incomingTasks) {
    if (taskIds.has(task.id)) continue;
    taskIds.add(task.id);
    newTasks.push(task);
  }
  for (const record of incomingRecords) {
    if (recordIds.has(record.id)) continue;
    recordIds.add(record.id);
    if (!taskIds.has(record.taskId)) continue;
    newRecords.push(record);
    if (localTaskIds.has(record.taskId)) {
      elapsedByLocalTask.set(record.taskId, (elapsedByLocalTask.get(record.taskId) ?? 0) + record.durationSeconds);
    }
  }
  const tasks = local.tasks.map((task) => {
    const added = elapsedByLocalTask.get(task.id) ?? 0;
    if (!Number.isFinite(task.elapsedSeconds + added)) throw new Error('导入记录的累计时长过大。');
    return added ? { ...task, elapsedSeconds: Math.max(0, task.elapsedSeconds + added) } : task;
  });
  return {
    state: { ...local, tasks: [...tasks, ...newTasks], records: [...local.records, ...newRecords] },
    addedTasks: newTasks.length, addedRecords: newRecords.length,
  };
}

function localTimestamp(value: string, endOfDateOnly = false): number | null {
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) {
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp) ? timestamp : null;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute, second, fraction] = match;
  // datetime-local contains local calendar fields, never a UTC date or offset.
  const timestamp = new Date(
    Number(year), Number(month) - 1, Number(day),
    Number(hour ?? 0), Number(minute ?? 0), Number(second ?? 0),
    Number((fraction ?? '').padEnd(3, '0')),
  );
  if (hour === undefined && endOfDateOnly) timestamp.setHours(23, 59, 59, 999);
  return timestamp.getTime();
}

function availabilityFor(draft: TaskDraft): Task['availability'] {
  const now = Date.now();
  const startsAt = localTimestamp(draft.validFrom);
  const endsAt = localTimestamp(draft.validUntil, true);
  if (startsAt !== null && startsAt > now) return 'scheduled';
  if (endsAt !== null && endsAt < now) return 'expired';
  return 'active';
}

function applyRecordChange(tasks: Task[], before?: StudyRecord, after?: StudyRecord): Task[] {
  return tasks.map((task) => {
    const removed = before?.taskId === task.id ? before.durationSeconds : 0;
    const added = after?.taskId === task.id ? after.durationSeconds : 0;
    return removed || added
      ? { ...task, elapsedSeconds: Math.max(0, task.elapsedSeconds - removed + added) }
      : task;
  });
}

export function createPreviewState(): PreviewState {
  const tasks: Task[] = [
    {
      id: 'task-reading', title: '深度阅读《设计心理学》', note: '读到第三章，记下有启发的设计案例。',
      cycle: 'daily', targetMinutes: 45, elapsedSeconds: 1932, completed: false,
      availability: 'active', customMinutes: 60, validFrom: '', validUntil: '',
    },
    {
      id: 'task-english', title: '英语听力与跟读', note: '先完整听一遍，再跟读困难的句子。',
      cycle: 'daily', targetMinutes: 30, elapsedSeconds: 2400, completed: false,
      availability: 'active', customMinutes: 60, validFrom: '', validUntil: '',
    },
    {
      id: 'task-review', title: '本周项目复盘', note: '整理本周交付、阻碍和下一步。',
      cycle: 'weekly', targetMinutes: 90, elapsedSeconds: 1500, completed: false,
      availability: 'active', customMinutes: 60, validFrom: '', validUntil: '',
    },
    {
      id: 'task-book', title: '读完《人月神话》', note: '持续积累，不急着一次读完。',
      cycle: 'total', targetMinutes: 360, elapsedSeconds: 9300, completed: false,
      availability: 'active', customMinutes: 60, validFrom: '', validUntil: '',
    },
    {
      id: 'task-notes', title: '整理阅读摘记', note: '把零散的想法归入自己的主题索引。',
      cycle: 'daily', targetMinutes: 20, elapsedSeconds: 1200, completed: true,
      availability: 'active', customMinutes: 60, validFrom: '', validUntil: '',
    },
  ];
  const records: StudyRecord[] = [
    { id: 'record-reading-current', taskId: 'task-reading', startedAt: '2026-11-26T10:12:00-05:00', durationSeconds: 1092, source: 'timer' },
    { id: 'record-reading-earlier', taskId: 'task-reading', startedAt: '2026-11-26T08:40:00-05:00', durationSeconds: 840, source: 'timer' },
    { id: 'record-english-today', taskId: 'task-english', startedAt: '2026-11-26T09:10:00-05:00', durationSeconds: 2400, source: 'timer' },
    { id: 'record-review-today', taskId: 'task-review', startedAt: '2026-11-26T08:20:00-05:00', durationSeconds: 600, source: 'manual' },
    { id: 'record-review-earlier', taskId: 'task-review', startedAt: '2026-11-25T16:15:00-05:00', durationSeconds: 900, source: 'timer' },
    { id: 'record-book-today', taskId: 'task-book', startedAt: '2026-11-26T07:50:00-05:00', durationSeconds: 1200, source: 'timer' },
    { id: 'record-book-yesterday', taskId: 'task-book', startedAt: '2026-11-25T19:00:00-05:00', durationSeconds: 4500, source: 'timer' },
    { id: 'record-book-earlier', taskId: 'task-book', startedAt: '2026-11-24T18:00:00-05:00', durationSeconds: 3600, source: 'timer' },
    { id: 'record-notes-today', taskId: 'task-notes', startedAt: '2026-11-26T07:20:00-05:00', durationSeconds: 1200, source: 'timer' },
  ];
  return {
    tasks, records, selectedTaskId: tasks[0].id, activeTaskId: tasks[0].id,
    activeRecordId: records[0].id, isRunning: false,
  };
}

export function selectTask(state: PreviewState, id: string): PreviewState {
  return { ...state, selectedTaskId: state.tasks.some((task) => task.id === id) ? id : state.selectedTaskId };
}

export function toggleTimer(
  state: PreviewState,
  taskId = state.activeTaskId ?? state.selectedTaskId,
  now = formatLocalDateTime(new Date()),
): PreviewState {
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) return { ...state };
  if (state.isRunning && state.activeTaskId === taskId) return { ...state, isRunning: false };
  if (task.availability !== 'active') return { ...state };

  const existing = state.activeTaskId === taskId
    ? state.records.find((record) => record.id === state.activeRecordId && record.taskId === taskId && record.source === 'timer')
    : undefined;
  const record: StudyRecord = existing ?? {
    id: newId('record'),
    taskId, startedAt: now, durationSeconds: 0, source: 'timer',
  };
  return {
    ...state, selectedTaskId: taskId, activeTaskId: taskId, activeRecordId: record.id,
    records: existing ? state.records : [...state.records, record], isRunning: true,
  };
}

export function toggleCompleted(state: PreviewState, id: string): PreviewState {
  return { ...state, tasks: state.tasks.map((task) => task.id === id ? { ...task, completed: !task.completed } : task) };
}

/** 补足当前预览累计的目标差额并暂停该任务，补时独立记在点击时刻。 */
export function finishTask(state: PreviewState, id: string, now = new Date().toISOString()): PreviewState {
  const task = state.tasks.find((item) => item.id === id);
  if (!task || task.availability !== 'active') return { ...state };
  const missing = Math.max(0, task.targetMinutes * 60 - task.elapsedSeconds);
  const credit: StudyRecord | null = missing > 0 ? {
    id: newId('record'), taskId: id, startedAt: now, durationSeconds: missing, source: 'completion',
  } : null;
  return {
    ...state,
    tasks: state.tasks.map((item) => item.id === id
      ? { ...item, elapsedSeconds: item.elapsedSeconds + missing, completed: true } : item),
    records: credit ? [...state.records, credit] : state.records,
    isRunning: state.activeTaskId === id ? false : state.isRunning,
  };
}

/** 用瞬时正负修正记录设置预览累计，保留原计时记录及运行、完成状态。 */
export function setTaskElapsed(state: PreviewState, id: string, seconds: number, now = new Date().toISOString()): PreviewState {
  if (!Number.isSafeInteger(seconds) || seconds < 0 || seconds > MAX_ELAPSED_SECONDS) throw new Error('请输入有效的已投入时长。');
  const task = state.tasks.find((item) => item.id === id);
  if (!task || task.availability !== 'active') throw new Error('当前任务不在有效期内，无法调整时长。');
  const delta = seconds - task.elapsedSeconds;
  if (!delta) return state;
  return {
    ...state,
    tasks: state.tasks.map((item) => item.id === id ? { ...item, elapsedSeconds: seconds } : item),
    records: [...state.records, { id: newId('record'), taskId: id, startedAt: now, durationSeconds: delta, source: 'adjustment' }],
  };
}

export function tick(state: PreviewState, seconds = 1): PreviewState {
  const elapsed = nonnegativeInteger(seconds);
  const activeRecord = state.records.find((record) =>
    record.id === state.activeRecordId && record.taskId === state.activeTaskId && record.source === 'timer');
  if (!state.isRunning || !elapsed || !activeRecord || !state.tasks.some((task) => task.id === state.activeTaskId)) {
    return { ...state };
  }
  return {
    ...state,
    tasks: state.tasks.map((task) => task.id === state.activeTaskId
      ? { ...task, elapsedSeconds: task.elapsedSeconds + elapsed } : task),
    records: state.records.map((record) => record.id === state.activeRecordId
      ? { ...record, durationSeconds: record.durationSeconds + elapsed } : record),
  };
}

export function saveTask(state: PreviewState, draft: TaskDraft, id?: string): PreviewState {
  if (id && !state.tasks.some((task) => task.id === id)) return { ...state };
  const fields = {
    ...draft, title: draft.title.trim(), note: draft.note.trim(),
    targetMinutes: Math.max(1, nonnegativeInteger(draft.targetMinutes)),
    customMinutes: Math.max(1, nonnegativeInteger(draft.customMinutes)),
    availability: availabilityFor(draft),
  };
  if (id) {
    const before = state.tasks.find((task) => task.id === id)!;
    const changesCycle = before.cycle !== fields.cycle || before.customMinutes !== fields.customMinutes;
    const pausesActive = state.activeTaskId === id && (changesCycle || fields.availability !== 'active');
    return {
      ...state, isRunning: pausesActive ? false : state.isRunning,
      tasks: state.tasks.map((task) => task.id === id
        ? { ...task, ...fields, elapsedSeconds: changesCycle ? 0 : task.elapsedSeconds } : task),
    };
  }
  const task: Task = {
    ...fields, id: newId('task'), elapsedSeconds: 0, completed: false,
  };
  return { ...state, tasks: [...state.tasks, task], selectedTaskId: state.selectedTaskId || task.id };
}

export function deleteTask(state: PreviewState, id: string): PreviewState {
  const tasks = state.tasks.filter((task) => task.id !== id);
  const records = state.records.filter((record) => record.taskId !== id);
  const removedActive = state.activeTaskId === id || state.records.some((record) => record.id === state.activeRecordId && record.taskId === id);
  return {
    ...state, tasks, records,
    selectedTaskId: state.selectedTaskId === id ? (tasks[0]?.id ?? '') : state.selectedTaskId,
    activeTaskId: removedActive ? null : state.activeTaskId,
    activeRecordId: removedActive ? null : state.activeRecordId,
    isRunning: removedActive ? false : state.isRunning,
  };
}

export function saveManualRecord(state: PreviewState, draft: ManualRecordDraft, id?: string): PreviewState {
  if (!state.tasks.some((task) => task.id === draft.taskId)) return { ...state };
  const before = id ? state.records.find((record) => record.id === id) : undefined;
  if (id && !before) return { ...state };
  if (before?.source === 'adjustment') throw new Error('请通过任务的已投入时长继续修正，或删除这笔调整。');
  const record: StudyRecord = {
    id: before?.id ?? newId('record'),
    taskId: draft.taskId, startedAt: draft.startedAt,
    durationSeconds: nonnegativeInteger(Math.round(draft.durationMinutes * 60)),
    source: before?.source === 'completion' ? 'completion' : 'manual',
  };
  const editsActive = before?.id === state.activeRecordId;
  return {
    ...state, tasks: applyRecordChange(state.tasks, before, record),
    records: before ? state.records.map((item) => item.id === before.id ? record : item) : [...state.records, record],
    isRunning: editsActive ? false : state.isRunning,
    activeRecordId: editsActive ? null : state.activeRecordId,
  };
}

export function deleteRecord(state: PreviewState, id: string): PreviewState {
  const record = state.records.find((item) => item.id === id);
  const removesActive = state.activeRecordId === id;
  return {
    ...state, tasks: applyRecordChange(state.tasks, record), records: state.records.filter((item) => item.id !== id),
    isRunning: removesActive ? false : state.isRunning,
    activeRecordId: removesActive ? null : state.activeRecordId,
  };
}

export function reorderTasks(state: PreviewState, sourceId: string, targetId: string): PreviewState {
  const source = state.tasks.findIndex((task) => task.id === sourceId);
  const target = state.tasks.findIndex((task) => task.id === targetId);
  if (source < 0 || target < 0 || source === target) return { ...state };
  const tasks = [...state.tasks];
  const [task] = tasks.splice(source, 1);
  tasks.splice(target, 0, task);
  return { ...state, tasks };
}

export function formatClock(seconds: number): string {
  const total = nonnegativeInteger(seconds);
  const part = (value: number) => String(value).padStart(2, '0');
  const minutesAndSeconds = `${part(Math.floor(total / 60) % 60)}:${part(total % 60)}`;
  return total >= 3600 ? `${part(Math.floor(total / 3600))}:${minutesAndSeconds}` : minutesAndSeconds;
}

export function formatDuration(seconds: number): string {
  const totalMinutes = Math.floor(nonnegativeInteger(seconds) / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (!hours) return `${minutes} 分钟`;
  return minutes ? `${hours} 小时 ${minutes} 分钟` : `${hours} 小时`;
}

export function cycleLabel(task: Pick<Task, 'cycle' | 'customMinutes'>): string {
  switch (task.cycle) {
    case 'daily': return '每日';
    case 'weekly': return '每周';
    case 'custom': return `每 ${Math.max(1, nonnegativeInteger(task.customMinutes))} 分钟`;
    case 'total': return '总目标';
  }
}
