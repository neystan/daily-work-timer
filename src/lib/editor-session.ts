import type { TaskCycle } from './types.ts';

/** Unsaved input only; no elements or component instances survive main-view unloading. */
export interface TaskEditorSession {
  taskId: string | null;
  title: string;
  targetMinutes: string;
  cycle: TaskCycle;
  customMinutes: string;
  validFrom: string;
  validUntil: string;
  note: string;
  errors: Record<string, string>;
}

export interface HistoryViewSession {
  statistics?: import('./statistics.ts').StatisticsSession;
  mode: 'date' | 'task' | 'all';
  selectedDate: string;
  selectedTask: string;
  editorOpen: boolean;
  editingId: string | undefined;
  manualTaskId: string;
  startedAt: string;
  durationMinutes: string;
  errors: Record<string, string>;
}
