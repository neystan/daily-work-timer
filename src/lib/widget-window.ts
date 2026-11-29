/**
 * 小窗模式下原生层让 WebView 不小于展开尺寸并贴住窗口左下角，悬停伸缩只移动窗口边界。
 * 此时 innerWidth/innerHeight 是 WebView 尺寸，可见客户区以这里记录的原生尺寸为准。
 */
import { invoke, isTauri } from '@tauri-apps/api/core';
import type { WidgetSize } from './widget-layout';

let visible: WidgetSize | null = null;
let floor: WidgetSize & { top: boolean } = { width: 0, height: 0, top: false };

/** 原生对展开态和收起态分别有最小客户区，可见尺寸与之一致。 */
export function widgetClientSize(layout: WidgetSize & { expanded: boolean }): WidgetSize {
  return layout.expanded
    ? { width: Math.max(180, layout.width), height: Math.max(72, layout.height) }
    : { width: Math.max(64, layout.width), height: Math.max(36, layout.height) };
}

/** 当前可见客户区（CSS 像素）；未进入小窗时退回视口尺寸。 */
export function widgetWindowSize(): WidgetSize {
  return visible ?? { width: window.innerWidth, height: window.innerHeight };
}

/** 卡片跟随可见客户区，未设置时卡片仍铺满视口。 */
export function setWidgetWindowSize(size: WidgetSize | null): void {
  visible = size;
  const style = document.documentElement.style;
  if (size) {
    style.setProperty('--widget-window-width', `${size.width}px`);
    style.setProperty('--widget-window-height', `${size.height}px`);
  } else {
    style.removeProperty('--widget-window-width');
    style.removeProperty('--widget-window-height');
  }
}

/** 当前 WebView 下限的物理高度；窗口过渡画布据此换算视口在屏幕上的原点。 */
export function webviewFloorHeight(scale: number): number {
  return floor.height > 0 && !floor.top ? Math.round(floor.height * scale) : 0;
}

/** 设置 WebView 下限（CSS 像素，null 解除）；小窗与原生的展开最小尺寸取同一下限。 */
export async function setWebviewFloor(size: WidgetSize | null): Promise<void> {
  const next = size ? { width: Math.max(180, size.width), height: Math.max(72, size.height), top: false } : { width: 0, height: 0, top: false };
  if (next.width === floor.width && next.height === floor.height && next.top === floor.top) return;
  floor = next;
  if (isTauri()) await invoke('native_set_webview_floor', { width: next.width, height: next.height, top: false });
}

/**
 * 沉浸过渡期间把 WebView 固定为两端较大的尺寸并贴住左上角（CSS 像素，null 解除）：
 * 起止都不移动网页原点，逐帧只移动窗口而不按新尺寸重排网页。
 */
export async function holdWebviewSize(size: WidgetSize | null): Promise<void> {
  floor = size ? { width: size.width, height: size.height, top: true } : { width: 0, height: 0, top: false };
  if (isTauri()) await invoke('native_set_webview_floor', { width: floor.width, height: floor.height, top: !!size });
}
