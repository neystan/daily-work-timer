import assert from 'node:assert/strict';
import test from 'node:test';
import { createDisplayClock } from '../src/lib/display-clock.ts';

function fixture() {
  let running = false;
  let visible = true;
  let renders = 0;
  let elapsed = 0;
  const pending = new Map<number, () => void>();
  let nextId = 0;
  const clock = createDisplayClock({
    shouldRefresh: () => running && visible,
    render: () => { renders++; elapsed = now - startedAt; },
    schedule: (callback) => { const id = ++nextId; pending.set(id, callback); return id; },
    cancel: (id) => { pending.delete(id); },
  });
  let now = 0;
  const startedAt = now;
  return {
    clock, pending,
    setRunning(value: boolean) { running = value; clock.sync(); },
    setVisible(value: boolean) { visible = value; clock.sync(); },
    fire(seconds: number) {
      now += seconds;
      const callback = pending.values().next().value;
      pending.clear();
      callback?.();
    },
    get renders() { return renders; },
    get elapsed() { return elapsed; },
  };
}

test('a paused or hidden display schedules no recurring work', () => {
  const f = fixture();
  f.clock.sync();
  assert.equal(f.pending.size, 0);
  f.setRunning(true);
  assert.equal(f.pending.size, 1);
  f.setVisible(false);
  assert.equal(f.pending.size, 0);
  f.fire(120);
  assert.equal(f.renders, 0);
  f.setVisible(true);
  assert.equal(f.pending.size, 1);
  f.fire(1);
  assert.equal(f.elapsed, 121, 'time comes from the timestamp, not the number of callbacks');
  f.setRunning(false);
  assert.equal(f.pending.size, 0);
});

test('repeated external changes leave only one refresh scheduled', () => {
  const f = fixture();
  f.setRunning(true);
  f.clock.sync();
  f.clock.sync();
  assert.equal(f.pending.size, 1);
  f.fire(1);
  assert.equal(f.renders, 1);
  assert.equal(f.pending.size, 1);
  f.clock.stop();
  assert.equal(f.pending.size, 0);
  f.clock.sync();
  assert.equal(f.pending.size, 0, 'a disposed page cannot restart refreshes from a later event');
});

test('an already queued callback cannot repaint after the display is hidden', () => {
  const f = fixture();
  f.setRunning(true);
  const staleCallback = f.pending.values().next().value!;
  f.setVisible(false);
  staleCallback();
  assert.equal(f.renders, 0);
  assert.equal(f.pending.size, 0);
});
