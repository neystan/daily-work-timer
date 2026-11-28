<!-- 隔离窗口几何夹具：实际主计时器与小窗，通过自有 iframe 模拟原生尺寸回执，不注入 Tauri。 -->
<script lang="ts">
  import { onMount, tick } from 'svelte';
  import MainView from '../../../src/MainView.svelte';
  import TimerWidget from '../../../src/components/TimerWidget.svelte';
  import { createMorphCover, driveNativeMotion, interpolateRect, virtualViewport } from '../../../src/lib/surface-morph';
  import type { MotionRect } from '../../../src/lib/surface-morph';
  import type { Task } from '../../../src/lib/types';

  let main: HTMLDivElement;
  let widget: HTMLDivElement;
  let mode = $state<'main' | 'timer'>('main');
  const task: Task = { id: 'morph-fixture', title: '隔离窗口计时', note: '', cycle: 'total', targetMinutes: 60, elapsedSeconds: 0, completed: false, availability: 'active', customMinutes: 60, validFrom: '', validUntil: '' };

  /** 设置测试自己拥有的 iframe 矩形，模拟一次原生位置尺寸回执。 */
  function applyFrame(rect: MotionRect): MotionRect {
    const frame = window.frameElement as HTMLElement;
    Object.assign(frame.style, { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    const actual = frame.getBoundingClientRect();
    return { x: actual.x, y: actual.y, width: actual.width, height: actual.height };
  }

  /** 同一产品画面反复往返，记录实际绘制的临时画布并确认结束释放。 */
  async function run(target: 'main' | 'timer') {
    const frame = (window.frameElement as HTMLElement).getBoundingClientRect();
    const from = { x: frame.x, y: frame.y, width: frame.width, height: frame.height };
    const source = mode === 'main' ? main : widget;
    const sourceScroll = source.querySelector('.sidebar-scroll')?.scrollTop ?? 0;
    const cover = createMorphCover(source);
    const copiedScroll = document.querySelector('[data-window-morph] .sidebar-scroll')?.scrollTop ?? 0;
    const destination = target === 'main' ? main : widget;
    destination.hidden = false;
    const to = target === 'main' ? { x: 80, y: 80, width: 1100, height: 760 } : { x: 180, y: 600, width: 140, height: 52 };
    const restore = virtualViewport(destination, to.width, to.height);
    const plan = { token: 1, from, to, scaleFactor: 1 };
    const samples: { progress: number; actual: MotionRect; sourceOpacity: number; targetOpacity: number; finite: boolean }[] = [];
    try {
      await tick();
      cover.target(destination);
      await driveNativeMotion(async (progress) => applyFrame(interpolateRect(from, to, progress)), (progress, actual) => {
        cover.paint(plan, progress, actual);
        const canvases = document.querySelector('[data-window-morph]')!.children;
        samples.push({ progress, actual, sourceOpacity: Number((canvases[0] as HTMLElement).style.opacity), targetOpacity: Number((canvases[1] as HTMLElement).style.opacity), finite: ![...canvases].some((canvas) => /NaN|Infinity/.test((canvas as HTMLElement).style.transform)) });
      });
      mode = target;
      return { samples, sourceScroll, copiedScroll, targetColumns: getComputedStyle(main.querySelector('.daily-shell')!).gridTemplateColumns, targetClockWidth: destination.querySelector('.flip-clock,.clock')!.getBoundingClientRect().width };
    } finally {
      restore();
      await tick();
      main.hidden = mode !== 'main'; widget.hidden = mode !== 'timer';
      cover.dispose();
    }
  }

  onMount(() => {
    document.documentElement.dataset.theme = parent.document.documentElement.dataset.theme;
    (window as unknown as Record<string, unknown>).__surfaceMorphFixture = { run };
  });
</script>

<div bind:this={main}><MainView /></div>
<div bind:this={widget} hidden style="height:100dvh"><div style="height:var(--window-surface-height,100dvh)"><TimerWidget {task} isRunning={false} pinned={false} native={true} layoutEnabled={false} ontoggle={() => {}} onpin={() => {}} onopen={() => {}} /></div></div>
