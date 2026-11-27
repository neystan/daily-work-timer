export type NativeWindowMode = 'main' | 'timer';
export interface NativeWindowModeSnapshot { mode: NativeWindowMode; revision: number }

interface WindowModeSource {
  listen: (onchange: (snapshot: NativeWindowModeSnapshot) => void) => Promise<() => void>;
  snapshot: () => Promise<NativeWindowModeSnapshot | null>;
}

/** Listen first, then reconcile the snapshot without allowing an older response to win. */
export function subscribeWindowMode(
  source: WindowModeSource,
  onchange: (snapshot: NativeWindowModeSnapshot) => void,
  onerror: (error: unknown) => void,
): () => void {
  let active = true;
  let latestRevision = -1;
  let unlisten: (() => void) | undefined;

  function accept(snapshot: NativeWindowModeSnapshot) {
    if (!active || !snapshot || (snapshot.mode !== 'main' && snapshot.mode !== 'timer')
      || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < 0
      || snapshot.revision <= latestRevision) return;
    latestRevision = snapshot.revision;
    onchange(snapshot);
  }

  void (async () => {
    try {
      const stop = await source.listen(accept);
      if (!active) { stop(); return; }
      unlisten = stop;
      const snapshot = await source.snapshot();
      if (snapshot) accept(snapshot);
    } catch (error) {
      if (active) onerror(error);
    }
  })();

  return () => {
    active = false;
    unlisten?.();
    unlisten = undefined;
  };
}
