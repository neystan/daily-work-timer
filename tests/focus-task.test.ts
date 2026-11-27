import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveFocusTask } from '../src/lib/focus-task.ts';
import { createPreviewState, toggleTimer } from '../src/lib/preview-model.ts';

test('暂停后选择另一项仍显示原活动任务', () => {
  const running = toggleTimer(createPreviewState(), 'task-reading');
  const paused = toggleTimer(running);
  const state = { ...paused, selectedTaskId: paused.tasks[1].id };
  assert.equal(state.isRunning, false);
  assert.notEqual(state.selectedTaskId, state.activeTaskId);
  assert.equal(resolveFocusTask(state)?.id, running.activeTaskId);
});

test('活动任务被删除时回退到仍存在的选择项', () => {
  const initial = createPreviewState();
  const [removed, selected] = initial.tasks;
  const state = { tasks: initial.tasks.slice(1), activeTaskId: removed.id, selectedTaskId: selected.id };
  assert.equal(resolveFocusTask(state), selected);
});

test('活动与选择项都失效时使用列表第一项，空列表返回空值', () => {
  const initial = createPreviewState();
  assert.equal(resolveFocusTask({ tasks: initial.tasks, activeTaskId: 'removed', selectedTaskId: 'missing' }), initial.tasks[0]);
  assert.equal(resolveFocusTask({ tasks: [], activeTaskId: 'removed', selectedTaskId: 'missing' }), null);
});

test('没有活动任务时使用选择项，同名任务仍按独立 ID 定位', () => {
  const initial = createPreviewState();
  const tasks = initial.tasks.slice(0, 2).map((task) => ({ ...task, title: '同名任务' }));
  assert.equal(resolveFocusTask({ tasks, activeTaskId: null, selectedTaskId: tasks[1].id }), tasks[1]);
  assert.equal(resolveFocusTask({ tasks, activeTaskId: tasks[0].id, selectedTaskId: tasks[1].id }), tasks[0]);
});
