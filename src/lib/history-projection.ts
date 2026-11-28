import { localDateTimeTimestamp, zonedDate, zonedDateTime, zonedDayBounds } from './time-zone.ts';
import type { StudyRecord } from './types.ts';

export interface HistoryRow {
  record: StudyRecord;
  groupDate?: string;
  displayStartedAt: string;
  displaySeconds: number;
}
interface HistoryOptions { mode: 'date' | 'task' | 'all'; selectedDate: string; selectedTask: string }
function allocations(record: StudyRecord, timeZone = 'system') {
  if (record.allocations?.length) return record.allocations;
  // 补时和正负修正都是瞬时额度，归操作日期，不虚构学习区间。
  if (record.source === 'completion' || record.source === 'adjustment') return [{
    date: zonedDate(record.startedAt, timeZone), startedAt: record.startedAt, durationSeconds: record.durationSeconds,
  }];
  // Old browser-only snapshots did not carry exact instants or actual timer fragments.
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(record.startedAt)) return [{
    date: zonedDate(record.startedAt, timeZone), startedAt: record.startedAt, durationSeconds: record.durationSeconds,
  }];
  const parts = [];
  let cursor = localDateTimeTimestamp(record.startedAt, timeZone);
  const end = cursor + record.durationSeconds * 1000;
  if (!record.durationSeconds) return [{ date: zonedDate(cursor, timeZone), startedAt: record.startedAt, durationSeconds: 0 }];
  while (cursor < end) {
    const date = zonedDate(cursor, timeZone);
    const boundary = Math.min(end, zonedDayBounds(date, timeZone).end);
    if (boundary <= cursor) break;
    parts.push({ date, startedAt: cursor === Date.parse(record.startedAt) ? record.startedAt : new Date(cursor).toISOString(), durationSeconds: (boundary - cursor) / 1000 });
    cursor = boundary;
  }
  return parts;
}
export function historyDates(records: StudyRecord[], timeZone = 'system'): string[] {
  return [...new Set(records.flatMap((record) => allocations(record, timeZone).map((part) => part.date)))].sort().reverse();
}

/** Keep the whole record for editing; amounts and timestamps here are presentation only. */
export function historyRows(records: StudyRecord[], options: HistoryOptions, timeZone = 'system'): HistoryRow[] {
  const rows: HistoryRow[] = [];
  for (const record of records) {
    if (options.selectedTask && record.taskId !== options.selectedTask) continue;
    if (options.mode === 'date' || options.selectedDate) {
      for (const part of allocations(record, timeZone)) {
        if (options.selectedDate && part.date !== options.selectedDate) continue;
        rows.push({ record, groupDate: part.date, displayStartedAt: part.startedAt, displaySeconds: part.durationSeconds });
      }
    } else rows.push({ record, displayStartedAt: record.startedAt, displaySeconds: record.durationSeconds });
  }
  return rows.sort((a, b) => localDateTimeTimestamp(b.displayStartedAt, timeZone) - localDateTimeTimestamp(a.displayStartedAt, timeZone)
    || zonedDateTime(b.displayStartedAt, timeZone).localeCompare(zonedDateTime(a.displayStartedAt, timeZone)));
}

/** Project a single snapshot interval into a local calendar day, including DST-length days. */
export function allocationElapsed(date: string | undefined, anchor: number, elapsed: number, timeZone = 'system'): number {
  if (!date) return elapsed;
  const { start, end } = zonedDayBounds(date, timeZone);
  return Math.max(0, (Math.min(end, anchor + elapsed * 1000) - Math.max(start, anchor)) / 1000);
}

/** 只为可见统计投影尚未落盘的片段，沿用原记录身份并按实际日期分配。 */
export function projectRunningHistory(records: StudyRecord[], recordId: string | null, anchor: number, elapsed: number, timeZone = 'system'): StudyRecord[] {
  if (!recordId || elapsed <= 0 || !Number.isFinite(anchor)) return records;
  return records.map((record) => {
    if (record.id !== recordId || record.source !== 'timer') return record;
    const live = { ...record, startedAt: new Date(anchor).toISOString(), durationSeconds: elapsed, allocations: undefined };
    const days = new Map<string, { date: string; startedAt: string; durationSeconds: number }>();
    // 同一天只能有一笔分配，避免明细表产生相同记录键的重复行。
    for (const part of [...allocations(record, timeZone), ...allocations(live, timeZone)]) {
      const before = days.get(part.date);
      days.set(part.date, before ? {
        ...before, durationSeconds: before.durationSeconds + part.durationSeconds,
        startedAt: localDateTimeTimestamp(before.startedAt, timeZone) <= localDateTimeTimestamp(part.startedAt, timeZone) ? before.startedAt : part.startedAt,
      } : { ...part });
    }
    return { ...record, durationSeconds: record.durationSeconds + elapsed, allocations: [...days.values()] };
  });
}
