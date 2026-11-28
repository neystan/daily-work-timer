interface FocusTarget { dataset: { focusInput?: string } }
interface FocusSession { users: number; dispose: () => void }

const sessions = new WeakMap<FocusTarget, FocusSession>();
const navigationKeys = new Set(['Tab', 'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Enter', ' ', 'Escape']);

/** 仅按输入方式控制焦点外观，不移走焦点、不改变文字选择或保存任何偏好。 */
export function initializePointerFocus(target: FocusTarget, events: EventTarget): () => void {
  let session = sessions.get(target);
  if (!session) {
    const previous = target.dataset.focusInput;
    target.dataset.focusInput = 'keyboard';
    // 在控件接收指针之前取消焦点外圈，后续主动聚焦也沿用鼠标方式。
    function handlePointer() { target.dataset.focusInput = 'pointer'; }
    // 仅导航按键恢复提示，文本输入及单独修饰键不会让外圈反复出现。
    function handleKey(event: Event) {
      const key = event as KeyboardEvent;
      if (!key.altKey && !key.ctrlKey && !key.metaKey && navigationKeys.has(key.key)) target.dataset.focusInput = 'keyboard';
    }
    events.addEventListener('pointerdown', handlePointer, { capture: true });
    events.addEventListener('keydown', handleKey, { capture: true });
    // 最后一个入口销毁时释放监听，并恢复安装前的根属性。
    function dispose() {
      events.removeEventListener('pointerdown', handlePointer, { capture: true });
      events.removeEventListener('keydown', handleKey, { capture: true });
      if (previous === undefined) delete target.dataset.focusInput;
      else target.dataset.focusInput = previous;
      sessions.delete(target);
    }
    session = { users: 0, dispose };
    sessions.set(target, session);
  }
  session.users++;
  let released = false;
  // 同页多个入口共享一次监听，重复释放不会提前撤销其他入口的设置。
  return () => {
    if (released) return;
    released = true;
    session.users--;
    if (session.users === 0) session.dispose();
  };
}
