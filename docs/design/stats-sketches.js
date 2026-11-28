import { buildSketchRange, sketchBucketLabel, sketchTasks } from './stats-sketch-data.js';

const ssStyles = `
.stats-sketch{color:var(--sk-text);font:14px/1.5 'Segoe UI Variable Text','Segoe UI','Microsoft YaHei UI',sans-serif;min-width:0;width:100%}.stats-sketch *{box-sizing:border-box}.stats-sketch button,.stats-sketch input{font:inherit}.stats-sketch button{color:inherit;cursor:pointer}.stats-sketch button:focus-visible,.stats-sketch input:focus-visible,.stats-sketch [role=button]:focus-visible{outline:2px solid var(--sk-accent);outline-offset:3px}.stats-sketch button:focus:not(:focus-visible),.stats-sketch [role=button]:focus:not(:focus-visible){outline:none}
.stats-sketch .ss-header{display:flex;align-items:center;justify-content:space-between;gap:24px;margin-bottom:28px}.stats-sketch h2{font-size:26px;line-height:1.3;font-weight:600;letter-spacing:-.02em;margin:0}.stats-sketch .ss-periods,.stats-sketch .ss-switch{display:flex;gap:4px}.stats-sketch .ss-periods button,.stats-sketch .ss-switch button{border:0;min-height:36px;border-radius:5px;background:transparent;padding:6px 13px;color:var(--sk-secondary)}.stats-sketch .ss-periods button:hover,.stats-sketch .ss-switch button:hover{background:var(--sk-subtle);color:var(--sk-text)}.stats-sketch .ss-periods button[aria-pressed=true]{background:var(--sk-accent-soft);color:var(--sk-accent)}
.stats-sketch .ss-toolbar{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:24px}.stats-sketch .ss-total{display:flex;align-items:baseline;gap:12px;color:var(--sk-secondary)}.stats-sketch .ss-total strong{color:var(--sk-text);font-size:28px;font-weight:500;font-variant-numeric:tabular-nums;line-height:1.2}.stats-sketch .ss-switch{border-bottom:1px solid var(--sk-border)}.stats-sketch .ss-switch button{position:relative;border-radius:0}.stats-sketch .ss-switch button[aria-pressed=true]{color:var(--sk-accent)}.stats-sketch .ss-switch button[aria-pressed=true]:after{content:'';height:2px;background:var(--sk-accent);position:absolute;left:13px;right:13px;bottom:-1px}
.stats-sketch .ss-date-range{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:flex-end;margin:-12px 0 16px;color:var(--sk-secondary)}.stats-sketch .ss-date-range input{color:var(--sk-text);border:1px solid var(--sk-border);border-radius:5px;background:var(--sk-subtle);min-height:36px;padding:4px 8px;min-width:0}.stats-sketch .ss-range-note{color:var(--sk-secondary);font-size:12px;margin:0 0 16px}.stats-sketch .ss-error{color:var(--sk-indicatororange);font-size:13px;margin:0 0 12px}.stats-sketch .ss-body{display:grid;gap:24px;min-width:0}.stats-sketch.ss-share[data-chart=ring] .ss-body{grid-template-columns:minmax(220px,.95fr) minmax(220px,1.05fr);align-items:center;gap:40px;min-height:310px}.stats-sketch .ss-chart{min-width:0;position:relative}
.stats-sketch .ss-bar-layout{display:grid;grid-template-columns:32px minmax(0,1fr);gap:12px}.stats-sketch .ss-axis{height:240px;display:flex;flex-direction:column;justify-content:space-between;color:var(--sk-secondary);font-size:12px;text-align:right}.stats-sketch .ss-bar-area{min-width:0}.stats-sketch .ss-bars-svg{width:100%;height:240px;display:block;overflow:visible;stroke:none}.stats-sketch .ss-grid-line{stroke:var(--sk-border);stroke-width:1;vector-effect:non-scaling-stroke}.stats-sketch .ss-bar{fill:var(--sk-accent);stroke:none;opacity:.8;transition:opacity 120ms ease-out}.stats-sketch .ss-column.is-active .ss-bar,.stats-sketch .ss-column:hover .ss-bar{opacity:1;fill:var(--sk-text)}.stats-sketch .ss-column{cursor:pointer;outline:none}.stats-sketch .ss-hit{fill:transparent;stroke:none}.stats-sketch .ss-bar-labels{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;margin-top:12px;color:var(--sk-secondary);text-align:center;gap:0}.stats-sketch .ss-bar-labels span{white-space:nowrap;font-size:12px;min-width:0}
.stats-sketch .ss-tooltip{position:absolute;z-index:5;left:0;top:12px;width:244px;max-width:calc(100% - 8px);padding:12px 14px;border-radius:8px;background:var(--sk-subtle);color:var(--sk-text);box-shadow:0 6px 20px #0003;pointer-events:none;font-size:13px}.stats-sketch .ss-tooltip strong{font-size:13px;font-weight:600}.stats-sketch .ss-tooltip-total,.stats-sketch .ss-tooltip-task{display:flex;align-items:center;justify-content:space-between;gap:16px;white-space:nowrap}.stats-sketch .ss-tooltip-total{padding:7px 0 8px;margin-bottom:4px;border-bottom:1px solid var(--sk-border);color:var(--sk-secondary)}.stats-sketch .ss-tooltip-task{padding-top:5px}.stats-sketch .ss-tooltip-task span:first-child{overflow:hidden;text-overflow:ellipsis}.stats-sketch .ss-tooltip-task span:last-child{font-variant-numeric:tabular-nums;max-width:65%;white-space:normal;overflow-wrap:anywhere;text-align:right}
.stats-sketch .ss-donut{width:min(100%,290px);aspect-ratio:1;margin:auto;position:relative}.stats-sketch.ss-share .ss-donut{width:min(100%,310px)}.stats-sketch .ss-donut svg{width:100%;height:100%;display:block;overflow:visible}.stats-sketch .ss-segment{fill:none;stroke-width:22;stroke-linecap:butt;transform:rotate(-90deg);transform-origin:100px 100px;cursor:pointer;transition:opacity 120ms ease-out,stroke-width 120ms ease-out;pointer-events:stroke;outline:none}.stats-sketch .ss-segment.is-active{stroke-width:27}.stats-sketch .ss-donut-center{position:absolute;inset:27%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;text-align:center;pointer-events:none}.stats-sketch .ss-donut-center strong{color:var(--sk-text);font-size:26px;font-weight:500;white-space:normal;max-width:100%;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}.stats-sketch .ss-donut-center span{color:var(--sk-secondary);font-size:13px;white-space:nowrap}.stats-sketch .ss-donut-center small{font-size:13px;color:var(--sk-secondary);font-variant-numeric:tabular-nums}
.stats-sketch .ss-legend{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px 20px;margin-top:8px}.stats-sketch .ss-legend[hidden]{display:none}.stats-sketch .ss-task{display:flex;align-items:center;gap:9px;border:0;padding:10px 0;min-width:0;background:transparent;text-align:left}.stats-sketch .ss-task:hover .ss-task-name,.stats-sketch .ss-task.is-active .ss-task-name{color:var(--sk-accent)}.stats-sketch .ss-dot{display:block;width:9px;height:9px;border-radius:50%;flex:0 0 9px}.stats-sketch .ss-task-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500}.stats-sketch .ss-task-values{margin-left:auto;color:var(--sk-secondary);white-space:nowrap;font-variant-numeric:tabular-nums}.stats-sketch .ss-task-values b{color:var(--sk-text);font-weight:400}.stats-sketch.ss-chart .ss-task{display:grid;grid-template-columns:9px minmax(0,1fr);column-gap:8px;row-gap:3px}.stats-sketch.ss-chart .ss-task-values{grid-column:2;margin:0;font-size:12px}.stats-sketch.ss-share .ss-legend{display:flex;flex-direction:column;gap:0;margin:0}.stats-sketch.ss-share .ss-task{padding:17px 0;border-bottom:1px solid var(--sk-border)}
.stats-sketch .ss-details{margin-top:28px;border-top:1px solid var(--sk-border);padding-top:16px}.stats-sketch .ss-details summary{color:var(--sk-secondary);cursor:pointer;width:max-content}.stats-sketch .ss-source-row{display:flex;justify-content:space-between;gap:20px;padding:10px 0;color:var(--sk-secondary)}.stats-sketch .ss-source-row span:last-child{color:var(--sk-text);font-variant-numeric:tabular-nums}
@media(max-width:760px){.stats-sketch .ss-header{gap:16px;margin-bottom:24px}.stats-sketch .ss-periods button{padding:6px 9px}.stats-sketch.ss-share[data-chart=ring] .ss-body{gap:24px;grid-template-columns:minmax(200px,1fr) minmax(180px,1fr)}.stats-sketch .ss-legend{gap:8px 12px}}
@media(max-width:580px){.stats-sketch .ss-header{flex-wrap:wrap}.stats-sketch .ss-total strong{font-size:24px}.stats-sketch.ss-share[data-chart=ring] .ss-body{grid-template-columns:1fr;gap:16px}.stats-sketch.ss-share .ss-donut{width:min(100%,240px)}.stats-sketch .ss-legend{grid-template-columns:repeat(2,minmax(0,1fr))}.stats-sketch .ss-date-range{justify-content:flex-start}.stats-sketch .ss-range-note{font-size:11px}.stats-sketch .ss-bar-labels span{font-size:11px}}
@media(prefers-reduced-motion:reduce){.stats-sketch .ss-bar,.stats-sketch .ss-segment{transition:none}}
`;

/** 将示例分钟数显示为精确时分，避免分项舍入后无法相加。 */
function ssDuration(minutes) {
  const value = Math.round(minutes);
  return value < 60 ? `${value} 分钟` : value % 60 ? `${Math.floor(value / 60)} 小时 ${value % 60} 分钟` : `${value / 60} 小时`;
}

/** 用完整日期区间说明某根柱实际覆盖的天数。 */
function ssRangeText(from, to) { return from === to ? from : `${from} — ${to}`; }

/** 绘制数量受控的柱形，数值仅在悬停或键盘选择后显示。 */
function ssBarChart(sample) {
  const ceiling = Math.max(1, Math.ceil(Math.max(...sample.buckets.map((bucket) => bucket.total)) / 120) * 2);
  const step = 1000 / sample.buckets.length;
  const bars = sample.buckets.map((bucket, index) => {
    const height = bucket.total / 60 / ceiling * 232;
    return `<g class="ss-column" data-ss-bar="${index}" tabindex="0" role="button" aria-label="${ssRangeText(bucket.from, bucket.to)}，${ssDuration(bucket.total)}"><rect class="ss-bar" x="${index * step + step * .23}" y="${240 - height}" width="${step * .54}" height="${height}" rx="2"/></g>`;
  }).join('');
  const labelEvery = Math.max(1, Math.ceil(sample.buckets.length / 6));
  return `<div class="ss-bar-layout"><div class="ss-axis"><span>${ceiling}h</span><span>${ceiling / 2}h</span><span>0</span></div><div class="ss-bar-area"><svg class="ss-bars-svg" viewBox="0 0 1000 240" preserveAspectRatio="none" aria-label="所选范围按${sample.grain.label}汇总的投入"><path class="ss-grid-line" d="M0 8H1000 M0 124H1000 M0 240H1000"/>${bars}</svg><div class="ss-bar-labels">${sample.buckets.map((bucket, index) => `<span>${index % labelEvery === 0 || index === sample.buckets.length - 1 ? sketchBucketLabel(bucket, sample.grain) : ''}</span>`).join('')}</div></div></div><div class="ss-tooltip" role="status" hidden></div>`;
}

/** 圆弧颜色对应任务图例，圆心交互时展示该任务用时与份额。 */
function ssDonutChart(sample) {
  let offset = 0;
  const segments = sample.tasks.map((minutes, index) => {
    const share = minutes / sample.total * 100;
    const result = `<circle class="ss-segment" data-ss-segment="${index}" cx="100" cy="100" r="78" pathLength="100" stroke="var(--sk-series-${index + 1})" stroke-dasharray="${Math.max(0, share - .65)} ${100 - Math.max(0, share - .65)}" stroke-dashoffset="${-offset}" tabindex="0" role="button" aria-label="${sketchTasks[index]}，${ssDuration(minutes)}，占比${Number(share.toFixed(1))}%"/>`;
    offset += share;
    return result;
  }).join('');
  return `<div class="ss-donut"><svg viewBox="0 0 200 200" aria-label="所选范围各任务投入占比">${segments}</svg><div class="ss-donut-center"><strong data-ss-center-value>${ssDuration(sample.total)}</strong><span data-ss-center-label>所选范围总投入</span><small data-ss-center-share></small></div></div>`;
}

/** 挂载统计草图，示例范围与图形不查询真实应用记录。 */
export function mountStats(root, variant = 'chart') {
  let period = 'week';
  let chart = variant === 'chart' ? 'bars' : 'ring';
  let sample;
  let lastWidth = 0;
  const layout = variant === 'chart' ? 'chart' : 'share';
  root.innerHTML = `<style>${ssStyles}</style><section class="stats-sketch ss-${layout}" aria-label="学习统计草图"><header class="ss-header"><h2>学习统计</h2><div class="ss-periods" role="group" aria-label="统计范围"><button data-ss-period="week">本周</button><button data-ss-period="month">本月</button><button data-ss-period="custom">自定义</button></div></header><div class="ss-date-range" hidden><input type="date" value="2026-11-01" min="1000-01-01" max="9999-12-31" aria-label="开始日期"><span>至</span><input type="date" value="2026-11-29" min="1000-01-01" max="9999-12-31" aria-label="结束日期"></div><p class="ss-error" role="status" hidden></p><div class="ss-toolbar"><div class="ss-total"><span>总投入</span><strong data-ss-total></strong></div><div class="ss-switch" role="group" aria-label="图表形式"><button data-ss-chart="bars">趋势</button><button data-ss-chart="ring">占比</button></div></div><p class="ss-range-note"></p><div class="ss-body"><div class="ss-chart"></div><div class="ss-legend" aria-label="所选范围任务投入"></div></div><details class="ss-details"><summary>记录明细</summary><div class="ss-source-row"><span>计时记录</span><span data-ss-source="timer"></span></div><div class="ss-source-row"><span>手动补记</span><span data-ss-source="manual"></span></div><div class="ss-source-row"><span>完成补时</span><span data-ss-source="completion"></span></div></details></section>`;
  const surface = root.querySelector('.stats-sketch');
  const chartRoot = surface.querySelector('.ss-chart');

  // 悬浮某柱时展示该时段任务明细，浮层保持在图表宽度内。
  function showBucket(index, event) {
    const bucket = sample?.buckets[index];
    if (!bucket || chart !== 'bars') return;
    chartRoot.querySelectorAll('[data-ss-bar]').forEach((bar) => bar.classList.toggle('is-active', Number(bar.dataset.ssBar) === index));
    const tooltip = chartRoot.querySelector('.ss-tooltip');
    tooltip.innerHTML = `<strong>${ssRangeText(bucket.from, bucket.to)}</strong><div class="ss-tooltip-total"><span>该时段合计</span><span>${ssDuration(bucket.total)}</span></div>${sketchTasks.map((name, task) => `<div class="ss-tooltip-task"><span>${name}</span><span>${ssDuration(bucket.tasks[task])}</span></div>`).join('')}`;
    tooltip.hidden = false;
    const bounds = chartRoot.getBoundingClientRect();
    const target = chartRoot.querySelector(`[data-ss-bar="${index}"]`).getBoundingClientRect();
    const x = event?.clientX ?? target.x + target.width / 2;
    tooltip.style.left = `${Math.max(4, Math.min(bounds.width - tooltip.offsetWidth - 4, x - bounds.left + 14))}px`;
    tooltip.style.top = `${Math.max(4, Math.min(82, (event?.clientY ?? target.y) - bounds.top - 18))}px`;
  }

  // 撤去临时反馈，指针移出实际图形后不保留上一项内容。
  function clearFeedback() {
    chartRoot.querySelectorAll('.is-active').forEach((node) => node.classList.remove('is-active'));
    chartRoot.querySelector('.ss-tooltip')?.setAttribute('hidden', '');
    surface.querySelectorAll('[data-ss-task]').forEach((node) => node.classList.remove('is-active'));
    if (chart === 'ring') emphasize(null);
  }

  // 圆环弧段与图例双向反馈，颜色只表示同一个任务的对应关系。
  function emphasize(index) {
    surface.querySelectorAll('[data-ss-segment]').forEach((segment) => {
      const active = Number(segment.dataset.ssSegment) === index;
      segment.classList.toggle('is-active', active);
      segment.style.opacity = index === null || active ? '1' : '.25';
    });
    surface.querySelectorAll('[data-ss-task]').forEach((task) => task.classList.toggle('is-active', Number(task.dataset.ssTask) === index));
    const center = surface.querySelector('[data-ss-center-value]');
    if (!center) return;
    center.textContent = ssDuration(index === null ? sample.total : sample.tasks[index]);
    surface.querySelector('[data-ss-center-label]').textContent = index === null ? '所选范围总投入' : sketchTasks[index];
    surface.querySelector('[data-ss-center-share]').textContent = index === null ? '' : `${Number((sample.tasks[index] / sample.total * 100).toFixed(1))}%`;
  }

  // 依据选区生成同源样例，范围较大时自动改变汇总单位。
  function render() {
    const inputs = surface.querySelectorAll('.ss-date-range input');
    const range = period === 'week' ? ['2026-11-23', '2026-11-29'] : period === 'month' ? ['2026-11-01', '2026-11-30'] : [inputs[0].value, inputs[1].value];
    surface.querySelector('.ss-date-range').hidden = period !== 'custom';
    surface.querySelectorAll('[data-ss-period]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.ssPeriod === period)));
    const error = surface.querySelector('.ss-error');
    try { sample = buildSketchRange(...range, Math.max(200, surface.clientWidth - 44)); error.hidden = true; }
    catch (cause) { error.hidden = false; error.textContent = cause.message; return; }
    surface.dataset.chart = chart;
    surface.dataset.grain = sample.grain.unit;
    surface.dataset.bucketCount = String(sample.buckets.length);
    surface.querySelector('[data-ss-total]').textContent = ssDuration(sample.total);
    surface.querySelector('.ss-total').style.visibility = chart === 'ring' ? 'hidden' : 'visible';
    surface.querySelector('.ss-range-note').textContent = `${ssRangeText(...range)}${chart === 'bars' ? ` · 按${sample.grain.label}汇总` : ''}`;
    chartRoot.innerHTML = chart === 'bars' ? ssBarChart(sample) : ssDonutChart(sample);
    surface.querySelectorAll('[data-ss-chart]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.ssChart === chart)));
    const legend = surface.querySelector('.ss-legend');
    legend.hidden = chart === 'bars';
    legend.innerHTML = chart === 'bars' ? '' : sketchTasks.map((name, index) => `<button class="ss-task" data-ss-task="${index}" aria-label="${name}，${ssDuration(sample.tasks[index])}，占比${Number((sample.tasks[index] / sample.total * 100).toFixed(1))}%"><i class="ss-dot" style="background:var(--sk-series-${index + 1})" aria-hidden="true"></i><span class="ss-task-name">${name}</span><span class="ss-task-values"><b>${ssDuration(sample.tasks[index])}</b>　${Number((sample.tasks[index] / sample.total * 100).toFixed(1))}%</span></button>`).join('');
    const sources = [Math.floor(sample.total * .75), Math.floor(sample.total / 12)];
    sources.push(sample.total - sources[0] - sources[1]);
    surface.querySelectorAll('[data-ss-source]').forEach((node, index) => node.textContent = ssDuration(sources[index]));
  }

  // 只有指针命中图形或键盘聚焦时展示内容，空白区立即恢复总览。
  function interact(event) {
    const bar = event.target.closest('[data-ss-bar]');
    const task = event.target.closest('[data-ss-segment],[data-ss-task]');
    if (bar) showBucket(Number(bar.dataset.ssBar), event);
    else if (task) emphasize(Number(task.dataset.ssSegment ?? task.dataset.ssTask));
    else clearFeedback();
  }

  // 点击只切换范围或临时查看图形，不固定悬浮内容。
  function handleClick(event) {
    const range = event.target.closest('[data-ss-period]');
    const shape = event.target.closest('[data-ss-chart]');
    if (range || shape) { if (range) period = range.dataset.ssPeriod; else chart = shape.dataset.ssChart; render(); return; }
    const target = event.target.closest('[data-ss-bar],[data-ss-segment],[data-ss-task]');
    if (target) interact(event);
  }

  // 指针或键盘离开图表时，无条件清理提示与高亮。
  function handleLeave() { clearFeedback(); }

  // 从实际柱形、圆弧或图例移出便清理，不把整列空白算作悬停范围。
  function handleShapeOut(event) {
    const shape = event.target.closest('[data-ss-bar],[data-ss-segment],[data-ss-task]');
    if (shape && !shape.contains(event.relatedTarget)) clearFeedback();
  }

  // Escape 清理反馈，回车和空格仍可查看聚焦的 SVG 图形。
  function handleKey(event) {
    if (event.key === 'Escape') clearFeedback();
    else if ((event.key === 'Enter' || event.key === ' ') && event.target.closest('[data-ss-bar],[data-ss-segment]')) { event.preventDefault(); interact(event); }
  }

  surface.addEventListener('click', handleClick);
  surface.addEventListener('change', render);
  surface.addEventListener('pointermove', interact);
  surface.addEventListener('pointerover', interact);
  surface.addEventListener('pointerout', handleShapeOut);
  surface.addEventListener('focusin', interact);
  surface.addEventListener('pointerleave', handleLeave);
  surface.addEventListener('focusout', handleLeave);
  surface.addEventListener('keydown', handleKey);
  const observer = new ResizeObserver(() => { const width = Math.floor(surface.clientWidth / 42); if (width > 0 && width !== lastWidth) { lastWidth = width; render(); } });
  observer.observe(surface);
  render();

  // 草图切换时释放监听和尺寸观察，不留下后台更新。
  function destroy() {
    observer.disconnect();
    surface.removeEventListener('click', handleClick);
    surface.removeEventListener('change', render);
    surface.removeEventListener('pointermove', interact);
    surface.removeEventListener('pointerover', interact);
    surface.removeEventListener('pointerout', handleShapeOut);
    surface.removeEventListener('focusin', interact);
    surface.removeEventListener('pointerleave', handleLeave);
    surface.removeEventListener('focusout', handleLeave);
    surface.removeEventListener('keydown', handleKey);
    root.replaceChildren();
  }
  return { destroy };
}
