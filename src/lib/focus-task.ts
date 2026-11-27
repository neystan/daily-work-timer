import type { PreviewState, Task } from './types.ts';

/** 主区优先查看选中的任务，活动任务继续计时；失效后回退到活动项或首项。 */
export function resolveFocusTask(state: Pick<PreviewState, 'tasks' | 'activeTaskId' | 'selectedTaskId'>): Task | null {
  return state.tasks.find((task) => task.id === state.selectedTaskId)
    ?? state.tasks.find((task) => task.id === state.activeTaskId)
    ?? state.tasks[0]
    ?? null;
}
