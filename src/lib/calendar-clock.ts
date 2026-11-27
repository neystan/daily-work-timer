import { readable } from 'svelte/store';
import { preferences } from './preview-store';
import { resolveTimeZone, zonedDate } from './time-zone';

/** 日历与页首时钟按分钟刷新，暂停计时也保持当前应用时区时间。 */
export const calendarDay = readable({ now: Date.now(), date: '', timeZone: resolveTimeZone() }, (set) => {
  let selectedZone = 'system';
  let previous = '';
  let timer: ReturnType<typeof setTimeout>;
  // 共用一个分钟边界检查，同时响应电脑时区和可见性变化。
  function refresh() {
    const now = Date.now();
    const timeZone = resolveTimeZone(selectedZone);
    const date = zonedDate(now, timeZone);
    const key = `${date}/${timeZone}/${Math.floor(now / 60_000)}`;
    if (key !== previous) { previous = key; set({ now, date, timeZone }); }
    clearTimeout(timer);
    // One quiet calendar check also notices changes to the computer's time zone.
    timer = setTimeout(refresh, 60_000 - now % 60_000);
  }
  const stop = preferences.subscribe((value) => { selectedZone = value.timeZone ?? 'system'; refresh(); });
  document.addEventListener('visibilitychange', refresh);
  return () => { stop(); clearTimeout(timer); document.removeEventListener('visibilitychange', refresh); };
});
