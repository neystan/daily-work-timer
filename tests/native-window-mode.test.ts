import assert from 'node:assert/strict';
import test from 'node:test';
import { subscribeWindowMode } from '../src/lib/native-window-mode.ts';
import type { NativeWindowModeSnapshot } from '../src/lib/native-window-mode.ts';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

test('a newer mode event wins over a delayed initial runtime snapshot', async () => {
  const initial = deferred<NativeWindowModeSnapshot>();
  const changes: NativeWindowModeSnapshot[] = [];
  const calls: string[] = [];
  let emit!: (snapshot: NativeWindowModeSnapshot) => void;
  const stop = subscribeWindowMode({
    listen: async (callback) => { calls.push('listen'); emit = callback; return () => {}; },
    snapshot: () => { calls.push('snapshot'); return initial.promise; },
  }, (snapshot) => changes.push(snapshot), (error) => assert.fail(String(error)));
  await Promise.resolve();
  assert.deepEqual(calls, ['listen', 'snapshot']);
  emit({ mode: 'timer', revision: 2 });
  initial.resolve({ mode: 'main', revision: 1 });
  await Promise.resolve();
  emit({ mode: 'main', revision: 1 });
  emit({ mode: 'main', revision: 2 });
  assert.deepEqual(changes, [{ mode: 'timer', revision: 2 }]);
  emit({ mode: 'main', revision: 3 });
  assert.deepEqual(changes.at(-1), { mode: 'main', revision: 3 });
  stop();
});

test('the initial native snapshot supplies mode when no event has arrived', async () => {
  const changes: NativeWindowModeSnapshot[] = [];
  const stop = subscribeWindowMode({
    listen: async () => () => {},
    snapshot: async () => ({ mode: 'timer', revision: 0 }),
  }, (snapshot) => changes.push(snapshot), (error) => assert.fail(String(error)));
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(changes, [{ mode: 'timer', revision: 0 }]);
  stop();
});

test('unmount before listener setup completes immediately releases the late listener', async () => {
  const registration = deferred<() => void>();
  const changes: NativeWindowModeSnapshot[] = [];
  let emit!: (snapshot: NativeWindowModeSnapshot) => void;
  let releases = 0;
  let snapshots = 0;
  const stop = subscribeWindowMode({
    listen: (callback) => { emit = callback; return registration.promise; },
    snapshot: async () => { snapshots++; return { mode: 'main', revision: 0 }; },
  }, (snapshot) => changes.push(snapshot), (error) => assert.fail(String(error)));
  stop();
  registration.resolve(() => { releases++; });
  await Promise.resolve();
  emit({ mode: 'timer', revision: 1 });
  stop();
  assert.equal(releases, 1);
  assert.equal(snapshots, 0);
  assert.deepEqual(changes, []);
});

test('unmount releases an active listener and ignores an in-flight snapshot', async () => {
  const initial = deferred<NativeWindowModeSnapshot>();
  const changes: NativeWindowModeSnapshot[] = [];
  let releases = 0;
  const stop = subscribeWindowMode({
    listen: async () => () => { releases++; },
    snapshot: () => initial.promise,
  }, (snapshot) => changes.push(snapshot), (error) => assert.fail(String(error)));
  await Promise.resolve();
  stop();
  initial.resolve({ mode: 'timer', revision: 1 });
  await Promise.resolve();
  stop();
  assert.equal(releases, 1);
  assert.deepEqual(changes, []);
});

test('invalid native payloads cannot poison the accepted mode revision', async () => {
  const changes: NativeWindowModeSnapshot[] = [];
  let emit!: (snapshot: NativeWindowModeSnapshot) => void;
  const stop = subscribeWindowMode({
    listen: async (callback) => { emit = callback; return () => {}; },
    snapshot: async () => null,
  }, (snapshot) => changes.push(snapshot), (error) => assert.fail(String(error)));
  emit({ mode: 'timer', revision: -1 });
  emit({ mode: 'timer', revision: Number.NaN });
  emit({ mode: 'timer', revision: 1.5 });
  emit({ mode: 'unexpected', revision: 10 } as unknown as NativeWindowModeSnapshot);
  emit({ mode: 'main', revision: 0 });
  assert.deepEqual(changes, [{ mode: 'main', revision: 0 }]);
  stop();
  await Promise.resolve();
});
