/** Window-only bridge for the Tauri feasibility build. Business data remains in the preview adapter. */
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import type { WidgetEdge, WidgetSize } from './widget-layout';
import { subscribeWindowMode } from './native-window-mode';
import type { NativeWindowMode, NativeWindowModeSnapshot } from './native-window-mode';
import { transitionWindowMode } from './surface-motion';
import { requestModeMorph } from './surface-morph';
import type { MotionPlan, MotionRect, MotionResult, MotionTarget } from './surface-morph';

export type { NativeWindowMode, NativeWindowModeSnapshot } from './native-window-mode';

export function isDesktop(): boolean { return isTauri(); }

export async function openTimerWindow(): Promise<void> {
  if (isDesktop()) await requestModeMorph('timer', () => transitionWindowMode('timer', () => requestNativeMode('native_open_timer')));
  else window.open('/timer.html?from=main', 'daily-timer-widget', 'popup,width=380,height=260');
}

export async function openMainWindow(): Promise<void> {
  if (isDesktop()) await requestModeMorph('main', () => transitionWindowMode('main', () => requestNativeMode('native_open_main')));
  else window.open('/?from=timer', 'daily-timer-main');
}

export async function setNativePinned(pinned: boolean): Promise<void> {
  if (isDesktop()) await invoke('native_set_pinned', { pinned });
}

/** 保存恢复位置并取得窗口过渡两端的物理客户区，尚不提交业务窗口模式。 */
export async function beginNativeMotion(target: MotionTarget, widget?: WidgetSize): Promise<MotionPlan> {
  return invoke<MotionPlan>('native_begin_motion', { target, widgetWidth: widget?.width, widgetHeight: widget?.height });
}

/** 同一进度一次提交窗口位置和尺寸，返回实际物理边界供画面跟随。 */
export async function stepNativeMotion(token: number, progress: number): Promise<MotionRect | null> {
  return invoke<MotionRect | null>('native_step_motion', { token, progress });
}

/** 动画终点才恢复装饰或进入系统全屏；失败取消会恢复来源窗口。 */
export async function finishNativeMotion(token: number, cancel = false): Promise<MotionResult | null> {
  const result = await invoke<MotionResult | null>('native_finish_motion', { token, cancel });
  if (result) window.dispatchEvent(new CustomEvent('native-mode-committed', { detail: result }));
  return result;
}

/** 原生响应也携带版本，事件迟到或丢失时仍可完成页面准备，同版本由订阅器去重。 */
async function requestNativeMode(command: string): Promise<void> {
  const snapshot = await invoke<NativeWindowModeSnapshot>(command, { deferPresentation: true });
  window.dispatchEvent(new CustomEvent('native-mode-committed', { detail: snapshot }));
}

/** 目标页面完成布局后揭示对应原生窗口，旧版本回复不影响当前模式。 */
export async function presentNativeMode(mode: NativeWindowMode, revision: number): Promise<boolean> {
  return !isDesktop() || invoke<boolean>('native_present_mode', { mode, revision });
}

/** 原生窗口紧贴小窗内容，业务数据与窗口模式保持不变。 */
export async function setNativeWidgetLayout(layout: WidgetSize & { expanded: boolean; layoutRevision?: number }): Promise<void> {
  if (isDesktop()) await invoke('native_set_widget_layout', { width: layout.width, height: layout.height, expanded: layout.expanded, layoutRevision: layout.layoutRevision });
}

/** 将八方向拉伸交给 Windows，系统维护窗口被拖边及其对边。 */
export async function startNativeWidgetResize(edge: WidgetEdge): Promise<void> {
  if (isDesktop()) await getCurrentWindow().startResizeDragging(edge);
}

/** 系统缩放循环结束时的客户区尺寸（CSS 像素）与光标是否仍在窗口内。 */
export interface NativeResizeEnd { width: number; height: number; inside: boolean; sized: boolean }

/** 系统拖动循环期间网页收不到松开事件，由原生层在循环结束时立即通知。 */
export function onNativeWidgetResizeEnd(callback: (end: NativeResizeEnd) => void): () => void {
  if (!isDesktop()) return () => {};
  let stop: (() => void) | null = null;
  let disposed = false;
  void listen<NativeResizeEnd>('native-widget-resize-end', (event) => callback(event.payload)).then((unlisten) => {
    if (disposed) unlisten(); else stop = unlisten;
  }).catch(() => {});
  return () => { disposed = true; stop?.(); };
}

/** 光标是否仍在原生窗口客户区内；离开事件坐标不可靠时用它确认。 */
export async function nativeCursorInside(): Promise<boolean> {
  return isDesktop() ? await invoke<boolean>('native_cursor_inside') : false;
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
    listen: async (callback) => {
      // 同时接收系统模式事件与命令返回值，隐藏窗口不依赖动画帧传递确认。
      const committed = (event: Event) => callback((event as CustomEvent<NativeWindowModeSnapshot>).detail);
      window.addEventListener('native-mode-committed', committed);
      try {
        const stop = await listen<NativeWindowModeSnapshot>('native-window-mode', (event) => callback(event.payload));
        return () => { stop(); window.removeEventListener('native-mode-committed', committed); };
      } catch (error) { window.removeEventListener('native-mode-committed', committed); throw error; }
    },
    snapshot: async () => {
      const runtime = await nativeRuntimeInfo();
      return runtime ? { mode: runtime.windowMode, revision: runtime.windowModeRevision } : null;
    },
  }, onchange, onerror);
}
