import { mountStats } from './stats-sketches.js';
import { mountWidget } from './widget-sketches.js';

const statsMount = document.getElementById('stats-mount');
const feedback = document.getElementById('widget-feedback');
let statsVariant = 'chart';
let statsPreview;
let spentSeconds = 4366;
let detailRunning = true;

// 区分草图中的鼠标与键盘操作，鼠标点击后不显示外围焦点框。
function usePointer() { document.documentElement.dataset.input = 'pointer'; }
// 键盘导航保留可见焦点，方便在图表、小窗和编辑入口间移动。
function useKeyboard(event) {
  if (['Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) document.documentElement.dataset.input = 'keyboard';
}
document.addEventListener('pointerdown', usePointer, true);
document.addEventListener('keydown', useKeyboard, true);
usePointer();

// 草图的外观只在本页生效，不写入应用外观或任何业务存储。
function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelectorAll('[data-theme-choice]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.themeChoice === theme)));
  document.querySelectorAll('[data-detail-theme]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.detailTheme === theme)));
}

// 在草图分组间切换，不改变已经点选的图表和示例状态。
function showPanel(name) {
  document.querySelectorAll('.sketch-panel').forEach((panel) => panel.hidden = panel.id !== `${name}-panel`);
  document.querySelectorAll('[data-panel]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.panel === name)));
}

// 两种统计布局独立比较，图表内部交互由各草图维护。
function showStats(variant) {
  statsVariant = variant;
  statsPreview?.destroy();
  statsPreview = mountStats(statsMount, statsVariant);
  document.querySelectorAll('[data-stats-variant]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.statsVariant === variant)));
  document.getElementById('stats-note').textContent = variant === 'chart' ? '悬停查看时段明细；范围较大时自动汇总。' : '圆环与任务颜色对应，悬停突出所选任务。';
}

// 将草图状态传给小窗，不运行持续倒计时。
function updateWidgetSamples() {
  window.dispatchEvent(new CustomEvent('sketch-state', { detail: {
    state: document.getElementById('widget-state').value,
    long: !document.getElementById('widget-short-time').checked,
    longTitle: document.getElementById('widget-long-title').checked,
  } }));
}

// 用稳定的时分秒字符串演示修正后的显示。
function clock(seconds) {
  const total = Math.max(0, Math.floor(seconds));
  return [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60].map((part) => String(part).padStart(2, '0')).join(':');
}

// 只更新草图中的同一份时长，页面不会接触真实任务或历史记录。
function renderDuration() {
  document.querySelectorAll('[data-duration-edit]').forEach((button) => button.textContent = clock(spentSeconds));
  const value = clock(Math.abs(10800 - spentSeconds));
  document.querySelector('.detail-digits').innerHTML = [...value].map((digit) => `<span class="${digit === ':' ? 'sk-flip-colon' : 'sk-flip-digit'}">${digit}</span>`).join('');
  document.querySelector('.detail-digits').setAttribute('aria-label', `${spentSeconds > 10800 ? '超时' : '剩余时间'} ${value}`);
  const progress = spentSeconds <= 10800 ? (10800 - spentSeconds) / 10800 : (spentSeconds - 10800) % 10800 / 10800;
  document.querySelector('.detail-fill').setAttribute('stroke-dasharray', `${progress * 100} 100`);
  document.querySelector('.detail-fill').style.stroke = spentSeconds > 10800 ? 'var(--sk-indicatororange)' : 'var(--sk-accent)';
  document.getElementById('detail-total').textContent = clock(spentSeconds);
  const indicator = document.querySelector('.detail-indicator');
  const color = !detailRunning ? 'var(--sk-secondary)' : spentSeconds > 10800 ? 'var(--sk-indicatororange)' : 'var(--sk-indicatorblue)';
  indicator.style.background = color;
  indicator.style.boxShadow = detailRunning ? `0 0 7px color-mix(in srgb, ${color} 60%, transparent)` : 'none';
}

// 点击原时长文字直接进入编辑，确认与取消均不新增常驻按钮。
function editDuration(button) {
  if (button.hidden) return;
  const input = document.createElement('input');
  input.className = 'duration-input';
  input.value = clock(spentSeconds);
  input.setAttribute('aria-label', '修正已投入时长，小时:分钟:秒');
  let settled = false;
  // 收起临时输入框，只有合法确认才修改示例数字。
  function finish(save) {
    if (settled) return;
    if (save) {
      const match = /^(\d{1,4}):([0-5]\d):([0-5]\d)$/.exec(input.value.trim());
      if (!match) { document.getElementById('duration-error').textContent = '请输入时:分:秒，例如 01:30:00'; input.focus(); return; }
      spentSeconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
    }
    settled = true;
    input.remove();
    button.hidden = false;
    document.getElementById('duration-error').textContent = '';
    renderDuration();
    button.focus();
  }
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === 'Escape') { event.preventDefault(); finish(event.key === 'Enter'); }
  });
  input.addEventListener('blur', () => finish(false));
  button.hidden = true;
  button.insertAdjacentElement('afterend', input);
  input.focus(); input.select();
}

document.querySelectorAll('[data-theme-choice]').forEach((button) => button.addEventListener('click', () => setTheme(button.dataset.themeChoice)));
document.querySelectorAll('[data-detail-theme]').forEach((button) => button.addEventListener('click', () => setTheme(button.dataset.detailTheme)));
document.querySelectorAll('[data-panel]').forEach((button) => button.addEventListener('click', () => showPanel(button.dataset.panel)));
document.querySelectorAll('[data-stats-variant]').forEach((button) => button.addEventListener('click', () => showStats(button.dataset.statsVariant)));
document.querySelectorAll('[data-duration-edit]').forEach((button) => button.addEventListener('click', () => editDuration(button)));
document.getElementById('widget-state').addEventListener('change', updateWidgetSamples);
document.getElementById('widget-short-time').addEventListener('change', updateWidgetSamples);
document.getElementById('widget-long-title').addEventListener('change', updateWidgetSamples);
document.getElementById('detail-toggle').addEventListener('click', (event) => { detailRunning = !detailRunning; event.currentTarget.textContent = detailRunning ? '暂停' : '继续'; renderDuration(); });
document.getElementById('detail-complete').addEventListener('click', () => { spentSeconds = Math.max(spentSeconds, 10800); detailRunning = false; document.getElementById('detail-toggle').textContent = '继续'; renderDuration(); });
window.addEventListener('sketch-open', () => feedback.textContent = '打开主窗口 · 图标反馈示意');
mountWidget(document.getElementById('widget-clock'), 'clock');
showStats('chart');
updateWidgetSamples();
renderDuration();

// 可直接打开某版草图进行对照与截图，不保存选择或访问业务数据。
const previewView = new URLSearchParams(location.search).get('view') ?? '';
if (previewView.includes('light')) setTheme('light');
if (previewView.startsWith('widgets')) showPanel('widgets');
else if (previewView.startsWith('details')) showPanel('edit');
else if (previewView.startsWith('share')) showStats('share');
