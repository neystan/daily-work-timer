import assert from 'node:assert/strict';
import test from 'node:test';
import { historyDates, historyRows, allocationElapsed } from '../src/lib/history-projection.ts';
import type { StudyRecord } from '../src/lib/types.ts';

const record: StudyRecord = {
  id: 'cross-midnight', taskId: 'task', source: 'timer', startedAt: '2026-11-25T23:50:00', durationSeconds: 1800,
  allocations: [
    { date: '2026-11-25', startedAt: '2026-11-25T23:50:00', durationSeconds: 600 },
    { date: '2026-11-26', startedAt: '2026-11-26T00:30:00', durationSeconds: 1200 },
  ],
};

// 补时在点击时刻整笔入账，午夜附近也不拆分到未来日期。
test('completion credits belong wholly to the click day in the selected time zone', () => {
  const credit: StudyRecord = {
    id: 'credit', taskId: 'task', source: 'completion',
    startedAt: '2026-11-27T04:55:00Z', durationSeconds: 3000,
  };
  const options = { mode: 'date' as const, selectedDate: '', selectedTask: '' };
  const eastern = historyRows([credit], options, 'America/New_York');
  assert.deepEqual(eastern.map((row) => [row.groupDate, row.displaySeconds]), [['2026-11-26', 3000]]);
  assert.deepEqual(historyDates([credit], 'America/New_York'), ['2026-11-26']);
  const utc = historyRows([credit], options, 'UTC');
  assert.deepEqual(utc.map((row) => [row.groupDate, row.displaySeconds]), [['2026-11-27', 3000]]);
  assert.equal(eastern[0].record, credit);
});

test('date history shows actual allocated days without charging the pause to either day', () => {
  const rows = historyRows([record], { mode: 'date', selectedDate: '', selectedTask: '' });
  assert.deepEqual(historyDates([record]), ['2026-11-26', '2026-11-25']);
  assert.deepEqual(rows.map((row) => [row.groupDate, row.displayStartedAt, row.displaySeconds]), [
    ['2026-11-26', '2026-11-26T00:30:00', 1200],
    ['2026-11-25', '2026-11-25T23:50:00', 600],
  ]);
  assert.equal(rows[0].record, record, 'editing must retain the original whole record');
  assert.equal(rows[0].record.durationSeconds, 1800);
});

test('task and all modes show whole records until a day filter selects only its actual allocation', () => {
  for (const mode of ['task', 'all'] as const) {
    const whole = historyRows([record], { mode, selectedDate: '', selectedTask: '' });
    assert.equal(whole.length, 1);
    assert.equal(whole[0].displaySeconds, 1800);
    assert.equal(whole[0].displayStartedAt, '2026-11-25T23:50:00');
    const filtered = historyRows([record], { mode, selectedDate: '2026-11-26', selectedTask: 'task' });
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].displaySeconds, 1200);
    assert.equal(filtered[0].record.durationSeconds, 1800);
    assert.equal(historyRows([record], { mode, selectedDate: '2026-11-24', selectedTask: '' }).length, 0);
  }
});

test('legacy browser preview records still use their original date and duration', () => {
  const { allocations: _allocations, ...legacy } = record;
  const rows = historyRows([legacy], { mode: 'date', selectedDate: '', selectedTask: '' });
  assert.deepEqual(historyDates([legacy]), ['2026-11-25']);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].displaySeconds, 1800);
});

test('an uncommitted interval crossing midnight advances each date by only its own intersection', () => {
  const anchor = new Date(2026, 10, 25, 23, 59, 58).getTime();
  assert.equal(allocationElapsed('2026-11-25', anchor, 5), 2);
  assert.equal(allocationElapsed('2026-11-26', anchor, 5), 3);
  assert.equal(allocationElapsed('2026-11-24', anchor, 5), 0);
  assert.equal(allocationElapsed(undefined, anchor, 5), 5);
});
