import assert from 'node:assert/strict';
import test from 'node:test';
import { writable, type Readable } from 'svelte/store';
import * as clockModule from '../src/lib/display-clock.ts';

test('hidden main surfaces unsubscribe from the running clock and catch up when shown', () => {
  const factory = (clockModule as unknown as {
    createSurfaceClock?: (source: Readable<number>) => {
      elapsed: Readable<number>; setActive: (active: boolean) => void;
    };
  }).createSurfaceClock;
  assert.equal(typeof factory, 'function', 'a surface must gate its clock subscription');
  const clock = writable(12);
  let subscriptions = 0;
  const source: Readable<number> = { subscribe(run) {
    subscriptions++;
    const stop = clock.subscribe(run);
    return () => { subscriptions--; stop(); };
  } };
  const surface = factory!(source);
  const values: number[] = [];
  const stop = surface.elapsed.subscribe((value) => values.push(value));
  surface.setActive(true);
  assert.equal(subscriptions, 1);
  assert.equal(values.at(-1), 12);
  surface.setActive(false);
  assert.equal(subscriptions, 0);
  const hiddenValues = [...values];
  clock.set(24);
  clock.set(35);
  assert.deepEqual(values, hiddenValues, 'hidden components must receive no per-second work');
  surface.setActive(true);
  assert.equal(values.at(-1), 35, 'showing a surface immediately catches up to the timestamp clock');
  surface.setActive(true);
  assert.equal(subscriptions, 1, 'repeated visibility events cannot duplicate subscriptions');
  surface.setActive(false);
  stop();
  assert.equal(subscriptions, 0);
});
