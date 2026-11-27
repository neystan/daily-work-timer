/** 超过一小时时显示小时与剩余分钟，保留小数分钟而不舍入为整小时。 */
export function formatTargetDuration(minutes: number): string {
  const total = Number.isFinite(minutes) ? Math.max(0, minutes) : 0;
  if (total <= 60) return `${Number(total.toFixed(3))} 分钟`;
  const hours = Math.floor(total / 60);
  const remainder = Number((total % 60).toFixed(3));
  return remainder ? `${hours} 小时 ${remainder} 分钟` : `${hours} 小时`;
}
