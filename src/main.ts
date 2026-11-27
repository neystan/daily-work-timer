import { mount, tick } from 'svelte';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import App from './App.svelte';
import { preview } from './lib/preview-store';
import { isResourceProbe, readProbeSurface, startResourceProbe, waitForProbeSurface } from './lib/resource-probe';
import type { NativeRuntimeInfo } from './lib/native';
import './styles.css';

mount(App, { target: document.getElementById('app')! });

if (isTauri() && window.__DAILY_TIMER_BUSINESS_PROBE__ === true) {
  void import('./lib/business-probe').then(({ runBusinessProbe }) => runBusinessProbe());
}

if (isResourceProbe(window.__DAILY_TIMER_RESOURCE_PROBE__, isTauri())) {
  void startResourceProbe({
    listen: (inspect) => listen<string>('native-probe-inspect', (event) => inspect(event.payload)),
    report: (report) => invoke('native_probe_report', { report }),
    afterRender: tick,
    settleFonts: () => document.fonts?.ready ?? Promise.resolve(),
    readState: preview.current,
    readSurface: () => readProbeSurface(document, window),
    waitForSurface: async () => {
      // One snapshot per requested report prevents accepting a still-visible old surface.
      const runtime = await invoke<NativeRuntimeInfo>('native_runtime_info');
      return waitForProbeSurface({
        expectedMode: runtime.windowMode,
        afterRender: tick,
        readSurface: () => readProbeSurface(document, window),
        wait: () => new Promise<void>((resolve) => window.setTimeout(resolve, 16)),
        now: () => performance.now(),
      });
    },
    onerror: (error) => console.error('Resource probe report failed', error),
  }).catch((error) => console.error('Resource probe setup failed', error));
}
