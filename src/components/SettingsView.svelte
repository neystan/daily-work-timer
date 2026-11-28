<!-- 设置按全宽行排列，外观入口留在计时主界面。 -->
<script lang="ts">
  import { tick } from 'svelte';
  import { ArrowDownToLine, ArrowUpFromLine, Globe2, Volume2 } from '@lucide/svelte';
  import Button from './Button.svelte';
  import { availableTimeZones, systemTimeZone } from '../lib/time-zone';
  import { displayDataPath, timeZoneOptionLabel } from '../lib/settings-presentation';

  let { soundEnabled, timeZone = 'system', pending = false, dataFile = '', nativeMode = false, onsoundchange, ontimezonechange, onexport, onimport }: {
    soundEnabled: boolean;
    timeZone?: string;
    pending?: boolean;
    dataFile?: string;
    nativeMode?: boolean;
    onsoundchange: (value: boolean) => void;
    ontimezonechange: (value: string) => void | Promise<unknown>;
    onexport: () => void;
    onimport: () => void;
  } = $props();
  // 选项标签在进入设置时生成一次，业务忙碌状态变化不重复创建时区格式器。
  const zoneOptions = availableTimeZones().map((zone) => ({ value: zone, label: timeZoneOptionLabel(zone) }));
  const computerZoneLabel = timeZoneOptionLabel(systemTimeZone());
  const selectedExtra = $derived(timeZone !== 'system' && !zoneOptions.some((zone) => zone.value === timeZone)
    ? { value: timeZone, label: timeZoneOptionLabel(timeZone) } : null);
  const dataPath = $derived(displayDataPath(dataFile));

  // 保存失败时恢复已确认的时区，避免下拉框显示未保存的选择。
  async function changeTimeZone(event: Event) {
    const select = event.currentTarget as HTMLSelectElement;
    try { await ontimezonechange(select.value); }
    finally { await tick(); select.value = timeZone; }
  }
</script>

<section class="settings-view" aria-labelledby="settings-title">
  <header class="view-header"><h1 id="settings-title">设置</h1></header>

  <section class="settings-section" aria-labelledby="preferences-title">
    <h2 id="preferences-title">计时偏好</h2>
    <div class="setting-row">
      <span class="setting-icon"><Volume2 size={20} strokeWidth={1.5} /></span>
      <div class="setting-copy"><h3 id="sound-label">声音提醒</h3><p id="sound-description">达到目标时播放三遍提示音。</p></div>
      <button class="switch" type="button" role="switch" disabled={pending} aria-checked={soundEnabled} aria-labelledby="sound-label" aria-describedby="sound-description" onclick={() => onsoundchange(!soundEnabled)}><span class="switch-track"><span class="switch-thumb"></span></span><span class="switch-state" aria-hidden="true">{soundEnabled ? '已开启' : '已关闭'}</span></button>
    </div>
    <div class="setting-row time-zone-row">
      <span class="setting-icon"><Globe2 size={20} strokeWidth={1.5} /></span>
      <div class="setting-copy"><h3 id="time-zone-label">时区</h3></div>
      <select class="field time-zone-select" id="time-zone-select" value={timeZone} disabled={pending} aria-labelledby="time-zone-label" onchange={changeTimeZone}>
        <option value="system">跟随电脑 · {computerZoneLabel}</option>
        {#each zoneOptions as zone}<option value={zone.value}>{zone.label}</option>{/each}
        {#if selectedExtra}<option value={selectedExtra.value}>{selectedExtra.label}</option>{/if}
      </select>
    </div>
  </section>

  <section class="settings-section data-section" aria-labelledby="data-title">
    <h2 id="data-title">本地数据</h2>
    <div class="data-row export-row"><div class="setting-copy"><h3>导出备份</h3>{#if nativeMode && dataPath}<p class="data-path" title={dataPath}>{dataPath}</p>{:else}<p>保存当前任务、计时设置与历史记录。</p>{/if}</div><Button variant="secondary" disabled={pending} onclick={onexport}><ArrowDownToLine size={17} strokeWidth={1.7} />导出数据</Button></div>
    <div class="data-row"><div class="setting-copy"><h3>导入任务与记录</h3><p>追加文件中的新内容，本地已有内容保持不变。</p></div><Button variant="secondary" disabled={pending} onclick={onimport}><ArrowUpFromLine size={17} strokeWidth={1.7} />导入数据</Button></div>
  </section>
</section>

<style>
  .settings-view { display: grid; gap: 32px; width: 100%; min-width: 0; }
  h1 { margin: 4px 0 8px; font-size: 28px; font-weight: 600; letter-spacing: -.03em; }
  .settings-section { min-width: 0; }
  .settings-section h2 { margin: 0 0 12px; font-size: 18px; font-weight: 600; letter-spacing: -.01em; }
  .setting-row, .data-row { display: flex; align-items: center; gap: 16px; min-width: 0; padding: 24px 0; border-bottom: 1px solid var(--rule); }
  .setting-icon { display: inline-flex; align-items: center; justify-content: center; width: 44px; height: 44px; flex: 0 0 44px; color: var(--ink-secondary); background: var(--panel); border-radius: var(--radius-control); }
  .setting-copy { flex: 1; min-width: 0; }
  .setting-copy h3 { margin: 0 0 6px; font-size: 14px; font-weight: 600; }
  .setting-copy p { margin: 0; font-size: 13px; line-height: 1.6; color: var(--ink-muted); text-wrap: pretty; }
  .time-zone-row .setting-copy h3 { margin-bottom: 0; }
  .time-zone-select { width: min(52%, 420px); min-width: 0; min-height: 44px; text-overflow: ellipsis; }
  .switch { display: flex; flex-direction: row-reverse; align-items: center; justify-content: center; gap: 12px; min-width: 44px; min-height: 44px; flex-shrink: 0; padding: 0; border: 0; border-radius: var(--radius-control); color: var(--ink-muted); background: transparent; font: inherit; cursor: pointer; }
  .switch-track { display: inline-flex; align-items: center; width: 40px; height: 24px; padding: 4px; border-radius: 20px; background: var(--rule); }
  .switch-thumb { display: block; width: 16px; height: 16px; border-radius: 50%; background: var(--secondary); transition: transform 140ms ease-out; }
  .switch[aria-checked="true"] .switch-track { background: var(--sage); }
  .switch[aria-checked="true"] .switch-thumb { transform: translateX(16px); background: var(--switch-thumb); }
  .switch-state { min-width: 40px; font-size: 12px; }
  .switch:hover .switch-track { filter: brightness(1.08); }
  .switch:active .switch-track { transform: scale(.97); }
  .switch:focus-visible { outline: 2px solid var(--sage); outline-offset: 4px; }
  .data-path { overflow-wrap: anywhere; user-select: text; }
  .data-row { gap: 24px; }
  .data-row :global(.button) { flex-shrink: 0; }
  @container main-window (max-width: 900px) { .setting-row, .data-row { gap: 16px; padding: 20px 0; } .time-zone-select { width: 56%; } }
  @media (prefers-reduced-motion: reduce) { .switch-thumb { transition: none; } }
</style>
