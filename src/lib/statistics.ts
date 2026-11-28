import { historyRows } from './history-projection.ts';
import type { StudyRecord, Task } from './types.ts';
export { formatRecordDuration as formatStatisticDuration } from './record-duration.ts';

export interface StatisticsGrain { unit: 'day' | 'week' | 'month' | 'quarter' | 'year'; step: number; label: string }
export interface StatisticsTask { id: string; title: string; seconds: number }
export interface StatisticsBucket { from: string; to: string; total: number; tasks: StatisticsTask[] }
export interface StatisticsRange {
  from: string; to: string; total: number; tasks: StatisticsTask[];
  sources: Record<string, number>; buckets: StatisticsBucket[]; grain: StatisticsGrain;
}
export interface StatisticsSession { period: 'week' | 'month' | 'custom'; chart: 'trend' | 'share'; from: string; to: string; detailsOpen: boolean }
const dayMs = 86_400_000;

/** 严格校验日历日期，避免月底或闰日被自动调整为下一天。 */
function parseDay(value: string): number {
  const time = Date.parse(`${value}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(time)
    || new Date(time).toISOString().slice(0, 10) !== value || value < '1000-01-01' || value > '9999-12-31') throw new Error('请选择 1000 至 9999 年之间的有效日期。');
  return time;
}

/** 日期只用于日历分组；这里使用 UTC 避免再次引入夏令时偏移。 */
function dateText(time: number): string { return new Date(time).toISOString().slice(0, 10); }

/** 返回本周或本月的完整日历范围，周一作为每周开始。 */
export function statisticsPreset(period: 'week' | 'month', today: string): [string, string] {
  const time = parseDay(today);
  const date = new Date(time);
  if (period === 'week') {
    const from = time - (date.getUTCDay() + 6) % 7 * dayMs;
    return [dateText(from), dateText(from + 6 * dayMs)];
  }
  return [dateText(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)), dateText(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0))];
}

/** 按自然周、月、季度或年切分，首尾桶保留用户实际选择的日期。 */
function nextBoundary(time: number, grain: StatisticsGrain): number {
  const date = new Date(time);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  if (grain.unit === 'day') return time + dayMs;
  if (grain.unit === 'week') return time + (7 - (date.getUTCDay() + 6) % 7) * dayMs;
  if (grain.unit === 'month') return Date.UTC(year, month + 1, 1);
  if (grain.unit === 'quarter') return Date.UTC(year, Math.floor(month / 3) * 3 + 3, 1);
  return Date.UTC(Math.floor(year / grain.step) * grain.step + grain.step, 0, 1);
}

/** 试探有限个桶，不遍历所选范围中的每一天。 */
function bucketBounds(from: number, until: number, grain: StatisticsGrain, capacity: number): { from: string; to: string }[] | null {
  const result = [];
  for (let cursor = from; cursor < until;) {
    if (result.length >= capacity) return null;
    const end = Math.min(until, nextBoundary(cursor, grain));
    result.push({ from: dateText(cursor), to: dateText(end - dayMs) });
    cursor = end;
  }
  return result;
}

/** 用真实日期分配汇总图表，保留任务身份、补时来源和负数调整。 */
export function buildStatistics(records: StudyRecord[], tasks: Pick<Task, 'id' | 'title'>[], fromText: string, toText: string, timeZone = 'system', width = 960): StatisticsRange {
  const from = parseDay(fromText);
  const until = parseDay(toText) + dayMs;
  if (until <= from) throw new Error('结束日期不能早于开始日期。');
  const capacity = Math.max(6, Math.min(32, Math.floor((Number.isFinite(width) ? width : 960) / 42)));
  const grains: StatisticsGrain[] = [
    { unit: 'day', step: 1, label: '日' }, { unit: 'week', step: 1, label: '周' },
    { unit: 'month', step: 1, label: '月' }, { unit: 'quarter', step: 1, label: '季度' },
    ...[1, 2, 5, 10, 20, 50, 100, 500, 1000, 2000, 5000].map((step) => ({ unit: 'year' as const, step, label: step === 1 ? '年' : `${step} 年` })),
  ];
  let bounds: { from: string; to: string }[] = [];
  let grain = grains[0];
  for (const candidate of grains) {
    const result = bucketBounds(from, until, candidate, capacity);
    if (result) { bounds = result; grain = candidate; break; }
  }
  const names = new Map(tasks.map((task) => [task.id, task.title]));
  const totals = new Map<string, number>();
  const sources: Record<string, number> = {};
  const bucketTotals = bounds.map(() => new Map<string, number>());
  for (const row of historyRows(records, { mode: 'date', selectedDate: '', selectedTask: '' }, timeZone)) {
    const date = row.groupDate!;
    if (date < fromText || date > toText) continue;
    const { taskId, source } = row.record;
    totals.set(taskId, (totals.get(taskId) ?? 0) + row.displaySeconds);
    sources[source] = (sources[source] ?? 0) + row.displaySeconds;
    const index = bounds.findIndex((bound) => date >= bound.from && date <= bound.to);
    if (index >= 0) bucketTotals[index].set(taskId, (bucketTotals[index].get(taskId) ?? 0) + row.displaySeconds);
  }
  const sortedTasks = [...totals].map(([id, seconds]) => ({ id, title: names.get(id) ?? '已移除的任务', seconds })).sort((a, b) => b.seconds - a.seconds || a.id.localeCompare(b.id));
  const buckets = bounds.map((bound, index) => {
    const entries = sortedTasks.filter((task) => bucketTotals[index].has(task.id)).map((task) => ({ ...task, seconds: bucketTotals[index].get(task.id)! }));
    return { ...bound, total: entries.reduce((sum, task) => sum + task.seconds, 0), tasks: entries };
  });
  return { from: fromText, to: toText, total: sortedTasks.reduce((sum, task) => sum + task.seconds, 0), tasks: sortedTasks, sources, buckets, grain };
}

/** 轴标签只表达分组日期，完整区间保留在可访问名称和悬浮提示内。 */
export function statisticsBucketLabel(bucket: StatisticsBucket, grain: StatisticsGrain): string {
  if (grain.unit === 'day' || grain.unit === 'week') return bucket.from.slice(5).replace('-', '/');
  if (grain.unit === 'month') return bucket.from.slice(0, 7).replace('-', '/');
  if (grain.unit === 'quarter') return `${bucket.from.slice(0, 4)} Q${Math.floor((Number(bucket.from.slice(5, 7)) - 1) / 3) + 1}`;
  return bucket.from.slice(0, 4) === bucket.to.slice(0, 4) ? bucket.from.slice(0, 4) : `${bucket.from.slice(0, 4)}–${bucket.to.slice(0, 4)}`;
}
