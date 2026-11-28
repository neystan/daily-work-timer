export const sketchTasks = ['后端学习', '学习 pi', 'leetcode', '阅读'];
const dayMs = 86_400_000;
const anchor = Date.UTC(2026, 10, 23);
const week = [[60, 30, 30, 0], [90, 30, 30, 30], [120, 60, 30, 30], [30, 30, 30, 30], [120, 90, 60, 30], [90, 60, 30, 0], [90, 60, 90, 60]];
const weekTotals = sketchTasks.map((_, task) => week.reduce((sum, day) => sum + day[task], 0));

/** 校验草图日期范围，避免无效日期被自动挪到下个月。 */
function parseDay(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('请选择完整日期。');
  const time = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value || value < '1000-01-01' || value > '9999-12-31') throw new Error('日期范围支持 1000 至 9999 年。');
  return time;
}

/** 将示例日期边界转回无时区歧义的日历文本。 */
function dateText(time) { return new Date(time).toISOString().slice(0, 10); }

/** 用七日样例前缀和计算任意天数，跨多年也不逐天遍历。 */
function prefix(days, task) {
  const cycles = Math.floor(days / 7);
  const remaining = days - cycles * 7;
  return cycles * weekTotals[task] + week.slice(0, remaining).reduce((sum, row) => sum + row[task], 0);
}

/** 汇总同一套示例日数据，任务、柱图与圆环使用同一口径。 */
function sumTasks(from, until) {
  const start = Math.round((from - anchor) / dayMs);
  const end = Math.round((until - anchor) / dayMs);
  return sketchTasks.map((_, task) => prefix(end, task) - prefix(start, task));
}

/** 找到当前时间段下一边界，首尾柱按实际选择范围裁切。 */
function nextBoundary(time, grain) {
  const date = new Date(time);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  if (grain.unit === 'day') return time + dayMs;
  if (grain.unit === 'week') return time + (7 - (date.getUTCDay() + 6) % 7) * dayMs;
  if (grain.unit === 'month') return Date.UTC(year, month + 1, 1);
  if (grain.unit === 'quarter') return Date.UTC(year, Math.floor(month / 3) * 3 + 3, 1);
  return Date.UTC(Math.floor(year / grain.step) * grain.step + grain.step, 0, 1);
}

/** 最多尝试容量加一的分组，避免较大范围生成海量柱子。 */
function groupRange(from, until, grain, capacity) {
  const groups = [];
  for (let cursor = from; cursor < until; ) {
    if (groups.length >= capacity) return null;
    const end = Math.min(until, nextBoundary(cursor, grain));
    const tasks = sumTasks(cursor, end);
    groups.push({ from: dateText(cursor), to: dateText(end - dayMs), tasks, total: tasks.reduce((sum, value) => sum + value, 0) });
    cursor = end;
  }
  return groups;
}

/** 按图表宽度自动聚合为日、周、月、季度、年或多年，最多三十二柱。 */
export function buildSketchRange(fromText, toText, width = 960) {
  const from = parseDay(fromText);
  const until = parseDay(toText) + dayMs;
  if (until <= from) throw new Error('结束日期不能早于开始日期。');
  const capacity = Math.max(6, Math.min(32, Math.floor((Number.isFinite(width) ? width : 960) / 42)));
  const grains = [{ unit: 'day', label: '日' }, { unit: 'week', label: '周' }, { unit: 'month', label: '月' }, { unit: 'quarter', label: '季度' }, ...[1, 2, 5, 10, 20, 50, 100, 500, 1000, 2000, 5000].map((step) => ({ unit: 'year', step, label: step === 1 ? '年' : `${step} 年` }))];
  for (const grain of grains) {
    const buckets = groupRange(from, until, grain, capacity);
    if (buckets) {
      const tasks = sumTasks(from, until);
      return { from: fromText, to: toText, tasks, total: tasks.reduce((sum, value) => sum + value, 0), buckets, grain, capacity };
    }
  }
  throw new Error('所选范围暂时无法显示。');
}

/** 轴上只标时间单位，完整首尾日期留在悬浮信息中。 */
export function sketchBucketLabel(bucket, grain) {
  if (grain.unit === 'day' || grain.unit === 'week') return bucket.from.slice(5).replace('-', '/');
  if (grain.unit === 'month') return bucket.from.slice(0, 7).replace('-', '/');
  if (grain.unit === 'quarter') return `${bucket.from.slice(0, 4)} Q${Math.floor((Number(bucket.from.slice(5, 7)) - 1) / 3) + 1}`;
  return bucket.from.slice(0, 4) === bucket.to.slice(0, 4) ? bucket.from.slice(0, 4) : `${bucket.from.slice(0, 4)}–${bucket.to.slice(0, 4)}`;
}
