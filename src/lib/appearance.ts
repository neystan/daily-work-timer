import { writable } from 'svelte/store';
import { initializePointerFocus } from './pointer-focus.ts';

export type AppearanceTheme = 'light' | 'dark';

export const APPEARANCE_STORAGE_KEY = 'daily-work-timer.ui.theme.v1';

interface AppearanceStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

interface AppearanceTarget {
  dataset: { theme?: string };
}

// 只接受已有的两种外观，损坏或旧版本的值统一回到浅色。
export function resolveAppearanceTheme(value: unknown): AppearanceTheme {
  return value === 'dark' ? 'dark' : 'light';
}

// 独立读取界面外观；本地存储受限时仍允许正常打开应用。
export function readAppearanceTheme(storage: AppearanceStorage | null): AppearanceTheme {
  try { return resolveAppearanceTheme(storage?.getItem(APPEARANCE_STORAGE_KEY)); }
  catch { return 'light'; }
}

// 将界面外观与计时、任务和业务设置分开管理，切换时只改根元素属性。
export function createAppearanceController() {
  const theme = writable<AppearanceTheme>('light');
  let storage: AppearanceStorage | null = null;
  let target: AppearanceTarget | null = null;

  // 同步主题变量和设置选中态，不重新创建任何业务组件。
  function applyTheme(next: AppearanceTheme) {
    if (target) target.dataset.theme = next;
    theme.set(next);
  }

  // 入口挂载前恢复上次外观，测试可使用独立的存储和根元素。
  function initialize(nextStorage: AppearanceStorage | null, nextTarget: AppearanceTarget) {
    storage = nextStorage;
    target = nextTarget;
    applyTheme(readAppearanceTheme(storage));
  }

  // 先即时切换，再单独保存；写入失败不打断计时或撤销当前外观。
  function setTheme(next: AppearanceTheme): boolean {
    applyTheme(next);
    try {
      if (!storage) return false;
      storage.setItem(APPEARANCE_STORAGE_KEY, next);
      return true;
    } catch { return false; }
  }

  // 接收其他同源窗口的外观变更，避免反复写回存储。
  function receiveTheme(value: string | null) {
    applyTheme(resolveAppearanceTheme(value));
  }

  return { subscribe: theme.subscribe, initialize, setTheme, receiveTheme };
}

export const appearance = createAppearanceController();

// 主窗口和独立小窗入口共用初始化逻辑，不访问 Rust 偏好或业务数据库。
export function initializeAppearance(): () => void {
  let storage: Storage | null = null;
  try { storage = window.localStorage; }
  catch { /* 存储受限时保留当前会话内的外观切换。 */ }
  appearance.initialize(storage, document.documentElement);
  const stopPointerFocus = initializePointerFocus(document.documentElement, document);

  // 同源窗口修改或清空本地外观时同步显示，业务数据键保持独立。
  function handleStorage(event: StorageEvent) {
    if (event.storageArea !== storage) return;
    if (event.key === APPEARANCE_STORAGE_KEY) appearance.receiveTheme(event.newValue);
    else if (event.key === null) appearance.receiveTheme(null);
  }

  window.addEventListener('storage', handleStorage);
  // 入口销毁时释放跨窗口监听。
  return () => { window.removeEventListener('storage', handleStorage); stopPointerFocus(); };
}
