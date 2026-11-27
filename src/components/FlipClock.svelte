<script lang="ts">
  import { onMount } from 'svelte';

  let { value, visible = true, label = '剩余时间', resetKey = '', animate = true }: { value: string; visible?: boolean; label?: string; resetKey?: string; animate?: boolean } = $props();
  let clock: HTMLDivElement;
  let mounted = $state(false);
  let reducedMotion: MediaQueryList;
  let inViewport = true;
  let rendered = '';
  let renderedKey = '';
  const pending = new Map<HTMLElement, { animations: Animation[]; timeout: number }>();
  const units = $derived([...value].reduce((total, character) => total + (/\d/.test(character) ? .7 : .29), 0));

  // 创建裁切半片内的完整字形，使上、下半片保持同一条基线。
  function createHalf(character: string, position: 'top' | 'bottom', extraClass = ''): HTMLSpanElement {
    const half = document.createElement('span');
    half.className = `flip-half flip-half-${position} ${extraClass}`;
    const glyph = document.createElement('span');
    glyph.className = 'flip-glyph';
    glyph.textContent = character;
    half.append(glyph);
    return half;
  }

  // 绘制终态；首次显示、取消动画及不可见状态共用这一条路径。
  function paintStatic(node: HTMLElement, character: string): void {
    node.dataset.value = character;
    node.classList.remove('is-changing');
    if (/\d/.test(character)) node.replaceChildren(createHalf(character, 'top'), createHalf(character, 'bottom'));
    else node.textContent = character;
  }

  // 取消单个数字的旧动画，同时显示其最近一次收到的逻辑值。
  function settleDigit(node: HTMLElement): void {
    const entry = pending.get(node);
    if (!entry) return;
    window.clearTimeout(entry.timeout);
    pending.delete(node);
    for (const animation of entry.animations) animation.cancel();
    paintStatic(node, node.dataset.value ?? '');
  }

  // 立即结束全部翻页，隐藏主界面时不留下后台动画或过期回调。
  function settleAll(): void {
    for (const node of pending.keys()) settleDigit(node);
  }

  // 用旧上片和新下片衔接半周旋转，只让发生变化的数字翻动240毫秒。
  function animateFlip(node: HTMLElement, previous: string, next: string): void {
    const oldTop = createHalf(previous, 'top', 'flip-old');
    const newBottom = createHalf(next, 'bottom', 'flip-next');
    node.replaceChildren(createHalf(next, 'top'), createHalf(previous, 'bottom'), oldTop, newBottom);
    node.classList.add('is-changing');
    const options: KeyframeAnimationOptions = { duration: 240, easing: 'linear', fill: 'both' };
    const animations = [
      oldTop.animate([
        { transform: 'rotateX(0deg)', opacity: 1, offset: 0, easing: 'cubic-bezier(.4,0,.7,.4)' },
        { transform: 'rotateX(-90deg)', opacity: .72, offset: .5 },
        { transform: 'rotateX(-90deg)', opacity: .72, offset: 1 },
      ], options),
      newBottom.animate([
        { transform: 'rotateX(90deg)', opacity: .76, offset: 0 },
        { transform: 'rotateX(90deg)', opacity: .76, offset: .5, easing: 'cubic-bezier(.16,1,.3,1)' },
        { transform: 'rotateX(0deg)', opacity: 1, offset: 1 },
      ], options),
    ];
    const entry = { animations, timeout: 0 };
    // 只有当前轮次能收尾，快速切换值后旧回调不能覆盖新字符。
    entry.timeout = window.setTimeout(() => {
      if (pending.get(node) !== entry) return;
      settleDigit(node);
    }, 260);
    pending.set(node, entry);
  }

  // 长度改变时重建固定字符轨道，避免时分秒格式撑宽主界面。
  function rebuild(next: string): void {
    settleAll();
    const nodes = [...next].map((character) => {
      const node = document.createElement('span');
      node.className = /\d/.test(character) ? 'flip-digit' : 'flip-separator';
      node.setAttribute('aria-hidden', 'true');
      paintStatic(node, character);
      return node;
    });
    clock.replaceChildren(...nodes);
  }

  // 显示宿主传入的时间；该组件没有计时源，也不参与业务数据更新。
  function render(next: string, allowAnimation: boolean): void {
    const canAnimate = allowAnimation && animate && visible && inViewport && !document.hidden && !reducedMotion.matches
      && typeof Element.prototype.animate === 'function';
    if (next.length !== rendered.length || clock.children.length !== next.length) rebuild(next);
    else {
      for (let index = 0; index < next.length; index += 1) {
        const node = clock.children[index] as HTMLElement;
        const previous = node.dataset.value ?? '';
        const character = next[index];
        if (previous === character) {
          if (!canAnimate) settleDigit(node);
          continue;
        }
        settleDigit(node);
        node.dataset.value = character;
        if (canAnimate && /\d/.test(previous) && /\d/.test(character)) animateFlip(node, previous, character);
        else paintStatic(node, character);
      }
    }
    rendered = next;
  }

  // 页面隐藏或系统减少动态效果时，立即落到最新数值。
  function handleMotionPreference(): void {
    if (document.hidden || reducedMotion.matches) settleAll();
  }

  // 挂载时直接显示当前值，销毁时统一清理观察器与尚未完成的动画。
  onMount(() => {
    reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    render(value, false);
    renderedKey = resetKey;
    mounted = true;
    reducedMotion.addEventListener('change', handleMotionPreference);
    document.addEventListener('visibilitychange', handleMotionPreference);
    const observer = new IntersectionObserver((entries) => {
      inViewport = entries[0]?.isIntersecting ?? false;
      if (!inViewport) settleAll();
    });
    observer.observe(clock);
    const themeObserver = new MutationObserver(settleAll);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => {
      settleAll();
      observer.disconnect();
      themeObserver.disconnect();
      reducedMotion.removeEventListener('change', handleMotionPreference);
      document.removeEventListener('visibilitychange', handleMotionPreference);
    };
  });

  // 普通秒数变化触发翻页，切换任务与隐藏主区只更新终态。
  $effect(() => {
    const next = value;
    const isVisible = visible;
    const key = resetKey;
    if (!mounted) return;
    render(next, isVisible && key === renderedKey);
    renderedKey = key;
  });
</script>

<div bind:this={clock} class="flip-clock" role="timer" aria-live="off" aria-label={`${label} ${value}`} style:--flip-units={Math.max(1, units)}></div>

<style>
  .flip-clock {
    --flip-width: min(480px, 100cqw);
    --flip-size: min(148px, calc(var(--flip-width) / var(--flip-units)));
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    width: var(--flip-width);
    min-width: 0;
    max-width: 100%;
    height: 1.25em;
    color: var(--flip-ink, var(--ink));
    font-family: var(--font-clock);
    font-size: var(--flip-size);
    font-weight: 400;
    line-height: 1;
    letter-spacing: 0;
    font-variant-numeric: tabular-nums;
    user-select: none;
  }
  .flip-clock :global(.flip-digit) { position: relative; display: inline-block; flex: 0 0 .7em; width: .7em; height: 1.18em; perspective: 420px; border-radius: 4px; isolation: isolate; }
  .flip-clock :global(.flip-digit::after) { content: ''; position: absolute; z-index: 5; inset: calc(50% - .5px) 1px auto; height: 1px; background: var(--rule); pointer-events: none; }
  .flip-clock :global(.flip-separator) { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 .29em; width: .29em; height: 1.18em; padding-bottom: .09em; color: var(--ink-secondary); }
  .flip-clock :global(.flip-half) { position: absolute; left: 1px; right: 1px; height: 50%; overflow: hidden; background: var(--field); backface-visibility: hidden; }
  .flip-clock :global(.flip-half-top) { top: 0; border-radius: 4px 4px 0 0; transform-origin: 50% 100%; }
  .flip-clock :global(.flip-half-bottom) { bottom: 0; border-radius: 0 0 4px 4px; transform-origin: 50% 0; }
  .flip-clock :global(.flip-glyph) { position: absolute; top: 0; left: 0; display: flex; align-items: center; justify-content: center; width: 100%; height: 200%; padding-top: .035em; }
  .flip-clock :global(.flip-half-bottom .flip-glyph) { top: -100%; }
  .flip-clock :global(.flip-old), .flip-clock :global(.flip-next) { z-index: 3; }
  .flip-clock :global(.flip-next) { transform: rotateX(90deg); }
  .flip-clock :global(.is-changing .flip-old), .flip-clock :global(.is-changing .flip-next) { will-change: transform, opacity; }
  @media (max-height: 760px) { .flip-clock { --flip-size: min(112px, calc(var(--flip-width) / var(--flip-units))); } }
  @media (max-height: 680px) { .flip-clock { --flip-size: min(100px, calc(var(--flip-width) / var(--flip-units))); } }
  @media (prefers-reduced-motion: reduce) { .flip-clock :global(*) { will-change: auto !important; } }
</style>
