export type TaskCycle = 'daily' | 'weekly' | 'custom' | 'total';
export type TaskAvailability = 'active' | 'expired' | 'scheduled';

export interface Task {
  id: string;
  title: string;
  note: string;
  cycle: TaskCycle;
  targetMinutes: number;
  elapsedSeconds: number;
  completed: boolean;
  availability: TaskAvailability;
  customMinutes: number;
  validFrom: string;
  validUntil: string;
}

export interface TaskDraft {
  title: string;
  note: string;
  cycle: TaskCycle;
  targetMinutes: number;
  customMinutes: number;
  validFrom: string;
  validUntil: string;
}

export interface StudyRecord {
  id: string;
  taskId: string;
  startedAt: string;
  durationSeconds: number;
  source: 'timer' | 'manual';
  /** Real segment intersections, supplied only with native history snapshots. */
  allocations?: { date: string; startedAt: string; durationSeconds: number }[];
}

export interface ManualRecordDraft {
  taskId: string;
  startedAt: string;
  durationMinutes: number;
}

export interface PreviewState {
  tasks: Task[];
  records: StudyRecord[];
  selectedTaskId: string;
  activeTaskId: string | null;
  activeRecordId: string | null;
  isRunning: boolean;
}
