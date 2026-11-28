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
  source: 'timer' | 'manual' | 'completion' | 'adjustment';
  /** 原生快照提供实际片段分配；完成补时作为点击时刻的单笔额度分配。 */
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
