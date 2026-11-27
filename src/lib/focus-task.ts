import type { PreviewState, Task } from './types.ts';

/** 暂停也保留活动任务；任务失效后再按选择项和列表顺序回退。 */
export function resolveFocusTask(state: Pick<PreviewState, 'tasks' | 'activeTaskId' | 'selectedTaskId'>): Task | null {
  return state.tasks.find((task) => task.id === state.activeTaskId)
    ?? state.tasks.find((task) => task.id === state.selectedTaskId)
    ?? state.tasks[0]
    ?? null;
}
