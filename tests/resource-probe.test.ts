import assert from 'node:assert/strict';
import test from 'node:test';
import { createPreviewState, tick, toggleTimer } from '../src/lib/preview-model.ts';
import { isResourceProbe, readProbeSurface, startResourceProbe, waitForProbeSurface } from '../src/lib/resource-probe.ts';
import type { RenderedProbeSurface } from '../src/lib/resource-probe.ts';
import type { ResourceProbeReport } from '../src/lib/resource-probe.ts';

test('resource instrumentation requires both the exact boolean marker and a native desktop context', () => {
  assert.equal(isResourceProbe(true, true), true);
  for (const flag of [undefined, null, false, 1, 'true', {}]) assert.equal(isResourceProbe(flag, true), false);
  assert.equal(isResourceProbe(true, false), false);
});

test('reports wait for rendering, preserve document identity, and only inspect upon native requests', async () => {
  const initial = toggleTimer(createPreviewState());
  const calls: string[] = [];
  const reports: ResourceProbeReport[] = [];
  let inspect!: (token: string) => void;
  let seconds = 0;
  let timerUi = false;
  let renderedTimerUi = false;
  let released = 0;
  const stop = await startResourceProbe({
    listen: async (callback) => { calls.push('listen'); inspect = callback; return () => { released++; }; },
    report: async (report) => { calls.push('report'); reports.push(report); },
    afterRender: async () => { calls.push('render'); renderedTimerUi = timerUi; },
    settleFonts: async () => { calls.push('fonts'); },
    readState: () => tick(initial, seconds),
    readSurface: () => ({ timerUi: renderedTimerUi, visible: true }),
    onerror: (error) => assert.fail(String(error)),
  });
  assert.equal(calls[0], 'listen');
  assert.ok(calls.indexOf('fonts') < calls.indexOf('report'));
  assert.equal(reports.length, 1);
  assert.equal(reports[0].token, 'ready');
  assert.equal(reports[0].timerUi, false);
  assert.match(reports[0].documentId, /^[0-9a-f-]{36}$/);
  seconds = 60;
  timerUi = true;
  await Promise.resolve();
  assert.equal(reports.length, 1, 'Advancing the timer alone must not generate periodic IPC');
  inspect('timer-check');
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(reports.length, 2);
  assert.deepEqual(reports[1], {
    ...reports[0], token: 'timer-check', timerUi: true,
    elapsedSeconds: reports[0].elapsedSeconds + 60,
    recordDurationSeconds: reports[0].recordDurationSeconds + 60,
  });
  assert.equal(initial.tasks[0].elapsedSeconds, createPreviewState().tasks[0].elapsedSeconds);
  stop();
  inspect('after-stop');
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(reports.length, 2);
  assert.equal(released, 1);
});

function surfaceFixture() {
  const styles = new Map<Element, { display: string; visibility: string; opacity: string }>();
  const makeElement = () => {
    const attributes = new Set<string>();
    const node = {
      parentElement: null as Element | null,
      hasAttribute: (name: string) => attributes.has(name),
      getClientRects: () => [{}],
      getBoundingClientRect: () => ({ width: 300, height: 100 }),
    } as unknown as Element;
    styles.set(node, { display: 'block', visibility: 'visible', opacity: '1' });
    return { node, attributes };
  };
  const main = makeElement();
  const widget = makeElement();
  const shell = makeElement();
  Object.assign(shell.node, { parentElement: main.node });
  let mainMounted = true;
  let widgetMounted = false;
  let timerClass = false;
  const doc = {
    hidden: false, visibilityState: 'visible',
    querySelector: (selector: string) => selector === '.timer-widget' ? (widgetMounted ? widget.node : null) : (mainMounted ? shell.node : null),
    documentElement: { classList: { contains: () => timerClass } },
  } as unknown as Document;
  const view = { getComputedStyle: (node: Element) => styles.get(node)! } as unknown as Window;
  return {
    doc, view, main, shell, widget, styles,
    unmountMain() { mainMounted = false; },
    showTimer() {
      widgetMounted = true; timerClass = true;
      main.attributes.add('hidden'); main.attributes.add('inert');
    },
  };
}

test('surface detection checks the actual shell and widget, including hidden ancestors', () => {
  const f = surfaceFixture();
  assert.deepEqual(readProbeSurface(f.doc, f.view), { timerUi: false, mainUi: true, visible: true });
  f.showTimer();
  assert.deepEqual(readProbeSurface(f.doc, f.view), { timerUi: true, mainUi: false, visible: true });
  f.main.attributes.delete('hidden');
  assert.deepEqual(readProbeSurface(f.doc, f.view), { timerUi: false, mainUi: false, visible: true });
  f.main.attributes.add('hidden');
  f.styles.get(f.widget.node)!.display = 'none';
  assert.deepEqual(readProbeSurface(f.doc, f.view), { timerUi: false, mainUi: false, visible: false });
});

test('a hidden document cannot claim to display the timer surface', () => {
  const f = surfaceFixture();
  f.showTimer();
  Object.assign(f.doc, { hidden: true, visibilityState: 'hidden' });
  assert.deepEqual(readProbeSurface(f.doc, f.view), { timerUi: false, mainUi: false, visible: false });
});

test('the real timer can be reported after the main surface is fully unmounted', () => {
  const f = surfaceFixture();
  f.showTimer();
  f.unmountMain();
  assert.deepEqual(readProbeSurface(f.doc, f.view), { timerUi: true, mainUi: false, visible: true });
  f.styles.get(f.widget.node)!.display = 'none';
  assert.deepEqual(readProbeSurface(f.doc, f.view), { timerUi: false, mainUi: false, visible: false });
});

test('a visible app container does not make an absent or hidden shell count as rendered', () => {
  const f = surfaceFixture();
  f.styles.get(f.shell.node)!.display = 'none';
  assert.deepEqual(readProbeSurface(f.doc, f.view), { timerUi: false, mainUi: false, visible: false });
  f.unmountMain();
  assert.deepEqual(readProbeSurface(f.doc, f.view), { timerUi: false, mainUi: false, visible: false });
});

test('requested reports wait for a lazily mounted surface without accepting the previous mode', async () => {
  const blank = { timerUi: false, mainUi: false, visible: false };
  const main = { timerUi: false, mainUi: true, visible: true };
  const timer = { timerUi: true, mainUi: false, visible: true };
  const frames: RenderedProbeSurface[] = [main, blank, blank, timer];
  let frame = 0;
  let flushes = 0;
  let reads = 0;
  const result = await waitForProbeSurface({
    expectedMode: 'timer',
    afterRender: async () => { flushes++; },
    readSurface: () => { reads++; return frames[frame]; },
    wait: async () => { frame++; },
    now: () => frame * 16,
    timeoutMilliseconds: 100,
  });
  assert.deepEqual(result, timer);
  assert.equal(frame, 3);
  assert.equal(reads, 3);
  assert.equal(flushes, 3);
});

test('a main-mode report requires a real main surface even when an old widget is still visible', async () => {
  let frames = 0;
  const result = await waitForProbeSurface({
    expectedMode: 'main',
    afterRender: async () => {},
    readSurface: () => frames < 2
      ? { timerUi: false, mainUi: false, visible: true }
      : { timerUi: false, mainUi: true, visible: true },
    wait: async () => { frames++; },
    now: () => frames * 16,
    timeoutMilliseconds: 100,
  });
  assert.equal(result.mainUi, true);
  assert.equal(frames, 2);
});

test('a failed lazy mount ends its bounded surface wait instead of reporting a requested mode', async () => {
  let elapsed = 0;
  await assert.rejects(waitForProbeSurface({
    expectedMode: 'timer',
    afterRender: async () => {},
    readSurface: () => ({ timerUi: false, mainUi: false, visible: false }),
    wait: async () => { elapsed += 20; },
    now: () => elapsed,
    timeoutMilliseconds: 60,
  }), /Timed out waiting for the rendered timer probe surface/);
  assert.equal(elapsed, 60);
});

test('resource reports await the actual surface and omit internal readiness fields', async () => {
  const reports: ResourceProbeReport[] = [];
  let finishMount!: (surface: RenderedProbeSurface) => void;
  const mounted = new Promise<RenderedProbeSurface>((resolve) => { finishMount = resolve; });
  const startup = startResourceProbe({
    listen: async () => () => {},
    report: async (report) => { reports.push(report); },
    afterRender: async () => {},
    settleFonts: async () => {},
    readState: createPreviewState,
    readSurface: () => ({ timerUi: false, visible: false }),
    waitForSurface: () => mounted,
    onerror: (error) => assert.fail(String(error)),
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(reports.length, 0);
  finishMount({ timerUi: false, mainUi: true, visible: true });
  const stop = await startup;
  assert.equal(reports.length, 1);
  assert.equal(reports[0].visible, true);
  assert.equal('mainUi' in reports[0], false, 'Rust rejects unknown report fields');
  stop();
});
