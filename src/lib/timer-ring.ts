/** 返回一圈中的着色比例：剩余时间递减，超时按目标时长循环递增。 */
export function timerRingProgress(elapsedSeconds: number, targetSeconds: number): number {
  if (!Number.isFinite(elapsedSeconds) || !Number.isFinite(targetSeconds) || targetSeconds <= 0) return 0;
  const elapsed = Math.max(0, elapsedSeconds);
  if (elapsed <= targetSeconds) return (targetSeconds - elapsed) / targetSeconds;
  return ((elapsed - targetSeconds) % targetSeconds) / targetSeconds;
}
