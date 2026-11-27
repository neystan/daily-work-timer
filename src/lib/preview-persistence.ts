import { createPreviewState, toggleTimer } from './preview-model.ts';
import type { PreviewState } from './types.ts';

export interface Preferences { soundEnabled: boolean; pinned: boolean; /** Missing in older backups: follow the computer. */ timeZone?: string }
export interface PreviewEnvelope { state: PreviewState; preferences: Preferences; updatedAt: number }

interface PreviewPersistenceSource {
  resourceProbe: boolean;
  isWidget: boolean;
  now: () => number;
  read: () => string | null;
  write: (value: string) => void;
  listen: (onchange: (value: string) => void) => void;
}

function parseEnvelope(value: string | null): PreviewEnvelope | null {
  const saved = JSON.parse(value || 'null');
  return saved && Array.isArray(saved.state?.tasks) && Array.isArray(saved.state?.records) ? saved : null;
}

/** The probe owns an in-memory session and never opens the browser storage channel. */
export function createPreviewPersistence(source: PreviewPersistenceSource) {
  return {
    load(): PreviewEnvelope {
      if (!source.resourceProbe) {
        try {
          const saved = parseEnvelope(source.read());
          if (saved) return {
            ...saved,
            state: { ...saved.state, isRunning: source.isWidget ? saved.state.isRunning : false },
          };
        } catch { /* A bad preview snapshot must not prevent the UI from opening. */ }
      }
      const state = createPreviewState();
      return {
        state: source.resourceProbe ? toggleTimer(state) : state,
        preferences: { soundEnabled: true, pinned: true },
        updatedAt: source.now(),
      };
    },
    save(envelope: PreviewEnvelope): void {
      if (source.resourceProbe) return;
      try { source.write(JSON.stringify(envelope)); } catch { /* Preview also works in memory. */ }
    },
    subscribe(onchange: (envelope: PreviewEnvelope) => void): void {
      if (source.resourceProbe) return;
      source.listen((value) => {
        try {
          const envelope = parseEnvelope(value);
          if (envelope) onchange(envelope);
        } catch { /* Ignore malformed external preview changes. */ }
      });
    },
  };
}
