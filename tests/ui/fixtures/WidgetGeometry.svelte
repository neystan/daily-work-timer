<!-- 隔离几何夹具：只挂载计时展示组件，用 iframe 尺寸模拟异步原生回执，不启用原生业务或数据库。 -->
<script lang="ts">
  import { onMount } from 'svelte';
  import TimerWidget from '../../../src/components/TimerWidget.svelte';
  import { createAnimatedWidgetLayout } from '../../../src/lib/widget-motion';
  import type { WidgetLayout } from '../../../src/lib/widget-motion';
  import type { Task } from '../../../src/lib/types';

  let elapsed = $state(0);
  let layoutEnabled = $state(false);
  let task = $state<Task>({ id: 'isolated-widget-fixture', title: '隔离小窗', note: '', cycle: 'total', targetMinutes: 60, elapsedSeconds: 0, completed: false, availability: 'active', customMinutes: 60, validFrom: '', validUntil: '' });
  const calls: WidgetLayout[] = [];
  const delayed = new Set<ReturnType<typeof setTimeout>>();

  /** iframe 是本测试拥有的独立视口，设置尺寸不会操作用户桌面窗口。 */
  function setViewport(width: number, height: number): void {
    const frame = window.frameElement as HTMLElement;
    const before = frame.getBoundingClientRect();
    // 与原生一样固定左下角，回执只改变上、右边界。
    frame.style.top = `${before.bottom - height}px`;
    frame.style.width = `${width}px`;
    frame.style.height = `${height}px`;
    window.dispatchEvent(new Event('resize'));
  }

  /** 故意让系统尺寸事件晚于命令回复，覆盖回执误被当作用户拉伸的情况。 */
  async function applyLayout(layout: WidgetLayout): Promise<void> {
    calls.push({ ...layout });
    const timer = setTimeout(() => { delayed.delete(timer); setViewport(layout.width, layout.height); }, 30);
    delayed.add(timer);
    await new Promise((resolve) => setTimeout(resolve, 8));
  }

  const queue = createAnimatedWidgetLayout(applyLayout, {
    size: () => ({ width: innerWidth, height: innerHeight }), reduced: () => matchMedia('(prefers-reduced-motion: reduce)').matches,
    now: () => performance.now(), frame: (callback) => requestAnimationFrame(callback), cancel: (id) => cancelAnimationFrame(id),
  });

  /** 结束测试时停止所有测试帧及迟到回执，避免影响其他场景。 */
  function dispose(): void { queue.dispose(); for (const timer of delayed) clearTimeout(timer); delayed.clear(); }

  onMount(() => {
    document.getElementById('fixture')!.style.height = '100dvh';
    document.documentElement.dataset.theme = parent.document.documentElement.dataset.theme;
    (window as unknown as Record<string, unknown>).__widgetGeometryFixture = {
      calls,
      /** 只推进展示秒数，不写入任务或记录存储。 */
      elapsed(seconds: number): void { elapsed = seconds; },
      /** 用同一任务身份切换长小时格式和分钟格式。 */
      remaining(seconds: number): void { elapsed = 0; task = { ...task, targetMinutes: seconds / 60 }; },
      /** 预备页面先测量但不写原生布局，正式展示时才放行。 */
      layout(enabled: boolean): void { layoutEnabled = enabled; },
      viewport: setViewport,
      dispose,
    };
    return dispose;
  });
</script>

<TimerWidget {task} {layoutEnabled} elapsedSeconds={elapsed} isRunning={false} pinned={false} native={true} ontoggle={() => {}} onpin={() => {}} onopen={() => {}} onlayout={(layout) => queue.request(layout)} onresize={async () => {}} />
