/** 精确显示记录净时长，保留负数修正及不足一分钟的秒数。 */
export function formatRecordDuration(seconds: number): string {
  const total = Math.round(Math.abs(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total % 3600 / 60);
  const rest = total % 60;
  const parts = [hours ? `${hours} 小时` : '', minutes ? `${minutes} 分钟` : '', rest ? `${rest} 秒` : ''].filter(Boolean);
  return `${seconds < 0 ? '−' : ''}${parts.join(' ') || '0 分钟'}`;
}
