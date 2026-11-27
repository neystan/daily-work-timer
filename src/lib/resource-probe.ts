import type { PreviewState } from './types.ts';

declare global {
  interface Window {
    __DAILY_TIMER_RESOURCE_PROBE__?: unknown;
    __DAILY_TIMER_MINIMAL_PROBE__?: unknown;
  }
}

export interface ResourceProbeReport {
  token: string;
  documentId: string;
  isRunning: boolean;
  activeRecordId: string | null;
  elapsedSeconds: number;
  recordDurationSeconds: number;
  timerUi: boolean;
  visible: boolean;
}

interface ProbeSurface { timerUi: boolean; visible: boolean }
export interface RenderedProbeSurface extends ProbeSurface { mainUi: boolean }
interface ResourceProbeSource {
  listen: (oninspect: (token: string) => void) => Promise<() => void>;
  report: (report: ResourceProbeReport) => Promise<void>;
  afterRender: () => Promise<void>;
  settleFonts: () => Promise<unknown>;
  readState: () => PreviewState;
  readSurface: () => ProbeSurface;
  waitForSurface?: () => Promise<ProbeSurface>;
  onerror: (error: unknown) => void;
}

export function isResourceProbe(flag: unknown, desktop: boolean): boolean {
  return flag === true && desktop;
}

// One ID per JavaScript document context; mode transitions must preserve it.
let contextDocumentId: string | undefined;

/** Register before ready; the only subsequent IPC is requested by the native probe. */
export async function startResourceProbe(source: ResourceProbeSource): Promise<() => void> {
  const documentId = contextDocumentId ??= crypto.randomUUID();
  let active = true;
  let pending = Promise.resolve();
  const inspect = (token: string): Promise<void> => {
    pending = pending.then(async () => {
      if (!active) return;
      await source.afterRender();
      if (!active) return;
      const surface = source.waitForSurface ? await source.waitForSurface() : source.readSurface();
      if (!active) return;
      const state = source.readState();
      const task = state.tasks.find((item) => item.id === state.activeTaskId);
      const record = state.records.find((item) => item.id === state.activeRecordId);
      await source.report({
        token, documentId,
        isRunning: state.isRunning,
        activeRecordId: state.activeRecordId,
        elapsedSeconds: task?.elapsedSeconds ?? 0,
        recordDurationSeconds: record?.durationSeconds ?? 0,
        timerUi: surface.timerUi,
        visible: surface.visible,
      });
    }).catch(source.onerror);
    return pending;
  };
  const stop = await source.listen((token) => {
    if (typeof token === 'string' && token.length > 0) void inspect(token);
  });
  try {
    await source.afterRender();
    await source.settleFonts();
    await inspect('ready');
  } catch (error) {
    active = false;
    stop();
    throw error;
  }
  return () => { active = false; stop(); };
}

function isRendered(element: Element | null, view: Window): boolean {
  if (!element || element.getClientRects().length === 0) return false;
  for (let current: Element | null = element; current; current = current.parentElement) {
    const style = view.getComputedStyle(current);
    if (current.hasAttribute('hidden') || style.display === 'none'
      || style.visibility === 'hidden' || style.visibility === 'collapse'
      || Number(style.opacity) === 0) return false;
  }
  const bounds = element.getBoundingClientRect();
  return bounds.width > 0 && bounds.height > 0;
}

/** Inspect the mounted surface rather than echoing the requested native mode. */
export function readProbeSurface(doc: Document, view: Window): RenderedProbeSurface {
  const widget = doc.querySelector('.timer-widget');
  // Inspect the actual surface. Its parent may now be #app after MainView extraction.
  const main = doc.querySelector('.app-shell');
  const documentVisible = doc.visibilityState === 'visible' && !doc.hidden;
  const widgetVisible = isRendered(widget, view);
  const mainVisible = isRendered(main, view);
  const timerMode = doc.documentElement.classList.contains('timer-surface');
  return {
    timerUi: documentVisible && widgetVisible && !mainVisible
      && timerMode,
    mainUi: documentVisible && mainVisible && !widgetVisible && !timerMode,
    visible: documentVisible && (widgetVisible || mainVisible),
  };
}

interface ProbeSurfaceWaitSource {
  expectedMode: 'main' | 'timer';
  afterRender: () => Promise<void>;
  readSurface: () => RenderedProbeSurface;
  wait: () => Promise<void>;
  now: () => number;
  timeoutMilliseconds?: number;
}

/**
 * Only used while preparing a requested probe report. A Svelte tick does not wait
 * for lazy modules; bounded DOM checks wait for the actual requested surface.
 * The caller takes one native mode snapshot, never a repeated inspection IPC.
 */
export async function waitForProbeSurface(source: ProbeSurfaceWaitSource): Promise<RenderedProbeSurface> {
  const deadline = source.now() + (source.timeoutMilliseconds ?? 10_000);
  while (source.now() < deadline) {
    // Yield a task as well as a Svelte flush so queued mode events run before DOM inspection.
    await source.wait();
    await source.afterRender();
    const surface = source.readSurface();
    if (surface.visible && (source.expectedMode === 'timer' ? surface.timerUi : surface.mainUi)) return surface;
  }
  throw new Error(`Timed out waiting for the rendered ${source.expectedMode} probe surface`);
}
