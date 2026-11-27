/** Window-only bridge for the Tauri feasibility build. Business data remains in the preview adapter. */
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { subscribeWindowMode } from './native-window-mode';
import type { NativeWindowMode, NativeWindowModeSnapshot } from './native-window-mode';

export type { NativeWindowMode, NativeWindowModeSnapshot } from './native-window-mode';

export function isDesktop(): boolean { return isTauri(); }

export async function openTimerWindow(): Promise<void> {
  if (isDesktop()) await invoke('native_open_timer');
  else window.open('/timer.html', 'daily-timer-widget', 'popup,width=380,height=260');
}

export async function openMainWindow(): Promise<void> {
  if (isDesktop()) await invoke('native_open_main');
  else window.open('/', 'daily-timer-main');
}

export async function setNativePinned(pinned: boolean): Promise<void> {
  if (isDesktop()) await invoke('native_set_pinned', { pinned });
}

export interface NativeRuntimeInfo {
  appVersion: string;
  rootProcessId: number;
  mode: 'feasibility' | 'native';
  windowMode: NativeWindowMode;
  windowModeRevision: number;
}
export async function nativeRuntimeInfo(): Promise<NativeRuntimeInfo | null> {
  return isDesktop() ? await invoke<NativeRuntimeInfo>('native_runtime_info') : null;
}

export function subscribeNativeWindowMode(
  onchange: (snapshot: NativeWindowModeSnapshot) => void,
  onerror: (error: unknown) => void,
): () => void {
  if (!isDesktop()) return () => {};
  return subscribeWindowMode({
    listen: (callback) => listen<NativeWindowModeSnapshot>('native-window-mode', (event) => callback(event.payload)),
    snapshot: async () => {
      const runtime = await nativeRuntimeInfo();
      return runtime ? { mode: runtime.windowMode, revision: runtime.windowModeRevision } : null;
    },
  }, onchange, onerror);
}
