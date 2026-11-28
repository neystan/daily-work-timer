const icons = {
  pin: '<path d="m8 3 8 0-1 6 3 3v2H6v-2l3-3-1-6Z"/><path d="M12 14v7"/>',
  open: '<path d="M8 5H5v14h14v-3M12 5h7v7M10 14l9-9"/>',
  play: '<path d="m8 5 11 7-11 7V5Z"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
};

// 用统一线宽的几何图标标识草图操作，不依赖图片或外部资源。
function icon(name) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
}

const styles = `
.ws-sketch{position:absolute;box-sizing:border-box;font-family:'Segoe UI Variable Text','Segoe UI','Microsoft YaHei UI',sans-serif;color:var(--sk-text);background:var(--sk-surface);border:1px solid var(--sk-border);border-radius:9px;padding:8px 12px;user-select:none;isolation:isolate;transition:height 160ms ease-out,width 160ms ease-out,left 160ms ease-out,top 160ms ease-out}
.ws-sketch *{box-sizing:border-box}
.ws-sketch[data-expanded="false"]{background:transparent;border-color:color-mix(in srgb,var(--sk-text) 22%,transparent)}
.ws-header{display:flex;align-items:center;gap:7px;min-width:0;height:22px;opacity:1;visibility:visible;transition:opacity 120ms ease-out}
.ws-sketch[data-expanded="false"] .ws-header{opacity:0;visibility:hidden;pointer-events:none}
.ws-title{margin:0;min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;line-height:18px;font-weight:500}
.ws-dot{width:6px;height:6px;flex:0 0 6px;border-radius:50%;background:var(--sk-secondary);opacity:.65}
.ws-sketch[data-state="running"] .ws-dot{opacity:1;background:var(--sk-indicatorblue,var(--sk-accent));box-shadow:0 0 5px color-mix(in srgb,var(--sk-indicatorblue,var(--sk-accent)) 55%,transparent)}
.ws-sketch[data-state="overtime"] .ws-dot{opacity:1;background:var(--sk-indicatororange);box-shadow:0 0 5px color-mix(in srgb,var(--sk-indicatororange) 55%,transparent)}
.ws-controls{display:flex;gap:2px;margin-right:-4px;flex:0 0 auto}
.ws-sketch button{font:inherit;display:inline-flex;align-items:center;justify-content:center;padding:0;width:24px;height:24px;border:0;border-radius:4px;color:var(--sk-secondary);background:transparent;cursor:pointer}
.ws-sketch button:hover{color:var(--sk-text);background:var(--sk-subtle)}
.ws-sketch button:focus:not(:focus-visible),.ws-sketch:focus:not(:focus-visible){outline:none;box-shadow:none}
.ws-sketch button:focus-visible,.ws-sketch:focus-visible{outline:2px solid var(--sk-accent);outline-offset:2px}
.ws-sketch button svg{width:15px;height:15px}
.ws-sketch .ws-pin[aria-pressed="true"]{color:var(--sk-accent)}
.ws-time-row{position:absolute;left:12px;right:12px;top:32px;bottom:6px;display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
.ws-time{display:block;flex:0 0 auto;min-width:0;font-family:'Bahnschrift','Segoe UI',sans-serif;font-variant-numeric:tabular-nums;font-size:var(--ws-font-size,34px);font-weight:400;line-height:1.15;letter-spacing:0;white-space:nowrap}
.ws-sketch[data-expanded="false"] .ws-time-row{inset:0;justify-content:center;height:auto}
.ws-sketch[data-expanded="false"] .ws-time{transform:translateY(.08em)}
.ws-sketch .ws-toggle{width:28px;height:30px;flex:0 0 28px;color:var(--sk-accent);opacity:1;visibility:visible;transition:opacity 120ms ease-out}
.ws-sketch[data-expanded="false"] .ws-toggle{display:none}
.ws-sketch .ws-toggle svg{width:18px;height:18px}
.ws-sketch[data-overtime="true"] .ws-time{color:var(--sk-indicatororange)}
.ws-feedback{position:absolute;bottom:calc(100% + 9px);right:0;padding:5px 8px;border-radius:5px;background:var(--sk-subtle);color:var(--sk-text);font-size:12px;line-height:18px;white-space:nowrap;pointer-events:none}
.ws-feedback[hidden]{display:none}
.ws-resize-handle{position:absolute;z-index:5;touch-action:none}
.ws-resize-handle[data-edge="n"]{left:8px;right:8px;top:0;height:5px;cursor:n-resize}
.ws-resize-handle[data-edge="s"]{left:8px;right:8px;bottom:0;height:5px;cursor:s-resize}
.ws-resize-handle[data-edge="e"]{top:8px;bottom:8px;right:0;width:5px;cursor:e-resize}
.ws-resize-handle[data-edge="w"]{top:8px;bottom:8px;left:0;width:5px;cursor:w-resize}
.ws-resize-handle[data-edge="ne"]{right:0;top:0;width:9px;height:9px;cursor:ne-resize}
.ws-resize-handle[data-edge="nw"]{left:0;top:0;width:9px;height:9px;cursor:nw-resize}
.ws-resize-handle[data-edge="se"]{right:0;bottom:0;width:9px;height:9px;cursor:se-resize}
.ws-resize-handle[data-edge="sw"]{left:0;bottom:0;width:9px;height:9px;cursor:sw-resize}
.ws-sketch[data-resizing="true"]{transition:none}
@media(prefers-reduced-motion:reduce){.ws-sketch,.ws-header,.ws-sketch .ws-toggle{transition:none}}
`;

// 将可悬停展开、边缘缩放的小窗挂到草图舞台，不操作真实桌面窗口。
export function mountWidget(root, variant = 'clock') {
  const state = { mode: 'running', long: true, pinned: true, overtime: false, longTitle: false,
    width: 232, height: 82, left: 0, top: 0, hovered: false, keyboard: false, touched: false, closed: false };
  const priorPosition = root.style.position;
  root.style.position = 'relative';
  root.innerHTML = `<style>${styles}</style><section class="ws-sketch ws-clock" data-state="running" data-expanded="false" data-variant="${variant}" aria-label="桌面计时小窗草图，聚焦可展开操作" tabindex="0">
    <div class="ws-header"><span class="ws-dot" role="img" aria-label="正在计时"></span><h3 class="ws-title" title="后端学习">后端学习</h3><div class="ws-controls">
      <button class="ws-pin" type="button" aria-label="取消置顶" title="取消置顶" aria-pressed="true">${icon('pin')}</button>
      <button class="ws-open" type="button" aria-label="打开主窗口" title="打开主窗口">${icon('open')}</button>
    </div></div><div class="ws-time-row"><span class="ws-time" role="timer" aria-live="off">02:53:16</span><button class="ws-toggle" type="button" aria-label="暂停计时" title="暂停计时">${icon('pause')}</button></div>
    <span class="ws-feedback" role="status" hidden></span>
    ${['n', 'e', 's', 'w', 'ne', 'nw', 'se', 'sw'].map((edge) => `<span class="ws-resize-handle" data-edge="${edge}" aria-hidden="true"></span>`).join('')}
  </section>`;
  const widget = root.querySelector('.ws-sketch');
  const pin = root.querySelector('.ws-pin');
  const toggle = root.querySelector('.ws-toggle');
  const feedback = root.querySelector('.ws-feedback');
  let resizing = null;
  let keyboardInput = false;
  let stageWidth = 0;
  let stageHeight = 0;

  // 按数字字号限制展开最小高度，避免默认留白，也防止缩小时标题和时间重叠。
  function contentHeight(width) {
    const fontSize = Math.max(24, Math.min(42, (width - 62) / 5));
    return Math.max(72, Math.ceil(fontSize * 1.15) + 42);
  }

  // 舞台从隐藏变为显示或改变宽度时重新约束位置，不让草图留在可见范围外。
  function fitStage() {
    const width = root.clientWidth, height = root.clientHeight;
    if (width <= 0 || height <= 0) return;
    state.width = Math.min(state.width, Math.max(180, width));
    state.height = Math.max(contentHeight(state.width), Math.min(state.height, height));
    state.left = Math.max(0, Math.min(width - state.width, stageWidth ? state.left + (width - stageWidth) / 2 : (width - state.width) / 2));
    state.top = Math.max(0, Math.min(height - state.height, stageHeight ? state.top + (height - stageHeight) / 2 : (height - state.height) / 2));
    stageWidth = width; stageHeight = height;
    render();
  }

  // 根据指针、键盘和缩放状态展开，鼠标点击留下的焦点不会强行常驻展开。
  function expanded() { return resizing !== null || !state.closed && (state.hovered || state.keyboard || state.touched); }

  // 同步草图尺寸和本地演示状态，不使用额外计时器或业务存储。
  function render() {
    const isExpanded = expanded();
    const fontSize = Math.max(24, Math.min(42, (state.width - 62) / 5));
    widget.dataset.state = state.mode;
    widget.dataset.overtime = String(state.overtime);
    widget.dataset.expanded = String(isExpanded);
    widget.dataset.resizing = String(resizing !== null);
    widget.style.width = `${state.width}px`;
    widget.style.setProperty('--ws-font-size', `${fontSize}px`);
    const title = state.longTitle ? '阅读《深入理解计算机系统》第三章与课后习题' : '后端学习';
    root.querySelector('.ws-title').textContent = title;
    root.querySelector('.ws-title').title = title;
    const time = root.querySelector('.ws-time');
    time.textContent = state.overtime ? (state.long ? '01:12:08' : '12:08') : (state.long ? '02:53:16' : '45:00');
    time.setAttribute('aria-label', `${state.overtime ? '超时' : '剩余'} ${time.textContent}`);
    // 收起边框紧贴真实数字宽度，展开后保持同一中心，移入不会来回抖动。
    const textWidth = time.getBoundingClientRect().width || fontSize * (time.textContent.length > 5 ? 3.65 : 2.3);
    const width = isExpanded ? state.width : Math.min(state.width, Math.ceil(textWidth) + 16);
    const height = isExpanded ? Math.max(state.height, contentHeight(state.width)) : Math.ceil(fontSize * 1.15) + 12;
    widget.style.width = `${width}px`; widget.style.height = `${height}px`;
    widget.style.left = `${state.left + (state.width - width) / 2}px`;
    widget.style.top = `${state.top + (state.height - height) / 2}px`;
    root.querySelector('.ws-dot').setAttribute('aria-label', state.mode === 'paused' ? '已暂停' : state.mode === 'overtime' ? '正在超时计时' : '正在计时');
    pin.setAttribute('aria-pressed', String(state.pinned));
    pin.setAttribute('aria-label', state.pinned ? '取消置顶' : '置顶');
    pin.title = state.pinned ? '取消置顶' : '置顶';
    toggle.innerHTML = icon(state.mode === 'paused' ? 'play' : 'pause');
    toggle.setAttribute('aria-label', state.mode === 'paused' ? '开始计时' : '暂停计时');
    toggle.title = state.mode === 'paused' ? '开始计时' : '暂停计时';
  }

  // 点击置顶仅切换草图图标，不更改任何原生窗口。
  function togglePin() { state.pinned = !state.pinned; feedback.hidden = true; render(); }
  // 点击开始或暂停仅切换示例状态，超时暂停不会改回正常时间。
  function toggleRunning() { state.mode = state.mode === 'paused' ? (state.overtime ? 'overtime' : 'running') : 'paused'; feedback.hidden = true; render(); }
  // 打开入口给出本地反馈，不创建或唤起实际窗口。
  function showOpen() { feedback.textContent = '打开主窗口（演示）'; feedback.hidden = !feedback.hidden; }
  // 悬停展开时保留原抓取位置，不因进入子控件反复切换状态。
  function pointerEnter() { state.hovered = true; state.closed = false; render(); }
  // 指针离开后收起，键盘焦点或正在缩放时仍保留操作区。
  function pointerLeave() { state.hovered = false; feedback.hidden = true; render(); }
  // 仅键盘引起的聚焦保持操作区展开，鼠标留下的 focus 不影响收起。
  function focusIn() { if (keyboardInput) { state.keyboard = true; state.closed = false; render(); } }
  // 聚焦移出小窗时清除键盘展开状态。
  function focusOut(event) { if (!widget.contains(event.relatedTarget)) { state.keyboard = false; render(); } }
  // 点击时间可为触屏展开，其余操作按钮保持自己的功能。
  function touchExpand(event) {
    if (event.pointerType === 'touch' && !event.target.closest('button,.ws-resize-handle')) { state.touched = true; state.closed = false; render(); }
  }
  // 输入方式仅用于决定键盘焦点可见性，不引入鼠标点击后的外圈。
  function pointerInput() { keyboardInput = false; if (state.keyboard) { state.keyboard = false; render(); } }
  // Escape 收起并清除草图焦点，Tab 则允许进入隐藏前的操作区。
  function keyboard(event) {
    if (event.key === 'Tab') keyboardInput = true;
    if (event.key === 'Escape' && (widget.contains(document.activeElement) || expanded())) {
      event.preventDefault(); finishResize(); state.closed = true; state.keyboard = false; state.touched = false;
      if (widget.contains(document.activeElement)) document.activeElement.blur();
      render();
    }
  }

  // 从八个边缘开始缩放，保存对边位置并捕获当前指针。
  function beginResize(event) {
    const handle = event.target.closest('.ws-resize-handle');
    if (!handle || event.button !== 0 || !event.isPrimary) return;
    event.preventDefault(); event.stopPropagation();
    state.closed = false;
    resizing = { edge: handle.dataset.edge, pointerId: event.pointerId, handle, x: event.clientX, y: event.clientY,
      left: state.left, top: state.top, width: state.width, height: state.height };
    handle.setPointerCapture(event.pointerId);
    window.addEventListener('pointermove', resize);
    window.addEventListener('pointerup', finishResize);
    window.addEventListener('pointercancel', finishResize);
    window.addEventListener('blur', finishResize);
    render();
  }

  // 缩放仅在指针移动时计算，最小宽180并按内容限制高度，不越出示意桌面。
  function resize(event) {
    const drag = resizing;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    const maxWidth = Math.max(180, root.clientWidth), maxHeight = Math.max(contentHeight(state.width), root.clientHeight);
    const right = drag.left + drag.width, bottom = drag.top + drag.height;
    if (drag.edge.includes('e')) state.width = Math.max(180, Math.min(maxWidth - drag.left, drag.width + dx));
    if (drag.edge.includes('w')) { state.width = Math.max(180, Math.min(right, drag.width - dx)); state.left = right - state.width; }
    const minimumHeight = contentHeight(state.width);
    if (drag.edge.includes('s')) state.height = Math.max(minimumHeight, Math.min(maxHeight - drag.top, drag.height + dy));
    else if (drag.edge.includes('n')) { state.height = Math.max(minimumHeight, Math.min(bottom, drag.height - dy)); state.top = bottom - state.height; }
    else state.height = Math.max(state.height, minimumHeight);
    render();
  }

  // 松手、失焦或取消均释放捕获与临时监听，不留下缩放状态。
  function finishResize() {
    const previous = resizing;
    resizing = null;
    if (previous?.handle.hasPointerCapture(previous.pointerId)) previous.handle.releasePointerCapture(previous.pointerId);
    window.removeEventListener('pointermove', resize);
    window.removeEventListener('pointerup', finishResize);
    window.removeEventListener('pointercancel', finishResize);
    window.removeEventListener('blur', finishResize);
    render();
  }

  // 接收比较页的状态、长短时间与长标题，不触发真实任务操作。
  function changePreview(event) {
    const value = event.detail ?? {};
    if (['running', 'paused', 'overtime'].includes(value.state)) {
      state.mode = value.state;
      if (value.state !== 'paused') state.overtime = value.state === 'overtime';
    }
    if (typeof value.long === 'boolean') state.long = value.long;
    if (typeof value.longTitle === 'boolean') state.longTitle = value.longTitle;
    feedback.hidden = true; render();
  }
  pin.addEventListener('click', togglePin);
  toggle.addEventListener('click', toggleRunning);
  root.querySelector('.ws-open').addEventListener('click', showOpen);
  widget.addEventListener('pointerenter', pointerEnter);
  widget.addEventListener('pointerleave', pointerLeave);
  widget.addEventListener('focusin', focusIn);
  widget.addEventListener('focusout', focusOut);
  widget.addEventListener('pointerdown', beginResize);
  widget.addEventListener('pointerup', touchExpand);
  window.addEventListener('pointerdown', pointerInput, true);
  window.addEventListener('keydown', keyboard);
  window.addEventListener('sketch-state', changePreview);
  const stageObserver = new ResizeObserver(fitStage);
  stageObserver.observe(root);
  fitStage();
  render();

  // 草图卸载时统一取消缩放并释放本组件添加的全局监听。
  return () => {
    finishResize();
    window.removeEventListener('pointerdown', pointerInput, true);
    window.removeEventListener('keydown', keyboard);
    window.removeEventListener('sketch-state', changePreview);
    stageObserver.disconnect();
    root.style.position = priorPosition;
    root.replaceChildren();
  };
}
