import assert from 'node:assert/strict';
import test from 'node:test';
import { initializePointerFocus } from '../src/lib/pointer-focus.ts';

/** 用独立事件源模拟输入方式，不创建页面、计时器或业务存储。 */
function fixture(initial?: string) {
  const target = { dataset: {} as { focusInput?: string } };
  if (initial !== undefined) target.dataset.focusInput = initial;
  const events = new EventTarget();
  // 在 Node 事件上附加键盘字段，覆盖浏览器监听实际读取的输入。
  function key(value: string, modifiers: Record<string, boolean> = {}) {
    events.dispatchEvent(Object.assign(new Event('keydown'), { key: value, ...modifiers }));
  }
  return { target, events, key };
}

test('指针取消外圈，文字和修饰键不闪现，键盘导航恢复焦点提示', () => {
  const { target, events, key } = fixture();
  const stop = initializePointerFocus(target, events);
  assert.equal(target.dataset.focusInput, 'keyboard');
  const pointer = new Event('pointerdown', { cancelable: true });
  events.dispatchEvent(pointer);
  assert.equal(target.dataset.focusInput, 'pointer');
  assert.equal(pointer.defaultPrevented, false);
  for (const name of ['a', 'Shift', 'Control', 'Backspace']) { key(name); assert.equal(target.dataset.focusInput, 'pointer'); }
  key('ArrowLeft', { ctrlKey: true });
  assert.equal(target.dataset.focusInput, 'pointer');
  for (const name of ['Tab', 'ArrowDown', 'Enter', 'Escape']) {
    key(name);
    assert.equal(target.dataset.focusInput, 'keyboard');
    events.dispatchEvent(new Event('pointerdown'));
  }
  stop();
});

test('多个入口共享监听，最后释放后恢复根属性且事件不再改变状态', () => {
  const { target, events, key } = fixture('prior-value');
  const first = initializePointerFocus(target, events);
  events.dispatchEvent(new Event('pointerdown'));
  const second = initializePointerFocus(target, events);
  assert.equal(target.dataset.focusInput, 'pointer');
  first(); first();
  key('Tab');
  assert.equal(target.dataset.focusInput, 'keyboard');
  second(); second();
  assert.equal(target.dataset.focusInput, 'prior-value');
  events.dispatchEvent(new Event('pointerdown'));
  key('Tab');
  assert.equal(target.dataset.focusInput, 'prior-value');
  const third = initializePointerFocus(target, events);
  assert.equal(target.dataset.focusInput, 'keyboard');
  third();
  assert.equal(target.dataset.focusInput, 'prior-value');
});

test('无原属性的入口销毁后完全移除根标记', () => {
  const { target, events } = fixture();
  const stop = initializePointerFocus(target, events);
  stop();
  assert.equal(Object.hasOwn(target.dataset, 'focusInput'), false);
});
