<!-- Intent: 看清提醒、置顶与本地数据操作；Hierarchy: 设置行为主体、说明次之；Palette: 纸白石墨苔绿；Depth: 页线与轻微表面变化；Surfaces: 同温度近白账页；Typography: 18/14/12 层次；Spacing: 4px 网格、24px 分组、44px 交互入口。 -->
<script lang="ts">
  import { tick } from 'svelte';
  import { ArrowDownToLine, ArrowUpFromLine, Globe2, Pin, Volume2 } from '@lucide/svelte';
  import Button from './Button.svelte';
  import { availableTimeZones, systemTimeZone, timeZoneLabel } from '../lib/time-zone';

  let { soundEnabled, pinned, timeZone = 'system', pending = false, dataFile = '', nativeMode = false, onsoundchange, onpinchange, ontimezonechange, onexport, onimport }: {
    soundEnabled: boolean;
    pinned: boolean;
    timeZone?: string;
    pending?: boolean;
    dataFile?: string;
    nativeMode?: boolean;
    onsoundchange: (value: boolean) => void;
    onpinchange: (value: boolean) => void;
    ontimezonechange: (value: string) => void | Promise<unknown>;
    onexport: () => void;
    onimport: () => void;
  } = $props();
  let zoneSearch = $state('');
  const zones = availableTimeZones();
  const computerZone = systemTimeZone();
  const filteredZones = $derived(zones.filter((zone) => zone === timeZone || timeZoneLabel(zone).toLowerCase().includes(zoneSearch.trim().toLowerCase())));

  async function changeTimeZone(event: Event) {
    const select = event.currentTarget as HTMLSelectElement;
    try { await ontimezonechange(select.value); }
    finally {
      // A failed save leaves the confirmed prop unchanged, so reset the native control explicitly.
      await tick();
      select.value = timeZone;
    }
  }
</script>

<section class="settings-view" aria-labelledby="settings-title">
  <header class="view-header"><p class="eyebrow">让工具配合你的节奏</p><h1 id="settings-title">设置</h1><p class="muted">保留需要的提醒，其余时间安静陪伴。</p></header>

  <section class="settings-section" aria-labelledby="preferences-title">
    <h2 id="preferences-title">计时偏好</h2>
    <div class="setting-row">
      <span class="setting-icon"><Volume2 size={20} strokeWidth={1.5} /></span>
      <div class="setting-copy"><h3 id="sound-label">声音提醒</h3><p id="sound-description">达到目标时，重复播放三遍提示音。</p></div>
      <button class="switch" type="button" role="switch" disabled={pending} aria-checked={soundEnabled} aria-labelledby="sound-label" aria-describedby="sound-description" onclick={() => onsoundchange(!soundEnabled)}><span class="switch-track"><span class="switch-thumb"></span></span><span class="switch-state" aria-hidden="true">{soundEnabled ? '已开启' : '已关闭'}</span></button>
    </div>
    <div class="setting-row time-zone-row">
      <span class="setting-icon"><Globe2 size={20} strokeWidth={1.5} /></span>
      <div class="setting-copy"><h3 id="time-zone-label">日期与时区</h3><p id="time-zone-description">按此时区划分每天、每周与历史日期。已有记录的实际时间和时长保持不变。</p></div>
      <div class="time-zone-controls">
        <label class="sr-only" for="time-zone-search">搜索城市或时区</label>
        <input class="field" id="time-zone-search" type="search" placeholder="搜索城市或时区" bind:value={zoneSearch} disabled={pending} />
        <select class="field" id="time-zone-select" value={timeZone} disabled={pending} aria-labelledby="time-zone-label" aria-describedby="time-zone-description" onchange={changeTimeZone}>
          <option value="system">跟随电脑 · {timeZoneLabel(computerZone)}</option>
          {#each filteredZones as zone}<option value={zone}>{timeZoneLabel(zone)}</option>{/each}
        </select>
        {#if zoneSearch.trim() && !filteredZones.length}<p class="zone-hint" role="status">没有找到匹配时区，可尝试城市英文名。</p>{/if}
      </div>
    </div>
    <div class="setting-row">
      <span class="setting-icon"><Pin size={20} strokeWidth={1.5} /></span>
      <div class="setting-copy"><h3 id="pin-label">计时窗口置顶</h3><p id="pin-description">让精简计时窗口保持在其他窗口上方。</p></div>
      <button class="switch" type="button" role="switch" disabled={pending} aria-checked={pinned} aria-labelledby="pin-label" aria-describedby="pin-description" onclick={() => onpinchange(!pinned)}><span class="switch-track"><span class="switch-thumb"></span></span><span class="switch-state" aria-hidden="true">{pinned ? '已开启' : '已关闭'}</span></button>
    </div>
  </section>

  <section class="settings-section data-section" aria-labelledby="data-title">
    <div class="section-intro"><h2 id="data-title">本地数据</h2><p>为任务与时间记录留一份备份，也可以从备份继续。</p></div>
    <div class="data-row"><div class="setting-copy"><h3>导出备份</h3><p>保存当前任务、设置与历史记录。</p></div><Button variant="secondary" disabled={pending} onclick={onexport}><ArrowDownToLine size={17} strokeWidth={1.7} />导出数据</Button></div>
    <div class="data-row"><div class="setting-copy"><h3>导入任务与记录</h3><p>追加文件中的新内容，本地已有内容保持不变。</p></div><Button variant="secondary" disabled={pending} onclick={onimport}><ArrowUpFromLine size={17} strokeWidth={1.7} />导入数据</Button></div>
    {#if nativeMode && dataFile}<div class="data-row"><div class="setting-copy"><h3>数据文件位置</h3><p class="data-path">{dataFile}</p><p>复制这个文件前请先正常退出；计时期间请使用导出备份。</p></div></div>{/if}
  </section>
</section>

<style>
  .settings-view { display: grid; gap: 36px; max-width: 840px; }
  h1 { margin: 4px 0 8px; font-size: 28px; font-weight: 600; letter-spacing: -.03em; }
  .view-header .muted { margin: 0; font-size: 14px; }
  .settings-section h2 { margin: 0 0 12px; font-size: 18px; font-weight: 600; letter-spacing: -.01em; }
  .setting-row, .data-row { display: flex; align-items: center; gap: 16px; padding: 24px 0; border-bottom: 1px solid var(--rule); }
  .setting-icon { display: inline-flex; align-items: center; justify-content: center; width: 44px; height: 44px; flex: 0 0 44px; color: var(--ink-secondary); background: var(--panel); border-radius: var(--radius-control); }
  .setting-copy { flex: 1; min-width: 0; }
  .setting-copy h3 { margin: 0 0 8px; font-size: 14px; font-weight: 600; }
  .setting-copy p { margin: 0; font-size: 13px; line-height: 1.6; color: var(--ink-muted); text-wrap: pretty; }
  .time-zone-row { align-items: flex-start; flex-wrap: wrap; }
  .time-zone-row .setting-copy { flex-basis: calc(100% - 60px); padding-top: 4px; }
  .time-zone-controls { display: grid; gap: 8px; width: min(100%, 420px); margin-left: 60px; }
  .time-zone-controls .field { min-height: 44px; }
  .zone-hint { color: var(--ink-muted); font-size: 12px; }
  .switch { display: flex; flex-direction: row-reverse; align-items: center; justify-content: center; gap: 12px; min-width: 44px; min-height: 44px; padding: 0; border: 0; border-radius: var(--radius-control); color: var(--ink-muted); background: transparent; font: inherit; cursor: pointer; }
  .switch-track { display: inline-flex; align-items: center; width: 40px; height: 24px; padding: 4px; border-radius: 20px; background: var(--rule); }
  .switch-thumb { display: block; width: 16px; height: 16px; border-radius: 50%; background: var(--paper); transition: transform 140ms ease-out; }
  .switch[aria-checked="true"] .switch-track { background: var(--sage); }
  .switch[aria-checked="true"] .switch-thumb { transform: translateX(16px); }
  .switch-state { min-width: 40px; font-size: 12px; }
  .switch:hover .switch-track { outline: 4px solid var(--sage-soft); }
  .switch:active .switch-track { transform: scale(.97); }
  .switch:focus-visible { outline: 2px solid var(--sage); outline-offset: 4px; }
  .section-intro p { margin: 0; color: var(--ink-muted); font-size: 13px; line-height: 1.6; }
  .data-path { overflow-wrap: anywhere; user-select: text; }
  .data-row { gap: 24px; }
  @media (max-width: 560px) { .setting-row { gap: 12px; } .setting-icon { display: none; } .time-zone-controls { margin-left: 0; } .switch-state { display: none; } .data-row { align-items: flex-start; flex-wrap: wrap; gap: 16px; } .data-row .setting-copy { flex-basis: 100%; } }
  @media (prefers-reduced-motion: reduce) { .switch-thumb { transition: none; } }
</style>
