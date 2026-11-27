import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';

// 仅在内存中执行实际组件的 TypeScript；不打开浏览器，也不读写业务数据。
const projectUrl = new URL('../../', import.meta.url);
const componentUrl = new URL('src/components/FlipClock.svelte', projectUrl);
const componentPath = fileURLToPath(componentUrl);
const componentSource = readFileSync(componentUrl, 'utf8');
const scriptMatch = componentSource.match(/<script\s+lang=["']ts["']\s*>([\s\S]*?)<\/script>/);
if (!scriptMatch) throw new Error(`找不到 FlipClock 的 TypeScript script 区块：${componentPath}`);
const source = scriptMatch[1].replace(/import .*?from 'svelte';/, '');

const animationLog = [];
// 提供最小字符 DOM，只验证实际组件的动效生命周期，不模拟浏览器排版。
class ElementStub {
  // 初始化当前字符节点的内存状态。
  constructor() { this.children = []; this.dataset = {}; this.className = ''; this.attributes = {}; this.text = ''; }
  // 模拟类名更新，以检查取消时的动态标记。
  get classList() {
    const element = this;
    return {
      // 给当前节点记录动态类名。
      add(name) { element.className = `${element.className} ${name}`; },
      // 移除当前节点的指定类名。
      remove(name) {
        // 保留其余类名，模拟 DOMTokenList.remove。
        element.className = element.className.split(' ').filter((entry) => entry !== name).join(' ');
      },
    };
  }
  // 合并子字形内容，方便检查上下半片是否落到相同终态。
  get textContent() {
    // 读取各子节点的实际字形文本。
    return this.text + this.children.map((node) => node.textContent).join('');
  }
  // 原生文本替换会移除旧子节点。
  set textContent(value) { this.text = value; this.children = []; }
  // 记录完整子节点替换，保留字符轨道身份。
  replaceChildren(...children) { this.text = ''; this.children = children; }
  // 追加半片中的字形节点。
  append(...children) { this.children.push(...children); }
  // 记录读屏隐藏等属性。
  setAttribute(name, value) { this.attributes[name] = value; }
  // 记录动画配置并允许同步取消。
  animate(frames, options) {
    const animation = {
      frames, options, cancelled: false,
      // 标记这次动画已被组件取消。
      cancel() { this.cancelled = true; },
    };
    animationLog.push(animation);
    return animation;
  }
}

const timers = new Map();
const callbacks = [];
let timerId = 0;
const documentListeners = new Map();
const motionListeners = new Map();
const media = {
  matches: false,
  // 保存系统动态效果偏好的监听器。
  addEventListener(name, handler) { motionListeners.set(name, handler); },
  // 记录卸载时对动态效果监听器的清理。
  removeEventListener(name) { motionListeners.delete(name); },
};
const host = new ElementStub();
let mount;
let effect;
let intersection;
let mutation;
const document = {
  hidden: false,
  documentElement: {},
  // 创建完全驻留内存的字符节点。
  createElement() { return new ElementStub(); },
  // 保存页面可见性事件供断言显式触发。
  addEventListener(name, handler) { documentListeners.set(name, handler); },
  // 记录卸载时对页面事件的清理。
  removeEventListener(name) { documentListeners.delete(name); },
};
const sandbox = {
  Map, Math, Element: ElementStub, host, document,
  window: {
    // 返回受测试控制的动态效果偏好。
    matchMedia() { return media; },
    // 保存收尾回调，不启动真实计时器。
    setTimeout(callback, delay) { const id = ++timerId; timers.set(id, { callback, delay }); callbacks.push(callback); return id; },
    // 取消待处理任务，同时保留旧回调以检查过期调用。
    clearTimeout(id) { timers.delete(id); },
  },
  IntersectionObserver: class {
    // 保存可见性回调，由检查脚本显式触发。
    constructor(callback) { intersection = callback; }
    // VM 无需真实观察布局，测试显式发送可见性事件。
    observe() {}
    // 记录销毁路径可调用且不会新增任务。
    disconnect() {}
  },
  MutationObserver: class {
    // 保存主题变化回调，由检查脚本显式触发。
    constructor(callback) { mutation = callback; }
    // VM 仅显式发送主题变化。
    observe() {}
    // 清理接口与浏览器一致。
    disconnect() {}
  },
  // 捕获实际组件注册的挂载逻辑。
  onMount(callback) { mount = callback; },
  // 保留初始状态，后续更新由桥接代码显式驱动。
  $state(value) { return value; },
  // 直接提供实际组件所需的派生初值。
  $derived(value) { return value; },
  // 提供固定的初始展示值与任务标识。
  $props() { return { value: '01:00', resetKey: 'task-a' }; },
  // 捕获实际组件的更新逻辑。
  $effect(callback) { effect = callback; },
};
const bridge = `
clock = host;
globalThis.bridge = {
  // 执行实际组件注册的挂载回调。
  mount() { return onMountCallback(); },
  // 修改组件输入后执行实际组件的响应逻辑，不另写翻页实现。
  update(next, settings = {}) {
    value = next;
    if ('visible' in settings) visible = settings.visible;
    if ('animate' in settings) animate = settings.animate;
    if ('key' in settings) resetKey = settings.key;
    effectCallback();
  },
};`;
vm.createContext(sandbox);
vm.runInContext(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText, sandbox, { filename: componentPath });
sandbox.onMountCallback = mount;
sandbox.effectCallback = effect;
vm.runInContext(bridge, sandbox);
const destroy = sandbox.bridge.mount();
const update = sandbox.bridge.update;
// 读取逻辑字符，每个数字终态应恰好保留上下两片。
function digits() {
  // 按实际字符轨道顺序读取逻辑值。
  return host.children.map((node) => node.dataset.value).join('');
}
// 检查所有过渡都已同步结束，且终态不会读到旧字形。
function assertSettled(value) {
  assert.equal(digits(), value);
  assert.equal(timers.size, 0);
  // 检查每次动画均已被同步取消。
  assert.equal(animationLog.filter((animation) => !animation.cancelled).length, 0);
  // 仅检查数字节点，分隔符不使用上下半片。
  for (const node of host.children.filter((node) => /\d/.test(node.dataset.value))) {
    assert.equal(node.children.length, 2);
    assert.equal(node.textContent, node.dataset.value.repeat(2));
  }
}

assertSettled('01:00');
const firstDigit = host.children[0];
const separator = host.children[2];
update('00:59');
assert.equal(digits(), '00:59');
assert.equal(timers.size, 3);
assert.equal(animationLog.length, 6);
assert.equal(host.children[0], firstDigit);
assert.equal(host.children[2], separator);
// 每个翻页动画都必须保持组件约定的 240 毫秒。
assert.equal(animationLog.every((animation) => animation.options.duration === 240), true);
const staleCallback = callbacks.at(-1);
update('00:58');
const currentAnimation = animationLog.at(-1);
staleCallback();
assert.equal(currentAnimation.cancelled, false);
assert.equal(digits(), '00:58');
update('00:58', { animate: false });
assertSettled('00:58');
update('00:57', { animate: true });
assert.equal(timers.size, 1);
update('00:57', { visible: false });
assertSettled('00:57');
update('00:56');
assertSettled('00:56');
update('00:56', { visible: true });
assertSettled('00:56');
update('00:55');
media.matches = true;
motionListeners.get('change')();
assertSettled('00:55');
update('00:54');
assertSettled('00:54');
media.matches = false;
update('00:53');
document.hidden = true;
documentListeners.get('visibilitychange')();
assertSettled('00:53');
document.hidden = false;
update('00:52');
intersection([{ isIntersecting: false }]);
assertSettled('00:52');
update('00:51');
assertSettled('00:51');
intersection([{ isIntersecting: true }]);
update('00:50');
update('25:41', { key: 'task-b' });
assertSettled('25:41');
update('25:40');
mutation();
assertSettled('25:40');
update('125:00:01');
assertSettled('125:00:01');
update('125:00:00');
destroy();
assertSettled('125:00:00');
assert.equal(documentListeners.size, 0);
assert.equal(motionListeners.size, 0);
console.log('FlipClock实际脚本VM检查通过：首次静态、仅变化数字、240ms、旧回调、暂停、隐藏、减少动态、离屏、切任务、主题、长格式、卸载清理。');
