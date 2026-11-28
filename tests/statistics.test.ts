import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStatistics, statisticsPreset, formatStatisticDuration } from '../src/lib/statistics.ts';
import { projectRunningHistory } from '../src/lib/history-projection.ts';
import type { StudyRecord } from '../src/lib/types.ts';

const tasks = [{ id: 'one', title: '同名任务' }, { id: 'two', title: '同名任务' }];
const records: StudyRecord[] = [
  { id: 'a', taskId: 'one', startedAt: '2026-11-27T23:59:30Z', durationSeconds: 120, source: 'timer' },
  { id: 'b', taskId: 'two', startedAt: '2026-11-28T10:00:00Z', durationSeconds: 100, source: 'completion' },
  { id: 'c', taskId: 'one', startedAt: '2026-11-28T11:00:00Z', durationSeconds: -20, source: 'adjustment' },
];

test('统计按真实日期切分，保留同名任务身份、来源与正负修正', () => {
  const data = buildStatistics(records, tasks, '2026-11-28', '2026-11-28', 'UTC');
  assert.equal(data.total, 170);
  assert.deepEqual(data.tasks.map((task) => [task.id, task.seconds]), [['two', 100], ['one', 70]]);
  assert.deepEqual(data.sources, { adjustment: -20, completion: 100, timer: 90 });
  assert.equal(data.buckets.length, 1);
  assert.equal(data.buckets[0].total, 170);
});

test('宽范围按可用宽度自动汇总，桶精确覆盖首尾且不丢失投入', () => {
  for (const [from, to] of [['2026-11-01', '2026-11-30'], ['2020-02-10', '2026-11-28'], ['1000-01-01', '9999-12-31']]) {
    for (const width of [300, 1400]) {
      const data = buildStatistics(records, tasks, from, to, 'UTC', width);
      assert.ok(data.buckets.length <= Math.min(32, Math.max(6, Math.floor(width / 42))));
      assert.equal(data.buckets[0].from, from);
      assert.equal(data.buckets.at(-1)?.to, to);
      assert.equal(data.buckets.reduce((sum, bucket) => sum + bucket.total, 0), data.total);
    }
  }
});

test('自然周从周一开始，月范围处理闰年；无效范围明确拒绝', () => {
  assert.deepEqual(statisticsPreset('week', '2026-11-29'), ['2026-11-23', '2026-11-29']);
  assert.deepEqual(statisticsPreset('month', '2024-02-20'), ['2024-02-01', '2024-02-29']);
  assert.throws(() => buildStatistics([], [], '2026-02-30', '2026-03-01'));
  assert.throws(() => buildStatistics([], [], '2026-11-29', '2026-11-28'));
  assert.equal(formatStatisticDuration(-61), '−1 分钟 1 秒');
  assert.equal(formatStatisticDuration(4), '4 秒');
});

test('未保存运行片段跨时区午夜只计入相应日期，不改变原记录', () => {
  const record: StudyRecord = { id: 'live', taskId: 'one', startedAt: '2026-11-28T04:59:30Z', durationSeconds: 15, source: 'timer' };
  const projected = projectRunningHistory([record], 'live', Date.parse('2026-11-28T04:59:45Z'), 30, 'America/New_York');
  assert.equal(record.durationSeconds, 15);
  assert.equal(projected[0].id, record.id);
  assert.equal(projected[0].allocations?.length, 2);
  assert.equal(new Set(projected[0].allocations?.map((part) => part.date)).size, 2);
  assert.equal(buildStatistics(projected, tasks, '2026-11-27', '2026-11-27', 'America/New_York').total, 30);
  assert.equal(buildStatistics(projected, tasks, '2026-11-28', '2026-11-28', 'America/New_York').total, 15);
  assert.equal(projectRunningHistory([record], null, Date.now(), 30)[0], record);
});
