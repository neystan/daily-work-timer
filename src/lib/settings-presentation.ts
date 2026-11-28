import { resolveTimeZone, timeZoneLabel } from './time-zone.ts';

/** 仅将已知 Windows 长路径前缀转换为普通显示形式，不改实际存储地址。 */
export function displayDataPath(path: string): string {
  if (!path.startsWith('\\\\?\\')) return path;
  const value = path.slice(4);
  if (/^[a-z]:\\/i.test(value)) return value;
  if (value.slice(0, 4).toUpperCase() === 'UNC\\' && /^[^\\]+\\[^\\]+(?:\\|$)/.test(value.slice(4))) {
    return `\\\\${value.slice(4)}`;
  }
  return path;
}

/** 用指定时刻的真实 UTC 偏移标注时区，兼容夏令时和非整小时时区。 */
export function timeZoneOptionLabel(zone: string, now = Date.now()): string {
  const resolved = resolveTimeZone(zone);
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: resolved, timeZoneName: 'longOffset' }).formatToParts(now);
  const offset = parts.find((part) => part.type === 'timeZoneName')?.value ?? 'GMT';
  const utcOffset = offset === 'GMT' ? 'UTC+00:00' : offset.replace(/^GMT/, 'UTC');
  const name = resolved === 'UTC' ? '协调世界时' : timeZoneLabel(zone === 'system' ? resolved : zone);
  return `(${utcOffset}) ${name}`;
}
