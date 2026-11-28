/** Window-only bridge for the Tauri feasibility build. Business data remains in the preview adapter. */
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { WidgetEdge, WidgetSize } from './widget-layout';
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

/** 原生窗口紧贴小窗内容，业务数据与窗口模式保持不变。 */
export async function setNativeWidgetLayout(layout: WidgetSize & { expanded: boolean }): Promise<void> {
  if (isDesktop()) await invoke('native_set_widget_layout', { ...layout });
}

/** 将八方向拉伸交给 Windows，系统维护窗口被拖边及其对边。 */
export async function startNativeWidgetResize(edge: WidgetEdge): Promise<void> {
  if (isDesktop()) await getCurrentWindow().startResizeDragging(edge);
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
