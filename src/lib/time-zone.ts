/** Calendar fields belong to the chosen app zone; stored timestamps remain exact instants. */
export const SYSTEM_TIME_ZONE = 'system';
const explicitOffset = /(?:Z|[+-]\d{2}:?\d{2})$/i;
const formatters = new Map<string, Intl.DateTimeFormat>();
const bounds = new Map<string, { start: number; end: number }>();
const canonicalZones = new Map<string, string>();
let computerZone = '';
let computerZoneCheckedAt = -Infinity;

export function systemTimeZone(): string {
  const now = Date.now();
  if (!computerZone || now < computerZoneCheckedAt || now - computerZoneCheckedAt >= 60_000) {
    computerZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    computerZoneCheckedAt = now;
  }
  return computerZone;
}

export function resolveTimeZone(timeZone = SYSTEM_TIME_ZONE): string {
  const zone = timeZone === SYSTEM_TIME_ZONE ? systemTimeZone() : timeZone;
  const cached = canonicalZones.get(zone);
  if (cached) return cached;
  try {
    const canonical = new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone;
    canonicalZones.set(zone, canonical);
    return canonical;
  }
  catch { return systemTimeZone(); }
}

function formatter(timeZone: string): Intl.DateTimeFormat {
  let value = formatters.get(timeZone);
  if (!value) {
    value = new Intl.DateTimeFormat('en-CA', {
      timeZone, calendar: 'gregory', numberingSystem: 'latn', hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    formatters.set(timeZone, value);
  }
  return value;
}

function fields(timestamp: number, timeZone: string): string {
  const parts = Object.fromEntries(formatter(timeZone).formatToParts(timestamp).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

/** Offset-free legacy fields keep their written calendar meaning until explicitly converted. */
export function zonedDateTime(value: number | string, timeZone = SYSTEM_TIME_ZONE): string {
  if (typeof value === 'string' && !explicitOffset.test(value)) {
    return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) ? `${value}:00` : value;
  }
  const timestamp = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(timestamp) ? fields(timestamp, resolveTimeZone(timeZone)) : String(value);
}

export function zonedDate(value: number | string, timeZone = SYSTEM_TIME_ZONE): string {
  return zonedDateTime(value, timeZone).slice(0, 10);
}

export function dateTimeInput(value: number | string = Date.now(), timeZone = SYSTEM_TIME_ZONE): string {
  return zonedDateTime(value, timeZone).slice(0, 16);
}

/** Reject skipped DST minutes. A newly entered repeated minute chooses its first occurrence. */
export function localDateTimeTimestamp(value: string, timeZone = SYSTEM_TIME_ZONE): number {
  if (explicitOffset.test(value)) return Date.parse(value);
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/.exec(value);
  if (!match) return NaN;
  const [, year, month, day, hour = '00', minute = '00', second = '00', fraction = ''] = match;
  const expected = `${year}-${month}-${day}T${hour}:${minute}:${second}`;
  const wall = Date.parse(`${expected}.${fraction.padEnd(3, '0')}Z`);
  if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0, 19) !== expected) return NaN;
  const zone = resolveTimeZone(timeZone);
  const candidates = new Set<number>();
  // Sampling either side collects both offsets at a transition without assuming a one-hour change.
  for (let delta = -36; delta <= 36; delta += 6) {
    const sample = Math.floor((wall + delta * 3_600_000) / 1000) * 1000;
    const offset = Date.parse(`${fields(sample, zone)}Z`) - sample;
    const candidate = wall - offset;
    if (fields(candidate, zone) === expected) candidates.add(candidate);
  }
  return candidates.size ? Math.min(...candidates) : NaN;
}

/** An unchanged minute must preserve seconds and the chosen side of a repeated DST hour. */
export function inputInstant(value: string, timeZone = SYSTEM_TIME_ZONE, original = ''): string {
  if (original && value === dateTimeInput(original, timeZone)) {
    if (explicitOffset.test(original)) return original;
    const legacy = localDateTimeTimestamp(original, timeZone);
    return Number.isFinite(legacy) ? new Date(legacy).toISOString() : '';
  }
  const timestamp = localDateTimeTimestamp(value, timeZone);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : '';
}

function nextDate(date: string): string {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
}

/** First actual instant in a calendar date, including transitions at midnight. */
function firstDateInstant(date: string, zone: string): number {
  const nominal = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(nominal)) return NaN;
  let low = nominal - 48 * 3_600_000;
  let high = nominal + 48 * 3_600_000;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (fields(middle, zone).slice(0, 10) < date) low = middle;
    else high = middle;
  }
  return high;
}

export function zonedDayBounds(date: string, timeZone = SYSTEM_TIME_ZONE): { start: number; end: number } {
  const zone = resolveTimeZone(timeZone);
  const key = `${zone}/${date}`;
  let value = bounds.get(key);
  if (!value) {
    value = { start: firstDateInstant(date, zone), end: firstDateInstant(nextDate(date), zone) };
    if (bounds.size > 512) bounds.clear();
    bounds.set(key, value);
  }
  return value;
}

export function formatDateHeading(timestamp: number, timeZone = SYSTEM_TIME_ZONE): string {
  return new Intl.DateTimeFormat('zh-CN', { timeZone: resolveTimeZone(timeZone), month: 'long', day: 'numeric', weekday: 'long' }).format(timestamp);
}

/** 页首显示应用时区的月日、24 小时时分与星期，不跟随计时器秒刷新。 */
export function formatHeaderDateTime(timestamp: number, timeZone = SYSTEM_TIME_ZONE): string {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: resolveTimeZone(timeZone), month: 'numeric', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'long',
  }).formatToParts(timestamp);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.month}月${values.day}日 ${values.hour}:${values.minute} ${values.weekday}`;
}

export function calendarDateLabel(date: string): string {
  const value = Date.parse(`${date}T12:00:00Z`);
  return Number.isFinite(value) ? formatDateHeading(value, 'UTC') : date;
}

export function availableTimeZones(): string[] {
  const common = ['Asia/Shanghai', 'America/New_York', 'UTC', 'Europe/London', 'Europe/Paris', 'Asia/Tokyo', 'Asia/Hong_Kong', 'Asia/Singapore', 'Australia/Sydney', 'America/Los_Angeles'];
  const supported = (Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
  return [...new Set([...common, systemTimeZone(), ...supported])];
}

export function timeZoneLabel(timeZone: string): string {
  const names: Record<string, string> = { 'Asia/Shanghai': '北京', 'America/New_York': '纽约', UTC: '协调世界时', 'Europe/London': '伦敦', 'Asia/Tokyo': '东京', 'America/Los_Angeles': '洛杉矶', 'Asia/Hong_Kong': '香港', 'Asia/Singapore': '新加坡', 'Europe/Paris': '巴黎', 'Australia/Sydney': '悉尼' };
  return names[timeZone] ? `${names[timeZone]} · ${timeZone}` : timeZone.replaceAll('_', ' ');
}
