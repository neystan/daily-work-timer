import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createPreviewState,
  cycleLabel,
  deleteRecord,
  deleteTask,
  finishTask,
  formatClock,
  formatDuration,
  localDateTime,
  mergePreviewState,
  reorderTasks,
  saveManualRecord,
  saveTask,
  selectTask,
  tick,
  toggleCompleted,
  toggleTimer,
} from '../src/lib/preview-model.ts';
import type { TaskDraft } from '../src/lib/types.ts';

const START = '2026-11-26T10:00:00-05:00';

// 完成按任务累计补差额，保留真实计时记录，重复操作及继续计时均不能重记补时。
test('finishing fills only the aggregate shortfall, pauses, and resumes into overtime', () => {
  const initial = createPreviewState();
  initial.tasks[0] = { ...initial.tasks[0], targetMinutes: 60, elapsedSeconds: 1800 };
  initial.records = [
    { id: 'earlier', taskId: initial.tasks[0].id, startedAt: START, durationSeconds: 1200, source: 'timer' },
    { id: 'current', taskId: initial.tasks[0].id, startedAt: START, durationSeconds: 600, source: 'timer' },
  ];
  initial.activeRecordId = 'current';
  const running = tick(toggleTimer(initial), 10);
  const finished = finishTask(running, initial.tasks[0].id, START);
  const credit = finished.records.at(-1)!;

  assert.equal(finished.isRunning, false);
  assert.equal(finished.tasks[0].completed, true);
  assert.equal(finished.tasks[0].elapsedSeconds, 3600);
  assert.equal(credit.durationSeconds, 1790);
  assert.equal(credit.source, 'completion');
  assert.equal(credit.startedAt, START);
  assert.equal(finished.records.find((record) => record.id === 'current')?.durationSeconds, 610);
  assert.deepEqual(finishTask(finished, initial.tasks[0].id, START), finished);

  const resumed = tick(toggleTimer(finished), 5);
  assert.equal(resumed.tasks[0].elapsedSeconds, 3605);
  assert.equal(resumed.activeRecordId, 'current');
  assert.equal(resumed.records.at(-1)?.durationSeconds, 1790);
  assert.equal(finishTask(resumed, initial.tasks[0].id, START).tasks[0].elapsedSeconds, 3605);
  assert.equal(finishTask(resumed, initial.tasks[0].id, START).records.length, finished.records.length);
});

// 超时任务保持原累计；旁边任务的完成操作不应停止当前工作的计时。
test('finishing preserves overtime and only pauses the matching active task', () => {
  const initial = toggleTimer(createPreviewState());
  const finishedOther = finishTask(initial, initial.tasks[1].id, START);
  assert.equal(finishedOther.tasks[1].elapsedSeconds, 2400);
  assert.equal(finishedOther.tasks[1].completed, true);
  assert.equal(finishedOther.isRunning, true);
  assert.equal(finishedOther.records.length, initial.records.length);
  for (const availability of ['scheduled', 'expired'] as const) {
    const unavailable = { ...initial, tasks: initial.tasks.map((task, index) => index ? task : { ...task, availability }) };
    assert.deepEqual(finishTask(unavailable, initial.tasks[0].id, START), unavailable);
  }
});

// 编辑、删除和备份导入均保留补时的独立来源与累计变化。
test('completion credits retain their point semantics when edited, deleted, and imported', () => {
  const initial = createPreviewState();
  const finished = finishTask(initial, initial.tasks[0].id, START);
  const credit = finished.records.at(-1)!;
  const edited = saveManualRecord(finished, {
    taskId: initial.tasks[0].id, startedAt: '2026-11-26T23:55:00-05:00', durationMinutes: 50,
  }, credit.id);
  const editedCredit = edited.records.at(-1)!;
  assert.equal(editedCredit.source, 'completion');
  assert.equal(editedCredit.durationSeconds, 3000);
  assert.equal(edited.tasks[0].elapsedSeconds, 1932 + 3000);
  assert.equal(deleteRecord(edited, credit.id).tasks[0].elapsedSeconds, 1932);
  const imported = mergePreviewState({ ...initial, tasks: [], records: [] }, edited).state;
  assert.deepEqual(imported.records.at(-1), editedCredit);
  assert.equal(imported.tasks[0].elapsedSeconds, edited.tasks[0].elapsedSeconds);
});

test('marking a running task completed preserves the timer and record', () => {
  const initial = createPreviewState();
  const running = toggleTimer(initial, initial.tasks[0].id, START);
  const completed = toggleCompleted(running, running.activeTaskId!);

  assert.equal(completed.tasks[0].completed, true);
  assert.equal(completed.isRunning, true);
  assert.equal(completed.activeTaskId, running.activeTaskId);
  assert.equal(completed.activeRecordId, running.activeRecordId);
  assert.equal(running.tasks[0].completed, false);
  assert.equal(tick(completed, 5).tasks[0].elapsedSeconds, 1937);
});

test('pausing accumulates no time and resuming continues the same record', () => {
  const initial = createPreviewState();
  const running = toggleTimer(initial, initial.tasks[0].id, START);
  const advanced = tick(running, 12);
  const paused = toggleTimer(advanced);
  const idle = tick(paused, 90);
  const resumed = toggleTimer(idle);

  assert.equal(paused.isRunning, false);
  assert.notEqual(idle, paused);
  assert.deepEqual(idle, paused);
  assert.equal(resumed.activeRecordId, initial.activeRecordId);
  assert.equal(resumed.records.length, initial.records.length);
  assert.equal(resumed.tasks[0].elapsedSeconds, 1944);
  assert.equal(initial.tasks[0].elapsedSeconds, 1932);
});

test('switching tasks creates one active record and freezes the previous task', () => {
  const initial = createPreviewState();
  const running = tick(toggleTimer(initial, initial.tasks[0].id, START), 8);
  const switched = toggleTimer(running, initial.tasks[1].id, START);
  const advanced = tick(switched, 10);

  assert.equal(switched.isRunning, true);
  assert.equal(switched.activeTaskId, initial.tasks[1].id);
  assert.equal(switched.selectedTaskId, initial.tasks[1].id);
  assert.notEqual(switched.activeRecordId, running.activeRecordId);
  assert.equal(switched.records.length, running.records.length + 1);
  assert.equal(advanced.tasks[0].elapsedSeconds, 1940);
  assert.equal(advanced.tasks[1].elapsedSeconds, 2410);
  assert.equal(advanced.records.find((record) => record.id === switched.activeRecordId)?.durationSeconds, 10);
  assert.deepEqual(
    advanced.records.find((record) => record.id === running.activeRecordId),
    running.records.find((record) => record.id === running.activeRecordId),
  );
});

test('deleting the active task removes its records and clears timer references', () => {
  const initial = createPreviewState();
  const running = toggleTimer(initial, initial.tasks[0].id, START);
  const removed = deleteTask(running, running.activeTaskId!);

  assert.equal(removed.tasks.length, 4);
  assert.equal(removed.records.some((record) => record.taskId === running.activeTaskId), false);
  assert.equal(removed.activeTaskId, null);
  assert.equal(removed.activeRecordId, null);
  assert.equal(removed.isRunning, false);
  assert.equal(removed.selectedTaskId, removed.tasks[0].id);
  assert.equal(initial.tasks.length, 5);
});

test('the initial paused session has valid references and history spans multiple days', () => {
  const state = createPreviewState();
  const activeRecord = state.records.find((record) => record.id === state.activeRecordId);

  assert.equal(state.selectedTaskId, state.tasks[0].id);
  assert.equal(state.activeTaskId, state.tasks[0].id);
  assert.equal(state.isRunning, false);
  assert.equal(activeRecord?.taskId, state.tasks[0].id);
  assert.equal(activeRecord?.source, 'timer');
  assert.deepEqual(state.tasks.map((task) => task.elapsedSeconds), [1932, 2400, 1500, 9300, 1200]);
  assert.equal(state.tasks[4].completed, true);

  const totalTask = state.tasks[3];
  const totalToday = state.records
    .filter((record) => record.taskId === totalTask.id && record.startedAt.startsWith('2026-11-26'))
    .reduce((total, record) => total + record.durationSeconds, 0);
  assert.equal(totalToday, 1200);
  assert.ok(state.records.some((record) => record.startedAt.startsWith('2026-11-25')));
});

test('selecting a task leaves a running task unchanged', () => {
  const state = createPreviewState();
  const running = toggleTimer(state);
  const selected = selectTask(running, state.tasks[2].id);

  assert.equal(selected.selectedTaskId, state.tasks[2].id);
  assert.equal(selected.activeTaskId, state.tasks[0].id);
  assert.equal(selected.activeRecordId, running.activeRecordId);
  assert.equal(selected.isRunning, true);
  assert.equal(running.selectedTaskId, state.tasks[0].id);
});

test('saving a task adds defaults and editing preserves its accumulated time', () => {
  const state = createPreviewState();
  const draft: TaskDraft = {
    title: '  新任务  ', note: '备注', cycle: 'custom', targetMinutes: 25,
    customMinutes: 120, validFrom: '', validUntil: '',
  };
  const added = saveTask(state, draft);
  const task = added.tasks[5];
  const edited = saveTask(added, {
    ...draft, cycle: state.tasks[0].cycle, customMinutes: state.tasks[0].customMinutes,
    title: '修订计划', targetMinutes: 60,
  }, state.tasks[0].id);

  assert.equal(task.title, '新任务');
  assert.equal(task.elapsedSeconds, 0);
  assert.equal(task.completed, false);
  assert.equal(task.availability, 'active');
  assert.equal(edited.tasks[0].title, '修订计划');
  assert.equal(edited.tasks[0].elapsedSeconds, 1932);
  assert.equal(added.tasks[0].title, state.tasks[0].title);
});

test('a start minute earlier today is active and can start timing', (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 10, 26, 12, 0, 30).getTime() });
  const state = createPreviewState();
  const saved = saveTask(state, {
    title: '当日任务', note: '', cycle: 'daily', targetMinutes: 25, customMinutes: 60,
    validFrom: '2026-11-26T11:59', validUntil: '2026-11-26T12:01',
  });
  const task = saved.tasks.at(-1)!;

  assert.equal(task.availability, 'active');
  assert.equal(toggleTimer(saved, task.id).activeTaskId, task.id);
});

test('a start minute later today is scheduled and cannot start timing', (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 10, 26, 12, 0, 30).getTime() });
  const state = createPreviewState();
  const saved = saveTask(state, {
    title: '稍后任务', note: '', cycle: 'daily', targetMinutes: 25, customMinutes: 60,
    validFrom: '2026-11-26T12:01', validUntil: '',
  });
  const task = saved.tasks.at(-1)!;

  assert.equal(task.availability, 'scheduled');
  assert.equal(toggleTimer(saved, task.id).activeTaskId, state.activeTaskId);
});

test('an end minute earlier today is expired and cannot start timing', (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 10, 26, 12, 0, 30).getTime() });
  const state = createPreviewState();
  const saved = saveTask(state, {
    title: '已过期任务', note: '', cycle: 'daily', targetMinutes: 25, customMinutes: 60,
    validFrom: '', validUntil: '2026-11-26T11:59',
  });
  const task = saved.tasks.at(-1)!;

  assert.equal(task.availability, 'expired');
  assert.equal(toggleTimer(saved, task.id).activeTaskId, state.activeTaskId);
});

test('manual record edits move elapsed time between the old and new tasks', () => {
  const state = createPreviewState();
  const added = saveManualRecord(state, { taskId: state.tasks[0].id, startedAt: START, durationMinutes: 5 });
  const manual = added.records.at(-1)!;
  const edited = saveManualRecord(added, {
    taskId: state.tasks[1].id, startedAt: START, durationMinutes: 7,
  }, manual.id);

  assert.equal(manual.source, 'manual');
  assert.equal(manual.durationSeconds, 300);
  assert.equal(added.tasks[0].elapsedSeconds, 2232);
  assert.equal(edited.tasks[0].elapsedSeconds, 1932);
  assert.equal(edited.tasks[1].elapsedSeconds, 2820);
  assert.equal(edited.records.length, added.records.length);
  assert.equal(state.tasks[0].elapsedSeconds, 1932);
});

test('deleting the active record pauses and creates a fresh record on the next start', () => {
  const state = createPreviewState();
  const running = toggleTimer(state);
  const activeRecord = running.records.find((record) => record.id === running.activeRecordId)!;
  const removed = deleteRecord(running, activeRecord.id);
  const resumed = toggleTimer(removed, state.tasks[0].id, START);

  assert.equal(removed.isRunning, false);
  assert.equal(removed.activeRecordId, null);
  assert.equal(removed.tasks[0].elapsedSeconds, 1932 - activeRecord.durationSeconds);
  assert.equal(removed.records.some((record) => record.id === activeRecord.id), false);
  assert.notEqual(resumed.activeRecordId, activeRecord.id);
  assert.equal(resumed.isRunning, true);
  assert.deepEqual(tick(removed, 20), removed);
});

test('a replacement session does not reuse the identity of a deleted new session', () => {
  const state = createPreviewState();
  const switched = toggleTimer(state, state.tasks[1].id, START);
  const removed = deleteRecord(switched, switched.activeRecordId!);
  const restarted = toggleTimer(removed, state.tasks[1].id, START);

  assert.notEqual(restarted.activeRecordId, switched.activeRecordId);
});

test('reordering changes only task order', () => {
  const state = createPreviewState();
  const reordered = reorderTasks(state, state.tasks[4].id, state.tasks[0].id);

  assert.equal(reordered.tasks[0].id, state.tasks[4].id);
  assert.equal(reordered.tasks[1].id, state.tasks[0].id);
  assert.equal(reordered.activeTaskId, state.activeTaskId);
  assert.deepEqual(reordered.records, state.records);
  assert.equal(state.tasks[0].elapsedSeconds, 1932);
});

test('formatters handle negative, fractional, minute, and hour boundaries', () => {
  assert.equal(formatClock(-5), '00:00');
  assert.equal(formatClock(65.9), '01:05');
  assert.equal(formatClock(3599), '59:59');
  assert.equal(formatClock(3600), '01:00:00');
  assert.equal(formatDuration(59), '0 分钟');
  assert.equal(formatDuration(1932), '32 分钟');
  assert.equal(formatDuration(3600), '1 小时');
  assert.equal(formatDuration(5400), '1 小时 30 分钟');
  assert.equal(cycleLabel({ cycle: 'daily', customMinutes: 0 }), '每日');
  assert.equal(cycleLabel({ cycle: 'weekly', customMinutes: 0 }), '每周');
  assert.equal(cycleLabel({ cycle: 'custom', customMinutes: 90 }), '每 90 分钟');
  assert.equal(cycleLabel({ cycle: 'total', customMinutes: 0 }), '总目标');
});

test('merging new records increments local task time while preserving task fields and the running session', () => {
  const local = selectTask(toggleTimer(createPreviewState()), 'task-review');
  const before = structuredClone(local);
  const incoming = {
    tasks: [{ ...local.tasks[0], title: '远端任务名称', elapsedSeconds: 999, completed: true }],
    records: [{ id: 'import-record', taskId: local.tasks[0].id, startedAt: START, durationSeconds: 300, source: 'manual' }],
    selectedTaskId: 'remote', activeTaskId: null, activeRecordId: null, isRunning: false,
  };
  const result = mergePreviewState(local, incoming);

  assert.equal(result.addedTasks, 0);
  assert.equal(result.addedRecords, 1);
  assert.deepEqual(result.state.tasks[0], { ...local.tasks[0], elapsedSeconds: 2232 });
  assert.equal(result.state.selectedTaskId, 'task-review');
  assert.equal(result.state.activeTaskId, local.activeTaskId);
  assert.equal(result.state.activeRecordId, local.activeRecordId);
  assert.equal(result.state.isRunning, true);
  assert.deepEqual(local, before);
});

test('merging a new task keeps its snapshot elapsed time without adding its records twice', () => {
  const local = createPreviewState();
  const result = mergePreviewState(local, {
    tasks: [{ ...local.tasks[0], id: 'import-task', title: '新导入任务', elapsedSeconds: 600 }],
    records: [{ id: 'import-record', taskId: 'import-task', startedAt: START, durationSeconds: 600, source: 'timer' }],
  });

  assert.equal(result.addedTasks, 1);
  assert.equal(result.addedRecords, 1);
  assert.equal(result.state.tasks.at(-1)?.elapsedSeconds, 600);
  assert.equal(result.state.tasks.length, 6);
  assert.equal(local.tasks.length, 5);
});

test('merging keeps local record identities and skips repeated IDs within and across imports', () => {
  const local = createPreviewState();
  const incoming = {
    tasks: [
      { ...local.tasks[0], id: 'import-task', title: '第一项' },
      { ...local.tasks[0], id: 'import-task', title: '重复项' },
    ],
    records: [
      { ...local.records[0], durationSeconds: 9999 },
      { id: 'import-record', taskId: local.tasks[0].id, startedAt: START, durationSeconds: 60, source: 'manual' },
      { id: 'import-record', taskId: local.tasks[0].id, startedAt: START, durationSeconds: 120, source: 'manual' },
      { id: 'orphan-first', taskId: 'missing-task', startedAt: START, durationSeconds: 60, source: 'timer' },
      { id: 'orphan-first', taskId: local.tasks[0].id, startedAt: START, durationSeconds: 60, source: 'timer' },
    ],
  };
  const result = mergePreviewState(local, incoming);
  const repeated = mergePreviewState(result.state, incoming);

  assert.equal(result.addedTasks, 1);
  assert.equal(result.addedRecords, 1);
  assert.equal(result.state.tasks.at(-1)?.title, '第一项');
  assert.equal(result.state.tasks[0].elapsedSeconds, 1992);
  assert.deepEqual(result.state.records[0], local.records[0]);
  assert.equal(result.state.records.at(-1)?.durationSeconds, 60);
  assert.equal(repeated.addedTasks, 0);
  assert.equal(repeated.addedRecords, 0);
  assert.deepEqual(repeated.state, result.state);
});

test('merging rejects invalid top-level data or task core fields atomically', () => {
  const local = createPreviewState();
  const before = structuredClone(local);
  const valid = { ...local.tasks[0], id: 'import-task' };
  const invalidTasks: unknown[] = [
    null, { ...valid, id: '' }, { ...valid, id: 12 }, { ...valid, title: '' }, { ...valid, title: null },
    ...[0, -1, NaN, Infinity, '25'].map((targetMinutes) => ({ ...valid, targetMinutes })),
    ...[-1, NaN, Infinity, '60'].map((elapsedSeconds) => ({ ...valid, elapsedSeconds })),
    { ...valid, cycle: 'monthly' },
  ];

  for (const incoming of [null, [], {}, { tasks: [], records: null }, { tasks: null, records: [] }]) {
    assert.throws(() => mergePreviewState(local, incoming));
  }
  for (const task of invalidTasks) {
    assert.throws(() => mergePreviewState(local, { tasks: [valid, task], records: [] }));
  }
  assert.deepEqual(local, before);
});

test('merging rejects invalid record core fields atomically and skips valid orphan records', () => {
  const local = createPreviewState();
  const before = structuredClone(local);
  const valid = { id: 'import-record', taskId: local.tasks[0].id, startedAt: START, durationSeconds: 60, source: 'timer' };
  const invalidRecords: unknown[] = [
    null, { ...valid, id: '' }, { ...valid, taskId: null }, { ...valid, startedAt: 12 }, { ...valid, startedAt: '' },
    ...[-1, NaN, Infinity, '60'].map((durationSeconds) => ({ ...valid, durationSeconds })),
    { ...valid, source: 'unknown' },
  ];

  for (const record of invalidRecords) {
    assert.throws(() => mergePreviewState(local, { tasks: [], records: [valid, record] }));
  }
  const result = mergePreviewState(local, { tasks: [], records: [{ ...valid, taskId: 'missing-task' }] });
  assert.equal(result.addedRecords, 0);
  assert.deepEqual(result.state, local);
  assert.deepEqual(local, before);
});

test('editing a cycle or custom interval resets progress while plan edits preserve it and history', () => {
  const local = createPreviewState();
  const task = local.tasks[0];
  const draft: TaskDraft = {
    title: task.title, note: '更新备注', cycle: task.cycle, targetMinutes: 60,
    customMinutes: task.customMinutes, validFrom: '', validUntil: '2027-12-31T23:59',
  };
  const planEdit = saveTask(local, draft, task.id);
  const cycleEdit = saveTask(local, { ...draft, cycle: 'weekly' }, task.id);
  const customLocal = { ...local, tasks: local.tasks.map((item) => item.id === task.id ? { ...item, cycle: 'custom' as const } : item) };
  const intervalEdit = saveTask(customLocal, { ...draft, cycle: 'custom', customMinutes: 120 }, task.id);

  assert.equal(planEdit.tasks[0].elapsedSeconds, 1932);
  assert.equal(cycleEdit.tasks[0].elapsedSeconds, 0);
  assert.equal(intervalEdit.tasks[0].elapsedSeconds, 0);
  assert.deepEqual(cycleEdit.records, local.records);
  assert.deepEqual(intervalEdit.records, local.records);
});

test('new and legacy timestamps retain the local late-night calendar date', (context) => {
  const previousTimezone = process.env.TZ;
  process.env.TZ = 'America/New_York';
  context.after(() => {
    if (previousTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimezone;
  });
  context.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 10, 26, 23, 59, 30).getTime() });
  const local = createPreviewState();
  const running = toggleTimer(local, local.tasks[1].id);

  assert.equal(running.records.at(-1)?.startedAt, '2026-11-26T23:59:30');
  assert.equal(localDateTime('2026-11-27T04:59:30.000Z'), '2026-11-26T23:59:30');
  assert.equal(localDateTime('2026-11-26T23:59:30-05:00'), '2026-11-26T23:59:30');
  assert.equal(localDateTime('2026-11-26T23:59'), '2026-11-26T23:59:00');
  assert.equal(toggleTimer(local, local.tasks[1].id, START).records.at(-1)?.startedAt, START);
});

test('editing the running task outside its valid interval pauses while retaining its session and time', (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 10, 26, 12, 0, 30).getTime() });
  const running = toggleTimer(createPreviewState());
  const task = running.tasks[0];
  const draft: TaskDraft = {
    title: task.title, note: task.note, cycle: task.cycle, targetMinutes: task.targetMinutes,
    customMinutes: task.customMinutes, validFrom: '', validUntil: '',
  };
  for (const dates of [
    { validFrom: '2026-11-26T12:01', validUntil: '' },
    { validFrom: '', validUntil: '2026-11-26T11:59' },
  ]) {
    const edited = saveTask(running, { ...draft, ...dates }, task.id);
    assert.equal(edited.isRunning, false);
    assert.equal(edited.activeTaskId, running.activeTaskId);
    assert.equal(edited.activeRecordId, running.activeRecordId);
    assert.equal(edited.tasks[0].elapsedSeconds, 1932);
    assert.deepEqual(edited.records, running.records);
  }
  assert.equal(running.isRunning, true);
});

test('manual fractional minutes round to the nearest second', () => {
  const local = createPreviewState();
  const saved = saveManualRecord(local, { taskId: local.tasks[0].id, startedAt: START, durationMinutes: 0.01 });

  assert.equal(saved.records.at(-1)?.durationSeconds, 1);
  assert.equal(saved.tasks[0].elapsedSeconds, 1933);
});
