<script lang="ts">
  import { untrack } from 'svelte';
  import type { StudyRecord, Task } from '../lib/types';
  import { calendarDay } from '../lib/calendar-clock';
  import { zonedDate } from '../lib/time-zone';
  import { buildStatistics, formatStatisticDuration, statisticsBucketLabel, statisticsPreset } from '../lib/statistics';
  import type { StatisticsRange, StatisticsSession } from '../lib/statistics';

  let { records, tasks, timeZone, loaded, session, onrangechange }: { records: StudyRecord[]; tasks: Task[]; timeZone: string; loaded: boolean; session?: StatisticsSession; onrangechange?: (from: string, to: string) => void } = $props();
  const initial = untrack(() => session);
  let period = $state<StatisticsSession['period']>(initial?.period ?? 'week');
  let chart = $state<StatisticsSession['chart']>(initial?.chart ?? 'trend');
  let from = $state(initial?.from ?? untrack(() => zonedDate(Date.now(), timeZone)));
  let to = $state(initial?.to ?? untrack(() => zonedDate(Date.now(), timeZone)));
  let width = $state(960);
  let activeBucket = $state<number | null>(null);
  let activeTask = $state<string | null>(null);
  const today = $derived(zonedDate($calendarDay.now, timeZone));
  const range = $derived(period === 'custom' ? [from, to] : statisticsPreset(period, today));
  const projection = $derived.by(() => {
    try { return { data: buildStatistics(records, tasks, range[0], range[1], timeZone, width - 44), error: '' }; }
    catch (error) { return { data: null, error: error instanceof Error ? error.message : '日期范围无法显示。' }; }
  });
  const data = $derived(projection.data);
  const positiveTasks = $derived(data?.tasks.filter((task) => task.seconds > 0) ?? []);
  const negativeShares = $derived(data?.tasks.some((task) => task.seconds < 0) ?? false);
  const activeShare = $derived(data?.tasks.find((task) => task.id === activeTask));
  const taskIdentities = $derived([...new Set([...tasks.map((task) => task.id), ...records.map((record) => record.taskId)])].sort());
  const highest = $derived(Math.max(0, ...data?.buckets.map((bucket) => bucket.total) ?? []));
  const lowest = $derived(Math.min(0, ...data?.buckets.map((bucket) => bucket.total) ?? []));
  const magnitude = $derived(Math.max(1, Math.abs(highest), Math.abs(lowest)));
  const unit = $derived(10 ** Math.floor(Math.log10(magnitude)));
  const maximum = $derived(highest === 0 && lowest < 0 ? 0 : Math.max(unit, Math.ceil(highest / unit) * unit));
  const minimum = $derived(Math.floor(lowest / unit) * unit);
  const span = $derived(Math.max(1, maximum - minimum));
  const zero = $derived(240 - (0 - minimum) / span * 232);
  const tooltip = $derived(activeBucket === null ? null : data?.buckets[activeBucket]);
  const tooltipLeft = $derived(data && activeBucket !== null ? Math.max(0, Math.min(Math.max(0, width - 290), 44 + (activeBucket + .5) / data.buckets.length * (width - 44) - 140)) : 0);
  $effect(() => { const [start, end] = range; untrack(() => onrangechange?.(start, end)); clearFeedback(); });

  /** 保存图表范围与形式，主窗口重建时恢复用户正在查看的统计。 */
  export function snapshot(): Omit<StatisticsSession, 'detailsOpen'> { return { period, chart, from, to }; }

  /** 切换范围或图形时清理旧提示，防止提示引用上一次分组。 */
  function clearFeedback() { activeBucket = null; activeTask = null; }

  /** 自定义范围继承当前日历范围，避免切换后突然跳到无关日期。 */
  function choosePeriod(next: StatisticsSession['period']) {
    if (next === 'custom' && period !== 'custom') [from, to] = range;
    period = next; clearFeedback();
  }

  /** 图形只在悬停或键盘聚焦时反馈，点击不锁定提示。 */
  function shapeKey(event: KeyboardEvent, index?: number, task?: string) {
    if (event.key === 'Escape') clearFeedback();
    else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activeBucket = index ?? null; activeTask = task ?? null; }
  }

  /** 任务颜色按身份稳定分配，同名任务仍拥有独立的图例与扇区。 */
  function taskColor(id: string): string {
    const index = Math.max(0, taskIdentities.indexOf(id));
    return `var(--statistics-series-${index % 8})`;
  }

  /** 将任务净投入按累计百分比分配到圆环，零值任务不制造可点击空弧。 */
  function shareOffset(value: StatisticsRange, id: string): number {
    let sum = 0;
    for (const task of value.tasks) { if (task.id === id) break; sum += Math.max(0, task.seconds); }
    return value.total > 0 ? -sum / value.total * 100 : 0;
  }
</script>

<section class="statistics" bind:clientWidth={width} aria-label="学习统计" data-chart={chart} data-grain={data?.grain.unit} data-bucket-count={data?.buckets.length}>
  <div class="range-controls">
    <div class="periods" role="group" aria-label="统计范围">
      {#each [{ id: 'week' as const, label: '本周' }, { id: 'month' as const, label: '本月' }, { id: 'custom' as const, label: '自定义' }] as item}
        <button type="button" aria-pressed={period === item.id} onclick={() => choosePeriod(item.id)}>{item.label}</button>
      {/each}
    </div>
    {#if period === 'custom'}
      <div class="date-range"><input class="field" type="date" min="1000-01-01" max="9999-12-31" aria-label="统计开始日期" bind:value={from} onchange={clearFeedback} /><span>至</span><input class="field" type="date" min="1000-01-01" max="9999-12-31" aria-label="统计结束日期" bind:value={to} onchange={clearFeedback} /></div>
    {/if}
  </div>
  {#if projection.error}<p class="range-error" role="status">{projection.error}</p>{/if}
  {#if !loaded}<p class="chart-empty" role="status">正在读取记录…</p>
  {:else if data}
    <div class="chart-toolbar">
      <div class="total" class:quiet-total={chart === 'share'}><span>总投入</span><strong>{formatStatisticDuration(data.total)}</strong></div>
      <div class="chart-switch" role="group" aria-label="图表形式"><button type="button" aria-pressed={chart === 'trend'} onclick={() => { chart = 'trend'; clearFeedback(); }}>趋势</button><button type="button" aria-pressed={chart === 'share'} onclick={() => { chart = 'share'; clearFeedback(); }}>占比</button></div>
    </div>
    <p class="range-caption">{data.from} — {data.to}{#if chart === 'trend'} · 按{data.grain.label}汇总{/if}</p>
    {#if chart === 'trend'}
      <div class="trend-chart">
        <div class="bar-layout"><div class="axis" aria-hidden="true"><span>{Math.round(maximum / 36) / 100}h</span><span>{Math.round((maximum + minimum) / 72) / 100}h</span><span>{Math.round(minimum / 36) / 100}h</span></div>
          <div class="bar-area"><svg class="bars" viewBox="0 0 1000 240" preserveAspectRatio="none" aria-label={`所选范围按${data.grain.label}汇总的投入`}>
            <path class="grid-line" d="M0 8H1000 M0 124H1000 M0 240H1000" />
            {#if minimum < 0}<path class="zero-line" d={`M0 ${zero}H1000`} />{/if}
            {#each data.buckets as bucket, index (`${bucket.from}/${bucket.to}`)}
              {@const step = 1000 / data.buckets.length}
              {@const y = 240 - (bucket.total - minimum) / span * 232}
              <rect class="bar" class:active={activeBucket === index} class:negative={bucket.total < 0} data-statistics-bar={index} x={index * step + step * .23} y={Math.min(zero, y)} width={step * .54} height={Math.abs(y - zero)} rx="2" tabindex="0" role="button" aria-label={`${bucket.from} 至 ${bucket.to}，${formatStatisticDuration(bucket.total)}`} onpointerenter={() => activeBucket = index} onpointerleave={clearFeedback} onfocus={() => activeBucket = index} onblur={clearFeedback} onkeydown={(event) => shapeKey(event, index)} />
            {/each}
          </svg>
          <div class="bar-labels" aria-hidden="true">{#each data.buckets as bucket, index}<span>{index % Math.max(1, Math.ceil(data.buckets.length / 6)) === 0 || index === data.buckets.length - 1 ? statisticsBucketLabel(bucket, data.grain) : ''}</span>{/each}</div>
          </div>
        </div>
        {#if tooltip}<div class="chart-tooltip" role="status" style:left={`${tooltipLeft}px`}><strong>{tooltip.from}{#if tooltip.to !== tooltip.from} — {tooltip.to}{/if}</strong><div class="tooltip-total"><span>总投入</span><span>{formatStatisticDuration(tooltip.total)}</span></div>{#each tooltip.tasks as task (task.id)}<div class="tooltip-task"><span>{task.title}</span><span>{formatStatisticDuration(task.seconds)}</span></div>{/each}</div>{/if}
        {#if !data.tasks.length}<p class="no-records">这段时间还没有记录</p>{/if}
      </div>
    {:else if negativeShares}
      <div class="chart-empty">所选范围含负数时长调整，无法表示为占比。<button class="text-button" type="button" onclick={() => { chart = 'trend'; clearFeedback(); }}>查看趋势</button></div>
    {:else if data.total <= 0}
      <p class="chart-empty">这段时间还没有投入记录</p>
    {:else}
      <div class="share-layout">
        <div class="donut"><svg viewBox="0 0 200 200" aria-label="所选范围各任务投入占比">
          {#each positiveTasks as task (task.id)}
            {@const share = task.seconds / data.total * 100}
            <circle class="segment" class:active={activeTask === task.id} class:dimmed={activeTask !== null && activeTask !== task.id} data-statistics-segment={task.id} cx="100" cy="100" r="78" pathLength="100" stroke={taskColor(task.id)} stroke-dasharray={`${Math.max(0, share - (positiveTasks.length > 1 ? .6 : 0))} ${100 - Math.max(0, share - (positiveTasks.length > 1 ? .6 : 0))}`} stroke-dashoffset={shareOffset(data, task.id)} tabindex="0" role="button" aria-label={`${task.title}，${formatStatisticDuration(task.seconds)}，占比${Number(share.toFixed(1))}%`} onpointerenter={() => activeTask = task.id} onpointerleave={clearFeedback} onfocus={() => activeTask = task.id} onblur={clearFeedback} onkeydown={(event) => shapeKey(event, undefined, task.id)} />
          {/each}
        </svg><div class="donut-center"><strong>{formatStatisticDuration(activeShare?.seconds ?? data.total)}</strong><span>{activeShare?.title ?? '所选范围总投入'}</span>{#if activeShare}<small>{Number((activeShare.seconds / data.total * 100).toFixed(1))}%</small>{/if}</div></div>
        <div class="task-shares" aria-label="所选范围任务投入">{#each positiveTasks as task (task.id)}<button class="task-share" class:active={activeTask === task.id} class:dimmed={activeTask !== null && activeTask !== task.id} type="button" data-statistics-task={task.id} aria-label={`${task.title}，${formatStatisticDuration(task.seconds)}，占比${Number((task.seconds / data.total * 100).toFixed(1))}%`} onpointerenter={() => activeTask = task.id} onpointerleave={clearFeedback} onfocus={() => activeTask = task.id} onblur={clearFeedback} onkeydown={(event) => shapeKey(event, undefined, task.id)}><i style:background={taskColor(task.id)} aria-hidden="true"></i><span class="task-name">{task.title}</span><span class="task-value">{formatStatisticDuration(task.seconds)}<small>{Number((task.seconds / data.total * 100).toFixed(1))}%</small></span></button>{/each}</div>
      </div>
    {/if}
    <details class="source-details"><summary>时长来源</summary>{#each [{ id: 'timer', label: '计时记录' }, { id: 'manual', label: '手动补记' }, { id: 'completion', label: '完成补时' }, { id: 'adjustment', label: '时长调整' }] as source}{#if data.sources[source.id] !== undefined}<div class="source-row"><span>{source.label}</span><span>{formatStatisticDuration(data.sources[source.id])}</span></div>{/if}{/each}</details>
  {/if}
</section>

<style>
  .statistics { min-width: 0; }
  .range-controls, .chart-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
  .range-controls { margin-bottom: 28px; flex-wrap: wrap; }
  .periods, .chart-switch { display: flex; gap: 4px; }
  .periods button, .chart-switch button { min-height: 36px; border: 0; padding: 6px 13px; color: var(--ink-secondary); background: transparent; border-radius: 5px; }
  .periods button:hover, .chart-switch button:hover { background: var(--panel); color: var(--ink); }
  .periods button[aria-pressed='true'] { background: var(--sage-soft); color: var(--sage); }
  .chart-switch { border-bottom: 1px solid var(--rule); }
  .chart-switch button { position: relative; border-radius: 0; }
  .chart-switch button[aria-pressed='true'] { color: var(--sage); }
  .chart-switch button[aria-pressed='true']::after { content: ''; height: 2px; background: var(--sage); position: absolute; left: 13px; right: 13px; bottom: -1px; }
  .statistics button:focus-visible, .bar:focus-visible, .segment:focus-visible { outline: 2px solid var(--focus); outline-offset: 3px; }
  .date-range { display: flex; align-items: center; gap: 10px; color: var(--ink-secondary); }
  .date-range input { min-width: 0; width: 150px; min-height: 36px; padding: 4px 8px; }
  .range-error { color: var(--danger); margin: 0 0 16px; }
  .total { display: flex; align-items: baseline; gap: 12px; color: var(--ink-secondary); }
  .total strong { font-size: 26px; font-weight: 500; color: var(--ink); font-variant-numeric: tabular-nums; }
  .quiet-total { visibility: hidden; }
  .range-caption { color: var(--ink-secondary); margin: 16px 0 24px; font-size: 12px; }
  .trend-chart { min-width: 0; position: relative; }
  .bar-layout { display: grid; grid-template-columns: 42px minmax(0, 1fr); gap: 12px; }
  .axis { height: 240px; display: flex; flex-direction: column; justify-content: space-between; text-align: right; font-size: 12px; color: var(--ink-secondary); }
  .bar-area { min-width: 0; }
  .bars { width: 100%; height: 240px; display: block; overflow: visible; stroke: none; }
  .grid-line { stroke: var(--rule); stroke-width: 1; vector-effect: non-scaling-stroke; }
  .zero-line { stroke: var(--ink-secondary); stroke-width: 1; vector-effect: non-scaling-stroke; }
  .bar { fill: var(--sage); opacity: .8; stroke: none; cursor: pointer; transition: opacity 120ms ease-out; }
  .bar.active, .bar:hover { opacity: 1; fill: var(--ink); }
  .bar.negative { fill: var(--overtime); }
  .bar-labels { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; margin-top: 12px; color: var(--ink-secondary); text-align: center; font-size: 12px; }
  .bar-labels span { white-space: nowrap; min-width: 0; }
  .chart-tooltip { position: absolute; z-index: 5; top: 12px; width: 280px; max-width: calc(100% - 8px); padding: 12px 14px; border-radius: 8px; background: var(--panel); color: var(--ink); box-shadow: var(--shadow-float); pointer-events: none; font-size: 13px; }
  .chart-tooltip strong { font-size: 13px; font-weight: 600; }
  .tooltip-total, .tooltip-task { display: flex; justify-content: space-between; gap: 16px; }
  .tooltip-total { color: var(--ink-secondary); padding: 7px 0 8px; margin-bottom: 4px; border-bottom: 1px solid var(--rule); }
  .tooltip-task { padding-top: 5px; }
  .tooltip-task span:first-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tooltip-task span:last-child, .tooltip-total span:last-child { flex: 0 0 auto; white-space: nowrap; text-align: right; font-variant-numeric: tabular-nums; }
  .no-records { position: absolute; inset: 100px 0 auto 54px; text-align: center; color: var(--ink-secondary); pointer-events: none; }
  .chart-empty { min-height: 270px; display: flex; align-items: center; justify-content: center; gap: 12px; color: var(--ink-secondary); }
  .share-layout { display: grid; grid-template-columns: minmax(220px, .95fr) minmax(220px, 1.05fr); gap: 40px; align-items: center; min-height: 310px; }
  .donut { width: min(100%, 310px); aspect-ratio: 1; margin: auto; position: relative; }
  .donut svg { width: 100%; height: 100%; display: block; overflow: visible; }
  .segment { fill: none; stroke-width: 22; stroke-linecap: butt; transform: rotate(-90deg); transform-origin: 100px 100px; cursor: pointer; transition: opacity 120ms ease-out, stroke-width 120ms ease-out; pointer-events: stroke; }
  .segment.active { stroke-width: 27; }
  .dimmed { opacity: .38; }
  .donut-center { position: absolute; inset: 27%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 5px; text-align: center; pointer-events: none; }
  .donut-center strong { font-size: 25px; font-weight: 500; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
  .donut-center span { font-size: 13px; color: var(--ink-secondary); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .donut-center small { font-size: 13px; color: var(--ink-secondary); }
  .task-shares { min-width: 0; max-height: 350px; overflow-y: auto; }
  .task-share { display: flex; align-items: center; gap: 9px; width: 100%; min-width: 0; min-height: 58px; border: 0; border-bottom: 1px solid var(--rule); padding: 12px 0; background: transparent; text-align: left; color: var(--ink); transition: opacity 120ms ease-out; }
  .task-share i { display: block; width: 9px; height: 9px; flex: 0 0 9px; border-radius: 50%; }
  .task-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .task-share.active .task-name { color: var(--sage); }
  .task-value { margin-left: auto; flex: 0 0 auto; text-align: right; font-variant-numeric: tabular-nums; }
  .task-value small { display: block; margin-top: 2px; font-size: 12px; color: var(--ink-secondary); }
  .source-details { margin-top: 28px; padding-top: 16px; border-top: 1px solid var(--rule); color: var(--ink-secondary); }
  .source-details summary { cursor: pointer; width: max-content; }
  .source-row { display: flex; justify-content: space-between; gap: 20px; padding: 10px 0; }
  .source-row span:last-child { color: var(--ink); font-variant-numeric: tabular-nums; }
  @container main-window (max-width: 900px) { .share-layout { gap: 24px; } .total strong { font-size: 23px; } }
  @container main-window (max-width: 660px) { .share-layout { grid-template-columns: 1fr; gap: 16px; } .donut { width: min(100%, 250px); } .date-range { width: 100%; } .date-range input { flex: 1; } .chart-toolbar { gap: 8px; } .total { gap: 8px; flex-wrap: wrap; } .total strong { font-size: 21px; } .task-shares { max-height: 250px; } }
  @media (prefers-reduced-motion: reduce) { .bar, .segment, .task-share { transition: none; } }
</style>
