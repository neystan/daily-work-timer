export interface WidgetSize { width: number; height: number }
export type WidgetEdge = 'North' | 'East' | 'South' | 'West' | 'NorthEast' | 'NorthWest' | 'SouthEast' | 'SouthWest';

/** 按可用宽度缩放数字，并为标题和操作保留固定空间。 */
export function widgetFontSize(width: number, characters = 8): number {
  return Math.max(24, Math.min(42, (width - 62) / Math.max(5, characters * .625)));
}

/** 最小高度由数字行高决定，避免缩小后标题与数字重叠。 */
export function widgetMinimumHeight(width: number, characters = 8): number {
  return Math.max(72, Math.ceil(widgetFontSize(width, characters) * 1.15) + 42);
}

/** 收起时只给文字留下薄边框所需的内边距，宽时间仍可完整显示。 */
export function widgetIdleSize(textWidth: number, fontSize: number): WidgetSize {
  return { width: Math.max(64, Math.ceil(textWidth) + 16), height: Math.ceil(fontSize * 1.15) + 12 };
}

/** 按八个方向计算尺寸并限制内容下限，原生窗口负责固定被拖边的对边。 */
export function resizeWidget(size: WidgetSize, edge: WidgetEdge, dx: number, dy: number, characters = 8): WidgetSize {
  const width = /East|West/.test(edge) ? Math.max(180, size.width + (/West/.test(edge) ? -dx : dx)) : size.width;
  const height = /North|South/.test(edge) ? Math.max(widgetMinimumHeight(width, characters), size.height + (/North/.test(edge) ? -dy : dy)) : Math.max(size.height, widgetMinimumHeight(width, characters));
  return { width, height };
}

interface LayoutRequest extends WidgetSize { expanded: boolean }

/** 串行合并连续的悬停布局请求，旧回复不会让小窗退回过时的大小。 */
export function createWidgetLayoutQueue(apply: (layout: LayoutRequest) => Promise<void>) {
  let wanted: LayoutRequest | null = null;
  let running: Promise<void> | null = null;
  let disposed = false;
  /** 处理最新尺寸；处理中出现的新请求只保留最后一次。 */
  async function drain() {
    while (wanted && !disposed) {
      const next = wanted;
      wanted = null;
      await apply(next);
    }
  }
  return {
    /** 立即排队并返回本批尺寸变更的完成状态。 */
    request(layout: LayoutRequest): Promise<void> {
      if (disposed) return Promise.resolve();
      wanted = layout;
      if (!running) running = drain().finally(() => { running = null; });
      return running;
    },
    /** 等待已排队的原生变更后再开始边缘拖动。 */
    flush(): Promise<void> { return running ?? Promise.resolve(); },
    /** 判断 ResizeObserver 是否正在观察应用主动设置的尺寸。 */
    busy(): boolean { return running !== null; },
    /** 卸载后丢弃还未应用的尺寸，不影响已经开始的原生调用。 */
    dispose() { disposed = true; wanted = null; },
  };
}
