/** Keep durable preview snapshots separate from the small, visible clock update. */
import { writable } from 'svelte/store';
import { tick } from './preview-model.ts';
import type { PreviewState, StudyRecord, Task } from './types.ts';

interface DisplaySnapshot {
  state: PreviewState;
  updatedAt: number;
}

function canAdvance(state: PreviewState): boolean {
  return state.isRunning
    && state.tasks.some((task) => task.id === state.activeTaskId)
    && state.records.some((record) => record.id === state.activeRecordId
      && record.taskId === state.activeTaskId && record.source === 'timer');
}

/** extraSeconds comes from the projection's validated, uncommitted clock. */
export function taskElapsedSeconds(task: Task, state: PreviewState, extraSeconds: number): number {
  return task.elapsedSeconds + (state.isRunning && task.id === state.activeTaskId ? extraSeconds : 0);
}

export function recordElapsedSeconds(record: StudyRecord, state: PreviewState, extraSeconds: number): number {
  return record.durationSeconds + (state.isRunning && record.id === state.activeRecordId
    && record.taskId === state.activeTaskId && record.source === 'timer' ? extraSeconds : 0);
}

export function createPreviewDisplay(initial: DisplaySnapshot, now: () => number = Date.now) {
  let snapshot = initial;
  let advancing = canAdvance(snapshot.state);
  const readElapsed = () => advancing ? Math.max(0, Math.floor((now() - snapshot.updatedAt) / 1000)) : 0;
  const state = writable(snapshot.state);
  const elapsed = writable(readElapsed());

  return {
    state: { subscribe: state.subscribe },
    elapsed: { subscribe: elapsed.subscribe },
    // Called only for an explicit operation or an incoming persisted snapshot.
    setSnapshot(next: DisplaySnapshot) {
      snapshot = next;
      advancing = canAdvance(snapshot.state);
      elapsed.set(readElapsed());
      state.set(snapshot.state);
    },
    // No task/record copies or full-state notifications in the per-second path.
    refresh() { elapsed.set(readElapsed()); },
    current(): PreviewState { return tick(snapshot.state, readElapsed()); },
  };
}
