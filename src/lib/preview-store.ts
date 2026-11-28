/** One UI adapter: Rust owns desktop data; the browser and exact resource probe own preview data. */
import { writable } from 'svelte/store';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { createDisplayClock } from './display-clock';
import { createPreviewDisplay } from './preview-display';
import { createPreviewPersistence } from './preview-persistence';
import { createNativeBusiness } from './native-business';
import type { BusinessAction, BusinessStatus } from './native-business';
import { isResourceProbe } from './resource-probe';
import type { Preferences, PreviewEnvelope } from './preview-persistence';
import type { ManualRecordDraft, PreviewState, TaskDraft } from './types';
import { inputInstant, resolveTimeZone } from './time-zone';
import {
  selectTask, toggleTimer, toggleCompleted, finishTask, setTaskElapsed,
  saveTask, deleteTask, saveManualRecord, deleteRecord, reorderTasks, mergePreviewState
} from './preview-model';

export const nativeBusinessMode = isTauri() && !isResourceProbe(window.__DAILY_TIMER_RESOURCE_PROBE__, isTauri());
const native = nativeBusinessMode ? createNativeBusiness({
  invoke,
  listen: (event, receive) => listen(event, (message) => receive(message.payload)),
  now: Date.now,
}) : null;
const storageKey = 'daily-timer-interface-preview-v1';
const isWidget = window.location.pathname.endsWith('/timer.html');
// The native branch never opens or migrates the demonstration storage channel.
const persistence = native ? null : createPreviewPersistence({
  resourceProbe: isResourceProbe(window.__DAILY_TIMER_RESOURCE_PROBE__, isTauri()),
  isWidget, now: Date.now,
  read: () => localStorage.getItem(storageKey),
  write: (value) => localStorage.setItem(storageKey, value),
  listen: (onchange) => window.addEventListener('storage', (event) => {
    if (event.key === storageKey && event.newValue) onchange(event.newValue);
  }),
});
let envelope: PreviewEnvelope | null = persistence?.load() ?? null;
const display = envelope ? createPreviewDisplay(envelope) : null;
const previewPreferences = writable<Preferences>(envelope?.preferences ?? { soundEnabled: true, pinned: true });
export const preferences = native?.preferences ?? previewPreferences;
export const previewElapsed = native?.elapsed ?? display!.elapsed;
export const businessStatus = native?.status ?? writable<BusinessStatus>({ mode: 'preview', status: 'ready', error: null });
export const businessPending = native?.pending ?? writable(false);
const previewMetadata = writable({ dataFile: '', historyLoaded: true, updatedAt: envelope?.updatedAt ?? 0, todaySeconds: 0, timeZone: envelope?.preferences.timeZone ?? 'system' });
export const businessMetadata = native?.metadata ?? previewMetadata;
export const nativeTodaySeconds = native?.today ?? writable(0);
export function retryBusiness(): Promise<void> { return native?.start() ?? Promise.resolve(); }
export function setHistoryVisible(visible: boolean): Promise<void> { return native?.setHistoryVisible(visible) ?? Promise.resolve(); }

function current(): PreviewState { return native ? native.current() : display!.current(); }
let pageActive = true;
function refreshDisplay(): void {
  if (!pageActive || document.hidden) return;
  if (native) native.refresh();
  else display!.refresh();
}
let running = false;
const clock = createDisplayClock({
  shouldRefresh: () => pageActive && running && !document.hidden,
  render: refreshDisplay,
  schedule: (callback) => window.setTimeout(callback, 1000),
  cancel: (id) => window.clearTimeout(id),
});
const stateStore = native?.state ?? display!.state;
stateStore.subscribe((state) => { running = state.isRunning; clock.sync(); });
refreshDisplay();

function publish(next: PreviewState): void {
  if (!envelope || !display || !persistence) throw new Error('请等待本地数据加载完成。');
  envelope = { ...envelope, state: next, updatedAt: Date.now() };
  previewMetadata.set({ dataFile: '', historyLoaded: true, updatedAt: envelope.updatedAt, todaySeconds: 0, timeZone: envelope.preferences.timeZone ?? 'system' });
  display.setSnapshot(envelope);
  persistence.save(envelope);
}
persistence?.subscribe((incoming) => {
  envelope = incoming;
  previewPreferences.set(incoming.preferences);
  previewMetadata.set({ dataFile: '', historyLoaded: true, updatedAt: incoming.updatedAt, todaySeconds: 0, timeZone: incoming.preferences.timeZone ?? 'system' });
  display!.setSnapshot(incoming);
});
document.addEventListener('visibilitychange', () => { refreshDisplay(); clock.sync(); });
window.addEventListener('pagehide', (event) => {
  pageActive = false;
  if (event.persisted) clock.sync();
  else clock.stop();
  if (!native && !isWidget) publish({ ...current(), isRunning: false });
});
window.addEventListener('pageshow', (event) => {
  if (!event.persisted) return;
  pageActive = true;
  refreshDisplay();
  clock.sync();
});
if (native) void native.start().catch(() => {});

async function mutate(action: BusinessAction, applyPreview: () => PreviewState): Promise<void> {
  if (native) await native.command(action);
  else publish(applyPreview());
}
export const preview = {
  subscribe: stateStore.subscribe,
  current,
  select(id: string) { return mutate({ type: 'select', id }, () => selectTask(current(), id)); },
  toggle(id?: string) { return mutate({ type: 'toggle', id }, () => toggleTimer(current(), id, new Date().toISOString())); },
  complete(id: string) { return mutate({ type: 'complete', id }, () => toggleCompleted(current(), id)); },
  /** 先折入未提交的计时秒数，再执行可重复调用的完成补时。 */
  finish(id: string) { return mutate({ type: 'finish', id }, () => finishTask(current(), id)); },
  /** 保存当前周期的已投入时长，业务层保留独立修正记录。 */
  setElapsed(id: string, seconds: number) { return mutate({ type: 'setElapsed', id, seconds }, () => setTaskElapsed(current(), id, seconds)); },
  saveTask(draft: TaskDraft, id?: string) { return mutate({ type: 'saveTask', draft, id }, () => saveTask(current(), draft, id)); },
  removeTask(id: string) { return mutate({ type: 'removeTask', id }, () => deleteTask(current(), id)); },
  saveRecord(draft: ManualRecordDraft, id?: string) { return mutate({ type: 'saveRecord', draft, id }, () => saveManualRecord(current(), draft, id)); },
  removeRecord(id: string) { return mutate({ type: 'removeRecord', id }, () => deleteRecord(current(), id)); },
  reorder(source: string, target: string) { return mutate({ type: 'reorder', source, target }, () => reorderTasks(current(), source, target)); },
  async setPreferences(patch: Partial<Preferences>): Promise<void> {
    if (native) { await native.command({ type: 'preferences', patch }); return; }
    let next = current();
    if (patch.timeZone && patch.timeZone !== envelope!.preferences.timeZone) {
      // Freeze the instant of legacy browser fields before changing their calendar interpretation.
      const zone = resolveTimeZone(envelope!.preferences.timeZone);
      const exact = (value: string) => !value || /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)
        ? value : inputInstant(value.slice(0, 16), zone, value) || value;
      next = { ...next,
        tasks: next.tasks.map((task) => ({ ...task, validFrom: exact(task.validFrom), validUntil: exact(task.validUntil) })),
        records: next.records.map((record) => ({ ...record, startedAt: exact(record.startedAt) })),
      };
    }
    envelope = { ...envelope!, preferences: { ...envelope!.preferences, ...patch } };
    previewPreferences.set(envelope.preferences);
    publish(next);
  },
  snapshot() { return { format: 'daily-timer-ui-preview', version: 1, state: current(), preferences: envelope?.preferences }; },
  exportData() { if (!native) throw new Error('请使用预览数据导出。'); return native.exportData(); },
  importData() { if (!native) throw new Error('请使用预览数据导入。'); return native.importData(); },
  importSnapshot(value: unknown): { tasks: number; records: number } {
    if (native) throw new Error('请使用本地备份文件导入。');
    const input = value as { format?: string; version?: number; state?: unknown };
    if (input?.format !== 'daily-timer-ui-preview') throw new Error('请选择由这个界面预览导出的数据文件。');
    if (input.version !== 1) throw new Error('暂不支持这个预览文件版本，本地数据保持不变。');
    const merged = mergePreviewState(current(), input.state);
    publish(merged.state);
    return { tasks: merged.addedTasks, records: merged.addedRecords };
  },
};
