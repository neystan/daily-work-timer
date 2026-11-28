export const MAX_ELAPSED_SECONDS = 315537897540;

/** 编辑器始终使用时分秒，避免一小时以内的显示格式产生歧义。 */
export function elapsedInputValue(seconds: number): string {
  const value = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(value / 3600)).padStart(2, '0')}:${String(Math.floor(value / 60) % 60).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}

/** 严格校验时分秒，保留零值且拒绝溢出和无效分秒。 */
export function parseElapsedInput(value: string): number | null {
  const parts = /^(\d+):([0-5]\d):([0-5]\d)$/.exec(value.trim());
  if (!parts) return null;
  const seconds = Number(parts[1]) * 3600 + Number(parts[2]) * 60 + Number(parts[3]);
  return Number.isSafeInteger(seconds) && seconds <= MAX_ELAPSED_SECONDS ? seconds : null;
}
