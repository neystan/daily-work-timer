// 独立预览的数字动效；仅呈现传入时间，不参与计时或保存数据。
(() => {
  const clock = document.getElementById('clock');
  if (!clock) return;

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const segments = {
    0: 'abcdef', 1: 'bc', 2: 'abdeg', 3: 'abcdg', 4: 'bcfg',
    5: 'acdfg', 6: 'acdefg', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg'
  };
  const segmentShapes = {
    a: '9,2 29,2 33,6 29,10 9,10 5,6',
    b: '30,11 34,7 38,11 38,28 34,32 30,28',
    c: '30,38 34,34 38,38 38,55 34,59 30,55',
    d: '9,56 29,56 33,60 29,64 9,64 5,60',
    e: '0,38 4,34 8,38 8,55 4,59 0,55',
    f: '0,11 4,7 8,11 8,28 4,32 0,28',
    g: '9,29 29,29 33,33 29,37 9,37 5,33'
  };
  const pending = new Map();
  let style = 'flip';
  let value = '';

  // 创建隐藏于辅助技术的稳定字符节点，读屏仅读取外层完整时间。
  function createCharacter(character) {
    const node = document.createElement('span');
    node.className = /\d/.test(character) ? 'effect-digit' : 'effect-separator';
    node.setAttribute('aria-hidden', 'true');
    node.dataset.value = character;
    return node;
  }

  // 创建裁切半片中的完整字形，避免上下半片出现基线错位。
  function createHalf(character, position, extraClass = '') {
    const half = document.createElement('span');
    half.className = `effect-half effect-half-${position} ${extraClass}`;
    const glyph = document.createElement('span');
    glyph.className = 'effect-glyph';
    glyph.textContent = character;
    half.append(glyph);
    return half;
  }

  // 绘制没有运动的终态，供首次显示、切换方案和中断后共用。
  function paintStatic(node, character) {
    node.dataset.value = character;
    node.classList.remove('is-changing');
    node.replaceChildren();
    if (!/\d/.test(character)) {
      node.textContent = character;
      return;
    }
    if (style === 'flip') {
      node.append(createHalf(character, 'top'), createHalf(character, 'bottom'));
    } else if (style === 'segment') {
      paintSegments(node, character);
    } else {
      const glyph = document.createElement('span');
      glyph.className = 'effect-roll-glyph';
      glyph.textContent = character;
      node.append(glyph);
    }
  }

  // 使用七个几何段绘制仪表数字；关闭的段仍保留极淡轮廓。
  function paintSegments(node, character) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 38 66');
    svg.setAttribute('class', 'effect-segment-svg');
    svg.setAttribute('focusable', 'false');
    for (const [name, points] of Object.entries(segmentShapes)) {
      const polygon = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
      polygon.setAttribute('points', points);
      polygon.setAttribute('class', 'effect-segment');
      polygon.dataset.segment = name;
      polygon.dataset.on = String(segments[character].includes(name));
      svg.append(polygon);
    }
    node.append(svg);
  }

  // 取消单个数字的过渡，并立即显示其最近一次收到的逻辑值。
  function settleDigit(node) {
    const entry = pending.get(node);
    if (!entry) return;
    clearTimeout(entry.timeout);
    for (const animation of entry.animations) animation.cancel();
    pending.delete(node);
    paintStatic(node, node.dataset.value);
  }

  // 统一登记短过渡；过期回调不得覆盖后到的数字。
  function finishAfter(node, animations, duration) {
    const entry = { animations, timeout: null };
    // 收尾只清理当前这一轮动画，中断或重入后旧回调失效。
    entry.timeout = window.setTimeout(() => {
      if (pending.get(node) !== entry) return;
      pending.delete(node);
      for (const animation of animations) animation.cancel();
      paintStatic(node, node.dataset.value);
    }, duration + 20);
    pending.set(node, entry);
  }

  // 通过旧上片与新下片衔接半周旋转，240 毫秒内完成一次翻页。
  function animateFlip(node, previous, next) {
    const oldTop = createHalf(previous, 'top', 'effect-flip-old');
    const newBottom = createHalf(next, 'bottom', 'effect-flip-next');
    node.replaceChildren(createHalf(next, 'top'), createHalf(previous, 'bottom'), oldTop, newBottom);
    const options = { duration: 240, easing: 'linear', fill: 'both' };
    const animations = [
      oldTop.animate([
        { transform: 'rotateX(0deg)', opacity: 1, offset: 0, easing: 'cubic-bezier(.4,0,.7,.4)' },
        { transform: 'rotateX(-90deg)', opacity: .72, offset: .5 },
        { transform: 'rotateX(-90deg)', opacity: .72, offset: 1 }
      ], options),
      newBottom.animate([
        { transform: 'rotateX(90deg)', opacity: .76, offset: 0 },
        { transform: 'rotateX(90deg)', opacity: .76, offset: .5, easing: 'cubic-bezier(.16,1,.3,1)' },
        { transform: 'rotateX(0deg)', opacity: 1, offset: 1 }
      ], options)
    ];
    finishAfter(node, animations, 240);
  }

  // 用相邻两位完成一次滚轮步进，借位 0→9 与进位 9→0 均沿同一方向。
  function animateRoll(node, previous, next, direction) {
    const rail = document.createElement('span');
    rail.className = 'effect-roll-rail';
    const characters = direction < 0 ? [next, previous] : [previous, next];
    for (const character of characters) {
      const glyph = document.createElement('span');
      glyph.className = 'effect-roll-glyph';
      glyph.textContent = character;
      rail.append(glyph);
    }
    node.replaceChildren(rail);
    const transforms = direction < 0 ? ['translateY(-50%)', 'translateY(0)'] : ['translateY(0)', 'translateY(-50%)'];
    const animation = rail.animate({ transform: transforms }, {
      duration: 220, easing: 'cubic-bezier(.2,.75,.25,1)', fill: 'both'
    });
    finishAfter(node, [animation], 220);
  }

  // 只过渡发生变化的数码段，不让整位闪烁或持续发光。
  function animateSegments(node, previous, next) {
    const animations = [];
    for (const segment of node.querySelectorAll('.effect-segment')) {
      const name = segment.dataset.segment;
      const wasOn = segments[previous].includes(name);
      const isOn = segments[next].includes(name);
      segment.dataset.on = String(isOn);
      if (wasOn === isOn) continue;
      animations.push(segment.animate([
        { opacity: wasOn ? 1 : .075, transform: `scale(${wasOn ? 1 : .92})` },
        { opacity: isOn ? 1 : .075, transform: `scale(${isOn ? 1 : .92})` }
      ], { duration: 180, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'both' }));
    }
    finishAfter(node, animations, 180);
  }

  // 按完整时间判断滚轮方向，避免秒位借位时各位朝不同方向移动。
  function timeValue(text) {
    return text.split(':').reduce((total, part) => total * 60 + Number(part), 0);
  }

  // 重新建立等宽字符轨道，仅在长度或方案改变时重建外层节点。
  function rebuild(next) {
    for (const node of [...pending.keys()]) settleDigit(node);
    clock.replaceChildren();
    clock.dataset.effect = style;
    const digits = [...next].filter((character) => /\d/.test(character)).length;
    const separators = next.length - digits;
    clock.style.setProperty('--effect-units', String(digits * .7 + separators * .29));
    clock.style.setProperty('--effect-length', String(next.length));
    for (const character of next) {
      const node = createCharacter(character);
      paintStatic(node, character);
      clock.append(node);
    }
  }

  // 更新显示而不改变传入的时间；静态路径同步结束任何未完成过渡。
  function render(nextValue, { animate = true } = {}) {
    const next = String(nextValue);
    const canAnimate = animate && !reducedMotion.matches && !document.hidden && typeof Element.prototype.animate === 'function';
    const needsRebuild = next.length !== value.length || clock.children.length !== next.length || clock.dataset.effect !== style;
    const direction = timeValue(next) < timeValue(value) ? -1 : 1;
    clock.setAttribute('role', 'timer');
    clock.setAttribute('aria-live', 'off');
    clock.setAttribute('aria-label', next);
    clock.classList.toggle('is-long', next.length > 5);
    if (needsRebuild) {
      rebuild(next);
    } else {
      for (let index = 0; index < next.length; index += 1) {
        const node = clock.children[index];
        const previous = node.dataset.value;
        const character = next[index];
        if (previous === character) {
          if (!canAnimate) settleDigit(node);
          continue;
        }
        settleDigit(node);
        node.dataset.value = character;
        if (!canAnimate || !/\d/.test(character) || !/\d/.test(previous)) {
          paintStatic(node, character);
          continue;
        }
        node.classList.add('is-changing');
        if (style === 'flip') animateFlip(node, previous, character);
        else if (style === 'roll') animateRoll(node, previous, character, direction);
        else animateSegments(node, previous, character);
      }
    }
    value = next;
  }

  // 方案切换立即落到当前时间，不把切换本身伪装成一次倒计时。
  function setStyle(nextStyle) {
    if (!['flip', 'roll', 'segment'].includes(nextStyle)) return;
    if (nextStyle === style && clock.dataset.effect === style) return;
    style = nextStyle;
    render(value || clock.textContent.trim(), { animate: false });
  }

  // 停止视觉过渡并显示最新时间；实际计时的运行状态由宿主页控制。
  function cancel() {
    for (const node of [...pending.keys()]) settleDigit(node);
  }

  // 主题改变时同步结束过渡，让两套主题都从清晰稳定的终态开始。
  function handleThemeChange() {
    cancel();
  }

  // 系统减少动态效果或页面隐藏时立即落到正确数值。
  function handleMotionPreference() {
    if (reducedMotion.matches || document.hidden) cancel();
  }

  const themeObserver = new MutationObserver(handleThemeChange);
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  reducedMotion.addEventListener('change', handleMotionPreference);
  document.addEventListener('visibilitychange', handleMotionPreference);
  window.CountdownEffects = { setStyle, render, cancel, pause: cancel };
  render(clock.textContent.trim(), { animate: false });
})();
