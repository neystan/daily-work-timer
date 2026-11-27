/** Refresh the visible running clock; elapsed time remains owned by the timestamp model. */
import { writable, type Readable } from 'svelte/store';

export const SURFACE_ELAPSED = Symbol('visible main clock');

/** A hidden main page shares the live document with the widget, but needs no clock work. */
export function createSurfaceClock(source: Readable<number>) {
  const elapsed = writable(0);
  let stop: (() => void) | undefined;
  return {
    elapsed: { subscribe: elapsed.subscribe },
    setActive(active: boolean) {
      if (active && !stop) stop = source.subscribe(elapsed.set);
      else if (!active && stop) { stop(); stop = undefined; }
    },
  };
}

interface DisplayClockOptions {
  shouldRefresh: () => boolean;
  render: () => void;
  schedule: (callback: () => void) => number;
  cancel: (id: number) => void;
}

export function createDisplayClock(options: DisplayClockOptions) {
  let timer: number | undefined;
  let generation = 0;
  let disposed = false;

  function cancelPending() {
    generation++;
    if (timer !== undefined) options.cancel(timer);
    timer = undefined;
  }

  function sync() {
    cancelPending();
    if (disposed || !options.shouldRefresh()) return;
    const scheduledGeneration = generation;
    timer = options.schedule(() => {
      if (scheduledGeneration !== generation) return;
      timer = undefined;
      if (options.shouldRefresh()) {
        options.render();
        sync();
      }
    });
  }

  return { sync, stop() { disposed = true; cancelPending(); } };
}
