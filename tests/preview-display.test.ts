import assert from 'node:assert/strict';
import test from 'node:test';
import { get } from 'svelte/store';
import { createPreviewDisplay, recordElapsedSeconds, taskElapsedSeconds } from '../src/lib/preview-display.ts';
import { createPreviewState, finishTask, toggleTimer } from '../src/lib/preview-model.ts';

function fixture() {
  let now = 10_000;
  const initial = toggleTimer(createPreviewState(), 'task-reading', '2026-11-26T10:00:00-05:00');
  const display = createPreviewDisplay({ state: initial, updatedAt: now }, () => now);
  return { initial, display, advance(ms: number) { now += ms; }, get now() { return now; } };
}

// 完成前读取当前投影，未保存的真实秒数只计入一次，补时额度相应减少。
test('finishing uses the uncommitted display time before calculating its credit', () => {
  const f = fixture();
  f.advance(65_000);
  const finished = finishTask(f.display.current(), 'task-reading', '2026-11-26T15:01:05Z');
  f.display.setSnapshot({ state: finished, updatedAt: f.now });
  assert.equal(finished.records.at(-1)?.durationSeconds, 2700 - 1932 - 65);
  assert.equal(finished.tasks[0].elapsedSeconds, 2700);
  f.advance(120_000);
  assert.equal(get(f.display.elapsed), 0);
  assert.equal(f.display.current().tasks[0].elapsedSeconds, 2700);
  assert.deepEqual(finishTask(f.display.current(), 'task-reading'), finished);
});

test('clock refreshes preserve collection identity and do not notify snapshot consumers', () => {
  const f = fixture();
  const snapshots: unknown[] = [];
  const clockValues: number[] = [];
  const stopState = f.display.state.subscribe((state) => snapshots.push(state));
  const stopClock = f.display.elapsed.subscribe((value) => clockValues.push(value));
  for (let second = 1; second <= 60; second++) {
    f.advance(1000);
    f.display.refresh();
  }
  assert.equal(snapshots.length, 1, 'list and history consumers must not receive per-second updates');
  assert.equal(get(f.display.state), f.initial);
  assert.equal(get(f.display.state).tasks, f.initial.tasks);
  assert.equal(get(f.display.state).records, f.initial.records);
  assert.equal(clockValues.at(-1), 60);
  assert.equal(f.display.current().tasks[0].elapsedSeconds, f.initial.tasks[0].elapsedSeconds + 60);
  stopState();
  stopClock();
});

test('a pause commits all timestamp time once and resumes without losing or duplicating seconds', () => {
  const f = fixture();
  f.advance(65_000); // A hidden page need not receive any refresh callbacks.
  const paused = toggleTimer(f.display.current());
  f.display.setSnapshot({ state: paused, updatedAt: f.now });
  assert.equal(get(f.display.elapsed), 0);
  assert.equal(paused.tasks[0].elapsedSeconds, f.initial.tasks[0].elapsedSeconds + 65);
  f.advance(120_000);
  f.display.refresh();
  assert.equal(get(f.display.elapsed), 0);
  assert.equal(f.display.current().tasks[0].elapsedSeconds, paused.tasks[0].elapsedSeconds);
  const resumed = toggleTimer(f.display.current());
  f.display.setSnapshot({ state: resumed, updatedAt: f.now });
  f.advance(7000);
  f.display.refresh();
  const final = f.display.current();
  assert.equal(final.tasks[0].elapsedSeconds, f.initial.tasks[0].elapsedSeconds + 72);
  assert.equal(final.records.find((record) => record.id === final.activeRecordId)?.durationSeconds,
    f.initial.records.find((record) => record.id === f.initial.activeRecordId)!.durationSeconds + 72);
});

test('only the active task and timer record receive the uncommitted display increment', () => {
  const f = fixture();
  f.advance(12_900);
  f.display.refresh();
  const seconds = get(f.display.elapsed);
  const expected = f.display.current();
  assert.equal(seconds, 12);
  assert.deepEqual(f.initial.tasks.map((task) => taskElapsedSeconds(task, f.initial, seconds)),
    expected.tasks.map((task) => task.elapsedSeconds));
  assert.deepEqual(f.initial.records.map((record) => recordElapsedSeconds(record, f.initial, seconds)),
    expected.records.map((record) => record.durationSeconds));
});

test('switching tasks commits the old clock and starts a separate increment for the new task', () => {
  const f = fixture();
  f.advance(9000);
  const switched = toggleTimer(f.display.current(), 'task-english', '2026-11-26T10:00:09-05:00');
  f.display.setSnapshot({ state: switched, updatedAt: f.now });
  assert.equal(get(f.display.elapsed), 0);
  f.advance(7000);
  f.display.refresh();
  const final = f.display.current();
  assert.equal(final.tasks[0].elapsedSeconds, f.initial.tasks[0].elapsedSeconds + 9);
  assert.equal(final.tasks[1].elapsedSeconds, f.initial.tasks[1].elapsedSeconds + 7);
  assert.notEqual(final.activeRecordId, f.initial.activeRecordId);
  assert.equal(final.records.find((record) => record.id === final.activeRecordId)?.durationSeconds, 7);
});

test('incoming snapshots reset the clock anchor and ignore invalid or paused running records', () => {
  const f = fixture();
  f.advance(20_000);
  f.display.setSnapshot({ state: f.initial, updatedAt: f.now - 5000 });
  assert.equal(get(f.display.elapsed), 5, 'cross-window snapshots keep their own timestamp anchor');
  for (const state of [
    { ...f.initial, isRunning: false },
    { ...f.initial, activeRecordId: 'missing' },
    { ...f.initial, activeTaskId: 'missing' },
    { ...f.initial, records: f.initial.records.map((record) => ({ ...record, source: 'manual' as const })) },
  ]) {
    f.display.setSnapshot({ state, updatedAt: f.now - 5000 });
    f.advance(1000);
    f.display.refresh();
    assert.equal(get(f.display.elapsed), 0);
    assert.deepEqual(f.display.current().tasks, state.tasks);
  }
});
