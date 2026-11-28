import test from 'node:test';
import assert from 'node:assert/strict';
import { elapsedInputValue, parseElapsedInput, MAX_ELAPSED_SECONDS } from '../src/lib/elapsed-input.ts';
import { createPreviewState, setTaskElapsed, toggleTimer, tick, saveManualRecord, deleteRecord, mergePreviewState } from '../src/lib/preview-model.ts';
import { historyRows } from '../src/lib/history-projection.ts';
import { formatRecordDuration } from '../src/lib/record-duration.ts';

test('elapsed editor accepts zero and long hours but rejects ambiguous and invalid values', () => {
  for (const seconds of [0, 59, 3599, 3600, 360001, MAX_ELAPSED_SECONDS]) {
    assert.equal(parseElapsedInput(elapsedInputValue(seconds)), seconds);
  }
  for (const input of ['12:34', '-01:00:00', '01:60:00', '01:00:60', '1.5:00:00', '999999999:00:00', '']) assert.equal(parseElapsedInput(input), null);
  assert.equal(formatRecordDuration(-61), '−1 分钟 1 秒');
  assert.equal(formatRecordDuration(4), '4 秒');
});

test('elapsed correction preserves timer, completion and records; continued seconds accrue normally', () => {
  const initial = createPreviewState();
  const id = initial.tasks[0].id;
  initial.tasks[0].completed = true;
  const running = tick(toggleTimer(initial, id, '2026-11-28T10:00:00Z'), 15);
  const changed = setTaskElapsed(running, id, 42, '2026-11-28T10:00:15Z');
  assert.equal(changed.isRunning, true);
  assert.equal(changed.activeRecordId, running.activeRecordId);
  assert.equal(changed.tasks[0].completed, true);
  assert.equal(changed.tasks[0].elapsedSeconds, 42);
  assert.deepEqual(changed.records.slice(0, -1), running.records);
  assert.equal(changed.records.at(-1)?.source, 'adjustment');
  assert.equal(changed.records.at(-1)?.durationSeconds, 42 - running.tasks[0].elapsedSeconds);
  assert.equal(tick(changed, 7).tasks[0].elapsedSeconds, 49);
  assert.equal(setTaskElapsed(changed, id, 42), changed);
  assert.throws(() => setTaskElapsed(changed, id, -1));
  assert.throws(() => setTaskElapsed(changed, id, 1.1));
});

test('signed correction belongs to its instant day and survives preview import', () => {
  const initial = createPreviewState();
  const changed = setTaskElapsed(initial, initial.tasks[0].id, 0, '2026-11-28T02:00:00Z');
  const adjustment = changed.records.at(-1)!;
  const rows = historyRows([adjustment], { mode: 'date', selectedDate: '', selectedTask: '' }, 'America/New_York');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].groupDate, '2026-11-27');
  assert.equal(rows[0].displaySeconds, adjustment.durationSeconds);
  const imported = mergePreviewState({ ...initial, records: [] }, { tasks: [], records: [adjustment] });
  assert.equal(imported.state.records[0].source, 'adjustment');
  assert.equal(imported.state.tasks[0].elapsedSeconds, 0);
  assert.throws(() => saveManualRecord(changed, { taskId: adjustment.taskId, startedAt: adjustment.startedAt, durationMinutes: 1 }, adjustment.id));
  assert.equal(deleteRecord(changed, adjustment.id).tasks[0].elapsedSeconds, initial.tasks[0].elapsedSeconds);
});
