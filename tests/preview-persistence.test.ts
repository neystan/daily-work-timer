import assert from 'node:assert/strict';
import test from 'node:test';
import { createPreviewPersistence } from '../src/lib/preview-persistence.ts';
import type { PreviewEnvelope } from '../src/lib/preview-persistence.ts';
import { createPreviewState, tick, toggleTimer } from '../src/lib/preview-model.ts';

function savedSession(): PreviewEnvelope {
  const state = toggleTimer(createPreviewState(), 'task-english');
  state.tasks[0].title = 'A user task that must survive the probe';
  return { state, preferences: { soundEnabled: false, pinned: false }, updatedAt: 50 };
}

test('a resource probe runs a fresh timer without opening, writing, or subscribing to storage', () => {
  const original = JSON.stringify(savedSession());
  let persisted = original;
  let reads = 0;
  let writes = 0;
  let listeners = 0;
  const persistence = createPreviewPersistence({
    resourceProbe: true, isWidget: false, now: () => 100,
    read: () => { reads++; return persisted; },
    write: (value) => { writes++; persisted = value; },
    listen: () => { listeners++; },
  });
  const session = persistence.load();
  persistence.subscribe(() => assert.fail('The probe must not accept storage changes'));
  const advanced = tick(session.state, 60);
  persistence.save({ ...session, state: advanced });
  assert.equal(session.state.isRunning, true);
  assert.equal(session.state.activeTaskId, 'task-reading');
  assert.equal(session.state.tasks[0].title, createPreviewState().tasks[0].title);
  assert.equal(advanced.tasks[0].elapsedSeconds - session.state.tasks[0].elapsedSeconds, 60);
  assert.equal(advanced.records[0].durationSeconds - session.state.records[0].durationSeconds, 60);
  assert.deepEqual([reads, writes, listeners], [0, 0, 0]);
  assert.equal(persisted, original);
});

test('normal main startup restores user data and preferences while leaving the timer paused', () => {
  const saved = savedSession();
  const original = JSON.stringify(saved);
  let writes = 0;
  const persistence = createPreviewPersistence({
    resourceProbe: false, isWidget: false, now: () => 100,
    read: () => original,
    write: () => { writes++; },
    listen: () => {},
  });
  const restored = persistence.load();
  assert.deepEqual(restored, { ...saved, state: { ...saved.state, isRunning: false } });
  assert.equal(writes, 0, 'Loading must not change the persisted snapshot');
  assert.equal(saved.state.isRunning, true);
});

test('ordinary widget preview keeps its existing running state and storage synchronization', () => {
  const saved = savedSession();
  const writes: string[] = [];
  let emit!: (value: string) => void;
  const persistence = createPreviewPersistence({
    resourceProbe: false, isWidget: true, now: () => 100,
    read: () => JSON.stringify(saved),
    write: (value) => writes.push(value),
    listen: (onchange) => { emit = onchange; },
  });
  assert.deepEqual(persistence.load(), saved);
  const incoming: PreviewEnvelope[] = [];
  persistence.subscribe((session) => incoming.push(session));
  emit('{malformed');
  emit(JSON.stringify({ state: { tasks: [] } }));
  const next = { ...saved, state: tick(saved.state, 10), updatedAt: 110 };
  emit(JSON.stringify(next));
  assert.deepEqual(incoming, [next]);
  persistence.save(next);
  assert.deepEqual(writes.map((value) => JSON.parse(value)), [next]);
});

test('missing or invalid ordinary snapshots still start paused without a storage write', () => {
  for (const value of [null, '{invalid', '{"state":{"tasks":[]}}']) {
    const persistence = createPreviewPersistence({
      resourceProbe: false, isWidget: false, now: () => 100,
      read: () => value,
      write: () => assert.fail('Loading cannot write storage'),
      listen: () => {},
    });
    assert.deepEqual(persistence.load(), {
      state: createPreviewState(), preferences: { soundEnabled: true, pinned: true }, updatedAt: 100,
    });
  }
});
