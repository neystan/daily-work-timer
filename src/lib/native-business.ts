import { writable } from 'svelte/store';
import type { Preferences } from './preview-persistence.ts';
import type { ManualRecordDraft, PreviewState, TaskDraft } from './types.ts';
import { zonedDate, zonedDayBounds } from './time-zone.ts';

export interface NativeSnapshot {
  state: PreviewState;
  preferences: Preferences;
  updatedAt: number;
  revision: number;
  todaySeconds: number;
  dataFile: string;
  historyLoaded: boolean;
}
export interface BusinessStatus {
  mode: 'native' | 'preview';
  status: 'loading' | 'ready' | 'error';
  error: string | null;
}
export interface NativeSource {
  invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
  listen: (event: string, receive: (payload: unknown) => void) => Promise<() => void>;
  now: () => number;
}
export type BusinessAction =
  | { type: 'select' | 'complete' | 'finish' | 'removeTask' | 'removeRecord'; id: string }
  | { type: 'toggle'; id?: string }
  | { type: 'setElapsed'; id: string; seconds: number }
  | { type: 'saveTask'; draft: TaskDraft; id?: string }
  | { type: 'saveRecord'; draft: ManualRecordDraft; id?: string }
  | { type: 'reorder'; source: string; target: string }
  | { type: 'preferences'; patch: Partial<Preferences> };
export interface ImportReport { tasks: number; records: number; skipped: number }

export function businessError(error: unknown, fallback = '操作未能保存，请重试。'): string {
  const detail = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return /[\u3400-\u9fff]/.test(detail) ? detail : fallback;
}

/** Backend totals already include all actual fragments; only the unsaved display interval is projected. */
export function projectNativeToday(snapshot: Pick<NativeSnapshot, 'updatedAt' | 'todaySeconds'> & { state: Pick<PreviewState, 'isRunning'>; preferences?: Pick<Preferences, 'timeZone'> }, now: number, timeZone = snapshot.preferences?.timeZone ?? 'system'): number {
  const date = zonedDate(now, timeZone);
  const today = zonedDayBounds(date, timeZone).start;
  const base = zonedDate(snapshot.updatedAt, timeZone) === date ? snapshot.todaySeconds : 0;
  if (!snapshot.state.isRunning) return base;
  return base + Math.max(0, Math.floor((now - Math.max(today, snapshot.updatedAt)) / 1000));
}

/** The transport is injected so sequencing can be checked without opening a user database. */
export function createNativeBusiness(source: NativeSource) {
  let confirmed: NativeSnapshot | null = null;
  const empty: PreviewState = { tasks: [], records: [], selectedTaskId: '', activeTaskId: null, activeRecordId: null, isRunning: false };
  const state = writable(empty);
  const preferences = writable<Preferences>({ soundEnabled: true, pinned: true });
  const elapsed = writable(0);
  const today = writable(0);
  const metadata = writable({ dataFile: '', historyLoaded: false, updatedAt: 0, todaySeconds: 0, timeZone: 'system' });
  let publishedStatus: BusinessStatus = { mode: 'native', status: 'loading', error: null };
  const status = writable<BusinessStatus>(publishedStatus);
  const pending = writable(false);
  let visibleHistory = false;
  let historyEpoch = 0;
  let refreshWanted = false;
  let refreshing: Promise<void> | null = null;
  let starting: Promise<void> | null = null;
  let listeners: (() => void)[] = [];
  let queue: Promise<unknown> = Promise.resolve();
  let queued = 0;
  let disposed = false;
  let latestError = 0;

  function setStatus(next: BusinessStatus) {
    if (next.status === publishedStatus.status && next.error === publishedStatus.error) return;
    publishedStatus = next;
    status.set(next);
  }

  function refreshClock() {
    const now = source.now();
    elapsed.set(confirmed?.state.isRunning ? Math.max(0, Math.floor((now - confirmed.updatedAt) / 1000)) : 0);
    today.set(confirmed ? projectNativeToday(confirmed, now) : 0);
  }

  function apply(next: NativeSnapshot, epoch: number) {
    if (disposed || (confirmed && next.revision < confirmed.revision)) return;
    const previousPreferences = confirmed?.preferences;
    const historyLoaded = visibleHistory && epoch === historyEpoch && next.historyLoaded;
    confirmed = historyLoaded ? next : {
      ...next, historyLoaded: false,
      state: { ...next.state, records: next.state.records.filter((record) => record.id === next.state.activeRecordId) },
    };
    if (!previousPreferences || previousPreferences.pinned !== confirmed.preferences.pinned
      || previousPreferences.soundEnabled !== confirmed.preferences.soundEnabled
      || previousPreferences.timeZone !== confirmed.preferences.timeZone) preferences.set(confirmed.preferences);
    metadata.set({ dataFile: confirmed.dataFile, historyLoaded: confirmed.historyLoaded, updatedAt: confirmed.updatedAt, todaySeconds: confirmed.todaySeconds, timeZone: confirmed.preferences.timeZone ?? 'system' });
    refreshClock();
    state.set(confirmed.state);
  }

  function fail(error: unknown, fallback?: string) {
    latestError++;
    setStatus({ mode: 'native', status: 'error', error: businessError(error, fallback) });
  }

  function refreshSnapshot(): Promise<void> {
    refreshWanted = true;
    if (refreshing) return refreshing;
    const errorVersion = latestError;
    refreshing = (async () => {
      while (refreshWanted && !disposed) {
        refreshWanted = false;
        const epoch = historyEpoch;
        const next = await source.invoke('backend_snapshot', { includeHistory: visibleHistory }) as NativeSnapshot;
        apply(next, epoch);
      }
      if (!disposed && latestError === errorVersion) setStatus({ mode: 'native', status: 'ready', error: null });
    })().catch((error) => {
      fail(error, '本地数据无法读取，请重试。');
      throw new Error(businessError(error, '本地数据无法读取，请重试。'));
    }).finally(() => {
      refreshing = null;
      if (refreshWanted && !disposed) void refreshSnapshot().catch(() => {});
    });
    return refreshing;
  }

  function start(): Promise<void> {
    if (starting) return starting;
    setStatus({ mode: 'native', status: 'loading', error: null });
    starting = (async () => {
      if (!listeners.length) {
        const added: (() => void)[] = [];
        try {
          added.push(await source.listen('backend-state-changed', (payload) => {
            const revision = typeof payload === 'number' ? payload : (payload as { revision?: number })?.revision;
            if (typeof revision === 'number' && (!confirmed || revision > confirmed.revision)) {
              if (listeners.length === 2) void refreshSnapshot().catch(() => {});
              else refreshWanted = true;
            }
          }));
          added.push(await source.listen('backend-error', (error) => fail(error, '本地数据保存失败，请重试。')));
          if (disposed) { added.forEach((stop) => stop()); return; }
          listeners = added;
        } catch (error) { added.forEach((stop) => stop()); throw error; }
      }
      await refreshSnapshot();
    })().catch((error) => {
      fail(error, '本地数据无法读取，请重试。');
      throw new Error(businessError(error, '本地数据无法读取，请重试。'));
    }).finally(() => { starting = null; });
    return starting;
  }

  function serial<T>(operation: () => Promise<T>): Promise<T> {
    queued++;
    pending.set(true);
    const result = queue.catch(() => {}).then(async () => {
      if (!confirmed) throw new Error('本地数据尚未加载，请先重试。');
      if (disposed) throw new Error('窗口已关闭，请重新打开。');
      try { return await operation(); }
      catch (error) { throw new Error(businessError(error)); }
    });
    queue = result;
    return result.finally(() => { queued--; pending.set(queued > 0); });
  }

  return {
    state: { subscribe: state.subscribe }, preferences: { subscribe: preferences.subscribe },
    elapsed: { subscribe: elapsed.subscribe }, today: { subscribe: today.subscribe },
    metadata: { subscribe: metadata.subscribe }, status: { subscribe: status.subscribe }, pending: { subscribe: pending.subscribe },
    start,
    refresh: refreshClock,
    current(): PreviewState {
      if (!confirmed) return empty;
      const value = confirmed.state;
      const extra = value.isRunning ? Math.max(0, Math.floor((source.now() - confirmed.updatedAt) / 1000)) : 0;
      if (!extra) return value;
      return {
        ...value,
        tasks: value.tasks.map((task) => task.id === value.activeTaskId ? { ...task, elapsedSeconds: task.elapsedSeconds + extra } : task),
        records: value.records.map((record) => record.id === value.activeRecordId ? { ...record, durationSeconds: record.durationSeconds + extra } : record),
      };
    },
    command(action: BusinessAction): Promise<void> {
      return serial(async () => {
        const epoch = historyEpoch;
        const next = await source.invoke('backend_command', { action, includeHistory: visibleHistory }) as NativeSnapshot;
        apply(next, epoch);
        // The mutation is already durable. A read failure must not invite creating it a second time.
        if (visibleHistory && !confirmed?.historyLoaded) await refreshSnapshot().catch(() => {});
      });
    },
    setHistoryVisible(visible: boolean): Promise<void> {
      if (visibleHistory === visible) return Promise.resolve();
      visibleHistory = visible;
      historyEpoch++;
      if (!visible) {
        if (confirmed) apply(confirmed, historyEpoch);
        return Promise.resolve();
      }
      if (!confirmed) { refreshWanted = true; return Promise.resolve(); }
      return refreshSnapshot();
    },
    exportData(): Promise<string | null> {
      return serial(async () => await source.invoke('backend_export') as string | null);
    },
    importData(): Promise<ImportReport | null> {
      return serial(async () => {
        const report = await source.invoke('backend_import') as ImportReport | null;
        if (report) await refreshSnapshot().catch(() => {});
        return report;
      });
    },
    dispose() { disposed = true; listeners.forEach((stop) => stop()); listeners = []; },
  };
}
