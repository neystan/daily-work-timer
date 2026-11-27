/** Disposable IPC integration checks; normal launches never import this module. */
import { invoke } from '@tauri-apps/api/core';
import { get } from 'svelte/store';
import { businessPending, businessStatus, preferences, preview, setHistoryVisible } from './preview-store';
import type { NativeSnapshot } from './native-business';

declare global { interface Window { __DAILY_TIMER_BUSINESS_PROBE__?: unknown } }

function require(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function ready() {
  const deadline = performance.now() + 20_000;
  while (performance.now() < deadline) {
    const status = get(businessStatus);
    if (status.status === 'error') throw new Error(status.error || 'Native backend initialization failed');
    if (status.status === 'ready') return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('Native business initialization timed out');
}

export async function runBusinessProbe(): Promise<void> {
  const checks: string[] = [];
  const failures: Record<string, unknown> = {};
  try {
    await ready();
    require(get(businessStatus).mode === 'native', 'Probe must use the genuine native adapter');
    require(get(preview).tasks.length === 0, 'Disposable database must start empty');
    checks.push('native adapter opened an empty isolated SQLite database');
    const now = new Date();
    const validFrom = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    await preview.saveTask({ title: '独立后台验证', note: '仅测试数据', cycle: 'total', targetMinutes: 1, customMinutes: 60, validFrom, validUntil: '' });
    const task = get(preview).tasks[0];
    require(task?.title === '独立后台验证', 'Real saveTask IPC must return the saved task');
    await preview.toggle(task.id);
    const first = get(preview).activeRecordId;
    require(first && get(preview).isRunning, 'Real start IPC must create a running record');
    await new Promise((resolve) => setTimeout(resolve, 2600));
    await preview.complete(task.id);
    require(get(preview).isRunning && get(preview).activeRecordId === first, 'Completion cannot pause or replace a record');
    await preview.toggle(task.id);
    require(!get(preview).isRunning, 'Pause must be confirmed by Rust');
    const elapsed = get(preview).tasks[0].elapsedSeconds;
    require(elapsed >= 2, 'Monotonic native time must advance independently of display updates');
    await preview.toggle(task.id);
    require(get(preview).activeRecordId === first, 'Resume must retain the record identity');
    await preview.toggle(task.id);

    const retryDraft = { title: task.title, note: '写入失败后保留并重试的备注', cycle: task.cycle, targetMinutes: task.targetMinutes, customMinutes: task.customMinutes, validFrom: task.validFrom, validUntil: task.validUntil };
    const retainedDraft = JSON.stringify(retryDraft);
    await invoke('business_probe_write_lock', { locked: true });
    let saveError = '';
    try { await preview.saveTask(retryDraft, task.id); }
    catch (error) { saveError = String(error); }
    finally { await invoke('business_probe_write_lock', { locked: false }); }
    require(saveError.includes('locked'), 'SQLite writer conflict must reject the real save IPC');
    require(!get(businessPending), 'Failed save must release the pending state');
    require(get(preview).tasks[0].note === task.note, 'Failed save cannot publish an uncommitted edit');
    require(JSON.stringify(retryDraft) === retainedDraft, 'Caller draft must remain available for retry');
    await preview.saveTask(retryDraft, task.id);
    require(get(preview).tasks.length === 1 && get(preview).tasks[0].note === retryDraft.note, 'Retry must save the same task exactly once');
    failures.editError = saveError;
    checks.push('genuine SQLite writer conflict rejected save; confirmed state and caller draft survived; unlock and retry saved exactly once');

    await preview.toggle(task.id);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await invoke('business_probe_write_lock', { locked: true });
    let frozen: NativeSnapshot;
    try {
      const failed = await invoke<{ error: string; snapshot: NativeSnapshot }>('business_probe_failed_pause');
      require(failed.error.includes('locked'), 'Pause failure must come from the genuine SQLite lock');
      failures.pauseError = failed.error;
      frozen = failed.snapshot;
      require(!frozen.state.isRunning && frozen.state.activeRecordId === first, 'Failed shutdown must freeze the original record in memory');
      await new Promise((resolve) => setTimeout(resolve, 1000));
    } finally { await invoke('business_probe_write_lock', { locked: false }); }
    const recovered = await invoke<NativeSnapshot>('backend_snapshot', { includeHistory: true });
    const frozenSeconds = frozen.state.records.find((record) => record.id === first)?.durationSeconds;
    const recoveredSeconds = recovered.state.records.find((record) => record.id === first)?.durationSeconds;
    require(typeof frozenSeconds === 'number' && frozenSeconds === recoveredSeconds && !recovered.state.isRunning, 'Retry must persist the frozen cutoff without counting the failed-write interval');
    failures.frozenSeconds = frozenSeconds;
    failures.recoveredSeconds = recoveredSeconds;
    checks.push('failed shutdown retained the frozen timer tail; after unlocking retry persisted the identical duration and stayed paused');

    const beforeZone = await invoke<NativeSnapshot>('backend_snapshot', { includeHistory: true });
    for (const timeZone of ['Asia/Shanghai', 'America/New_York']) {
      await preview.setPreferences({ timeZone });
      require(get(preferences).timeZone === timeZone, 'Timezone preference must reach the real frontend store');
      const snapshot = await invoke<NativeSnapshot>('backend_snapshot', { includeHistory: true });
      require(snapshot.preferences.timeZone === timeZone && !snapshot.state.isRunning, 'Timezone choice must be durable and retain pause');
      require(snapshot.state.tasks[0].id === task.id && snapshot.state.tasks[0].targetMinutes === beforeZone.state.tasks[0].targetMinutes, 'Timezone change must preserve task identity and target');
      require(snapshot.state.records[0].durationSeconds === beforeZone.state.records[0].durationSeconds && Date.parse(snapshot.state.records[0].startedAt) === Date.parse(beforeZone.state.records[0].startedAt), 'Timezone change must preserve actual record instants and duration');
    }
    let invalidZoneRejected = false;
    try { await preview.setPreferences({ timeZone: 'Invalid/Disposable_Test_Zone' }); }
    catch { invalidZoneRejected = true; }
    require(invalidZoneRejected && get(preferences).timeZone === 'America/New_York', 'Invalid timezone must reject without publishing a change');
    await preview.setPreferences({ timeZone: 'system' });
    checks.push('real timezone preference IPC selected Shanghai and New York, preserved actual instants and duration, rejected invalid input and restored system mode');
    await setHistoryVisible(true);
    require(get(preview).records.some((record) => record.id === first && record.durationSeconds >= 2), 'Requested history must contain the persisted timer record');
    checks.push('save/start/complete/pause/resume/history crossed the real Tauri command boundary');
    await setHistoryVisible(false);
    require(get(preview).records.every((record) => record.id === get(preview).activeRecordId), 'Hidden history must retain only the resumable record');
    await preview.toggle(task.id);
    const report = await invoke<{ passed: boolean; checks: string[] }>('business_probe_transfer');
    require(report.passed, 'Native export/import and recovery checks failed');
    checks.push(...report.checks);
    // Leave a running native session: the same exit path must pause and persist it.
    require(get(preview).isRunning, 'Exit verification must begin with a running timer');
    await invoke('business_probe_finish', { report: { passed: true, checks, failures, recordId: first, taskId: task.id } });
  } catch (error) {
    await invoke('business_probe_finish', { report: { passed: false, checks, failures, error: String(error) } }).catch(console.error);
  }
}
