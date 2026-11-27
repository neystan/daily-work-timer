import assert from 'node:assert/strict';
import test from 'node:test';
import { availableTimeZones, dateTimeInput, formatHeaderDateTime, inputInstant, localDateTimeTimestamp, resolveTimeZone, zonedDate, zonedDayBounds } from '../src/lib/time-zone.ts';
import { historyDates, historyRows, allocationElapsed } from '../src/lib/history-projection.ts';
import { projectNativeToday } from '../src/lib/native-business.ts';
import type { StudyRecord } from '../src/lib/types.ts';

test('页首时钟按应用时区显示月日时分星期，午夜采用24小时制', () => {
  const instant = Date.parse('2026-11-27T05:00:00Z');
  assert.equal(formatHeaderDateTime(instant, 'America/New_York'), '11月27日 00:00 星期五');
  assert.equal(formatHeaderDateTime(instant, 'Asia/Shanghai'), '11月27日 13:00 星期五');
  assert.equal(formatHeaderDateTime(instant - 60_000, 'America/New_York'), '11月26日 23:59 星期四');
});

test('the same instant has the selected calendar date and input fields, independent of the computer zone', () => {
  const instant = '2026-11-27T04:30:17.123Z';
  assert.equal(zonedDate(instant, 'America/New_York'), '2026-11-26');
  assert.equal(zonedDate(instant, 'Asia/Shanghai'), '2026-11-27');
  assert.equal(dateTimeInput(instant, 'America/New_York'), '2026-11-26T23:30');
  assert.equal(dateTimeInput(instant, 'Asia/Shanghai'), '2026-11-27T12:30');
  assert.equal(inputInstant('2026-11-27T12:30', 'Asia/Shanghai'), '2026-11-27T04:30:00.000Z');
  assert.equal(resolveTimeZone('UTC'), 'UTC');
  assert.ok(availableTimeZones().includes('Asia/Shanghai'));
  assert.ok(availableTimeZones().includes('America/New_York'));
});

test('unchanged form minutes preserve the original instant, seconds, milliseconds and repeated-hour offset', () => {
  const original = '2026-11-01T01:30:27.456-05:00';
  assert.equal(inputInstant(dateTimeInput(original, 'America/New_York'), 'America/New_York', original), original);
  assert.equal(inputInstant(dateTimeInput(original, 'Asia/Shanghai'), 'Asia/Shanghai', original), original);
  assert.equal(inputInstant('2026-11-01T01:31', 'America/New_York', original), '2026-11-01T05:31:00.000Z');
  assert.equal(localDateTimeTimestamp('2026-02-30T12:00', 'Asia/Shanghai'), NaN);
});

test('nonexistent DST minutes are rejected and new repeated minutes consistently choose the earlier instant', () => {
  assert.equal(inputInstant('2026-03-08T02:30', 'America/New_York'), '');
  assert.equal(inputInstant('2026-03-08T03:30', 'America/New_York'), '2026-03-08T07:30:00.000Z');
  assert.equal(inputInstant('2026-11-01T01:30', 'America/New_York'), '2026-11-01T05:30:00.000Z');
});

test('day boundaries account for both 23-hour and 25-hour calendar days', () => {
  const spring = zonedDayBounds('2026-03-08', 'America/New_York');
  const autumn = zonedDayBounds('2026-11-01', 'America/New_York');
  assert.equal(new Date(spring.start).toISOString(), '2026-03-08T05:00:00.000Z');
  assert.equal((spring.end - spring.start) / 3_600_000, 23);
  assert.equal((autumn.end - autumn.start) / 3_600_000, 25);
  assert.equal(allocationElapsed('2026-03-08', spring.start - 5000, 23 * 3600 + 10, 'America/New_York'), 23 * 3600);
  assert.equal(allocationElapsed('2026-11-01', autumn.start - 5000, 25 * 3600 + 10, 'America/New_York'), 25 * 3600);
});

test('preview history regroups exact instants and splits midnight without changing the editable whole record', () => {
  const record: StudyRecord = { id: 'record', taskId: 'task', startedAt: '2026-11-26T15:50:00Z', durationSeconds: 1800, source: 'manual' };
  const options = { mode: 'date' as const, selectedDate: '', selectedTask: '' };
  const beijing = historyRows([record], options, 'Asia/Shanghai');
  assert.deepEqual(historyDates([record], 'Asia/Shanghai'), ['2026-11-27', '2026-11-26']);
  assert.deepEqual(beijing.map((row) => [row.groupDate, row.displaySeconds]), [['2026-11-27', 1200], ['2026-11-26', 600]]);
  assert.deepEqual(historyDates([record], 'America/New_York'), ['2026-11-26']);
  assert.equal(beijing.reduce((total, row) => total + row.displaySeconds, 0), record.durationSeconds);
  assert.equal(beijing[0].record, record);
  assert.equal(record.startedAt, '2026-11-26T15:50:00Z');
});

test('live allocation and native today change at selected midnight while the computer day stays the same', () => {
  const anchor = Date.parse('2026-11-26T15:59:58Z');
  const snapshot = { state: { isRunning: true }, updatedAt: anchor, todaySeconds: 80, preferences: { timeZone: 'Asia/Shanghai' } };
  assert.equal(projectNativeToday(snapshot, anchor + 1000), 81);
  assert.equal(projectNativeToday(snapshot, anchor + 5000), 3);
  assert.equal(allocationElapsed('2026-11-26', anchor, 5, 'Asia/Shanghai'), 2);
  assert.equal(allocationElapsed('2026-11-27', anchor, 5, 'Asia/Shanghai'), 3);
  assert.equal(projectNativeToday({ ...snapshot, state: { isRunning: false } }, anchor + 5000), 0);
});

test('native today includes the repeated DST hour once as actual elapsed time', () => {
  const anchor = Date.parse('2026-11-01T00:00:00-04:00');
  const snapshot = { state: { isRunning: true }, updatedAt: anchor, todaySeconds: 0, preferences: { timeZone: 'America/New_York' } };
  assert.equal(projectNativeToday(snapshot, Date.parse('2026-11-01T23:59:59-05:00')), 25 * 3600 - 1);
  assert.equal(projectNativeToday(snapshot, Date.parse('2026-11-02T00:00:03-05:00')), 3);
});
