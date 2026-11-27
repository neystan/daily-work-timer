import assert from 'node:assert/strict';
import test from 'node:test';
import { get } from 'svelte/store';
import { createNativeBusiness, projectNativeToday } from '../src/lib/native-business.ts';
import type { NativeSnapshot, NativeSource } from '../src/lib/native-business.ts';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function snapshot(revision = 1, historyLoaded = false): NativeSnapshot {
  return {
    state: {
      tasks: [{ id: 'task', title: `任务 ${revision}`, note: '', cycle: 'daily', targetMinutes: 60,
        elapsedSeconds: 12, completed: false, availability: 'active', customMinutes: 120,
        validFrom: '2026-11-26T00:00', validUntil: '' }],
      records: [{ id: 'active', taskId: 'task', startedAt: '2026-11-26T12:00:00Z', durationSeconds: 12, source: 'timer' },
        ...(historyLoaded ? [{ id: 'old', taskId: 'task', startedAt: '2026-11-25T12:00:00Z', durationSeconds: 60, source: 'manual' as const }] : [])],
      selectedTaskId: 'task', activeTaskId: 'task', activeRecordId: 'active', isRunning: true,
    },
    preferences: { soundEnabled: false, pinned: false }, updatedAt: 10_000,
    revision, todaySeconds: 80, dataFile: 'F:\\isolated-test\\data.sqlite', historyLoaded,
  };
}
function source(invoke: NativeSource['invoke']) {
  const listeners = new Map<string, (payload: unknown) => void>();
  const transport: NativeSource = {
    invoke, now: () => 10_000,
    async listen(event, receive) { listeners.set(event, receive); return () => listeners.delete(event); },
  };
  return { transport, emit(event: string, value: unknown) { listeners.get(event)?.(value); }, listeners };
}
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };

test('a time-zone-only preference change publishes the new zone and matching calendar projection', async () => {
  const first = { ...snapshot(), preferences: { soundEnabled: false, pinned: false, timeZone: 'system' } };
  const next = { ...snapshot(2), preferences: { ...first.preferences, timeZone: 'Asia/Shanghai' } };
  const f = source(async (command) => command === 'backend_command' ? next : first);
  const business = createNativeBusiness(f.transport);
  await business.start();
  let notifications = 0;
  const stop = business.preferences.subscribe(() => notifications++);
  await business.command({ type: 'preferences', patch: { timeZone: 'Asia/Shanghai' } });
  assert.equal(notifications, 2);
  assert.equal(get(business.preferences).timeZone, 'Asia/Shanghai');
  assert.equal(get(business.metadata).timeZone, 'Asia/Shanghai');
  stop();
  business.dispose();
});

test('registers both listeners before loading and follows a change that races the initial snapshot', async () => {
  const first = deferred<NativeSnapshot>();
  let reads = 0;
  const f = source(async (command) => {
    assert.equal(command, 'backend_snapshot');
    assert.equal(f.listeners.size, 2, 'neither state changes nor saving failures may be lost during startup');
    reads++;
    return reads === 1 ? first.promise : snapshot(2);
  });
  const business = createNativeBusiness(f.transport);
  const loading = business.start();
  await flush();
  f.emit('backend-state-changed', 2);
  first.resolve(snapshot(1));
  await loading;
  assert.equal(business.current().tasks[0].title, '任务 2');
  assert.equal(get(business.status).status, 'ready');
  business.dispose();
});

test('a rejected mutation leaves the confirmed state unchanged and later commands still run serially', async () => {
  const pending = deferred<NativeSnapshot>();
  let mutations = 0;
  const f = source(async (command) => {
    if (command === 'backend_snapshot') return snapshot();
    mutations++;
    return mutations === 1 ? pending.promise : snapshot(3);
  });
  const business = createNativeBusiness(f.transport);
  await business.start();
  const first = business.command({ type: 'complete', id: 'task' });
  const second = business.command({ type: 'toggle', id: 'task' });
  await flush();
  assert.equal(mutations, 1);
  assert.equal(business.current().tasks[0].title, '任务 1');
  const rejection = assert.rejects(first, /未能保存/);
  pending.reject(new Error('disk failed'));
  await rejection;
  await second;
  assert.equal(mutations, 2);
  assert.equal(business.current().tasks[0].title, '任务 3');
  business.dispose();
});

test('late stale responses cannot roll back a newer confirmed mutation', async () => {
  const late = deferred<NativeSnapshot>();
  let reads = 0;
  const f = source(async (command) => command === 'backend_command' ? snapshot(7) : ++reads === 1 ? snapshot() : late.promise);
  const business = createNativeBusiness(f.transport);
  await business.start();
  f.emit('backend-state-changed', 2);
  await flush();
  await business.command({ type: 'complete', id: 'task' });
  late.resolve(snapshot(2));
  await flush();
  assert.equal(business.current().tasks[0].title, '任务 7');
  business.dispose();
});

test('history is requested only when visible and a late history reply cannot repopulate hidden records', async () => {
  const history = deferred<NativeSnapshot>();
  const demands: boolean[] = [];
  const f = source(async (command, args) => {
    assert.equal(command, 'backend_snapshot');
    demands.push(args?.includeHistory as boolean);
    return args?.includeHistory ? history.promise : snapshot(demands.length);
  });
  const business = createNativeBusiness(f.transport);
  await business.start();
  assert.deepEqual(demands, [false]);
  const loading = business.setHistoryVisible(true);
  await flush();
  assert.deepEqual(demands, [false, true]);
  await business.setHistoryVisible(false);
  assert.deepEqual(business.current().records.map((record) => record.id), ['active']);
  history.resolve(snapshot(3, true));
  await loading;
  assert.deepEqual(business.current().records.map((record) => record.id), ['active']);
  assert.equal(get(business.metadata).historyLoaded, false);
  business.dispose();
});

test('startup failure exposes an error with an empty state and retry loads the database preferences', async () => {
  let fail = true;
  const f = source(async () => { if (fail) throw new Error('open failed'); return snapshot(); });
  const business = createNativeBusiness(f.transport);
  await assert.rejects(business.start());
  assert.equal(get(business.status).status, 'error');
  assert.deepEqual(business.current().tasks, []);
  fail = false;
  await business.start();
  assert.equal(get(business.status).status, 'ready');
  assert.deepEqual(get(business.preferences), { soundEnabled: false, pinned: false });
  f.emit('backend-error', '保存失败，请检查可用空间。');
  assert.equal(get(business.status).error, '保存失败，请检查可用空间。');
  assert.equal(business.current().tasks.length, 1);
  await business.start();
  assert.equal(get(business.status).status, 'ready');
  business.dispose();
});

test('native today uses the backend total and projects only today across local midnight', () => {
  const value = snapshot();
  value.updatedAt = new Date(2026, 10, 26, 23, 59, 58).getTime();
  assert.equal(projectNativeToday(value, value.updatedAt + 1000), 81);
  assert.equal(projectNativeToday(value, value.updatedAt + 5000), 3);
  value.state.isRunning = false;
  assert.equal(projectNativeToday(value, value.updatedAt + 5000), 0);
});

test('native file cancellation has no success result and import refreshes the authoritative snapshot', async () => {
  let imported = false;
  const f = source(async (command) => {
    if (command === 'backend_export') return null;
    if (command === 'backend_import') { imported = true; return { tasks: 1, records: 2, skipped: 3 }; }
    return snapshot(imported ? 2 : 1);
  });
  const business = createNativeBusiness(f.transport);
  await business.start();
  assert.equal(await business.exportData(), null);
  assert.deepEqual(await business.importData(), { tasks: 1, records: 2, skipped: 3 });
  assert.equal(business.current().tasks[0].title, '任务 2');
  business.dispose();
});

test('a command sent before opening history cannot leave the visible history with only the active record', async () => {
  const command = deferred<NativeSnapshot>();
  let revision = 1;
  const f = source(async (name, args) => {
    if (name === 'backend_command') return command.promise;
    return snapshot(revision++, args?.includeHistory === true);
  });
  const business = createNativeBusiness(f.transport);
  await business.start();
  const saving = business.command({ type: 'complete', id: 'task' });
  await flush();
  await business.setHistoryVisible(true);
  assert.equal(business.current().records.length, 2);
  command.resolve(snapshot(3, false));
  await saving;
  assert.equal(get(business.metadata).historyLoaded, true);
  assert.equal(business.current().records.length, 2);
  business.dispose();
});

test('a committed task is not reported as a failed save when a subsequent history read fails', async () => {
  const command = deferred<NativeSnapshot>();
  let failHistory = false;
  const f = source(async (name, args) => {
    if (name === 'backend_command') return command.promise;
    if (failHistory) throw new Error('read failed');
    return snapshot(args?.includeHistory ? 2 : 1, args?.includeHistory === true);
  });
  const business = createNativeBusiness(f.transport);
  await business.start();
  const saving = business.command({ type: 'saveTask', draft: { title: 'New', note: '', cycle: 'daily', targetMinutes: 60, customMinutes: 120, validFrom: '2026-11-26T12:00', validUntil: '' } });
  await flush();
  await business.setHistoryVisible(true);
  failHistory = true;
  command.resolve(snapshot(3, false));
  await saving;
  assert.equal(business.current().tasks[0].title, '任务 3');
  assert.equal(get(business.status).status, 'error', 'history failure remains visible without inviting a duplicate save');
  business.dispose();
});

test('checkpoints with unchanged preferences and ready status do not retrigger native window effects', async () => {
  let revision = 0;
  const f = source(async () => snapshot(++revision));
  const business = createNativeBusiness(f.transport);
  let preferenceChanges = 0;
  let statusChanges = 0;
  business.preferences.subscribe(() => preferenceChanges++);
  business.status.subscribe(() => statusChanges++);
  await business.start();
  const before = { preferences: preferenceChanges, status: statusChanges };
  f.emit('backend-state-changed', 2);
  await flush();
  assert.equal(preferenceChanges, before.preferences);
  assert.equal(statusChanges, before.status);
  business.dispose();
});

test('an imported backup retains its committed report when refreshing the view fails', async () => {
  let imported = false;
  const f = source(async (command) => {
    if (command === 'backend_import') { imported = true; return { tasks: 2, records: 3, skipped: 1 }; }
    if (imported) throw new Error('read failed');
    return snapshot();
  });
  const business = createNativeBusiness(f.transport);
  await business.start();
  assert.deepEqual(await business.importData(), { tasks: 2, records: 3, skipped: 1 });
  assert.equal(get(business.status).status, 'error');
  business.dispose();
});
