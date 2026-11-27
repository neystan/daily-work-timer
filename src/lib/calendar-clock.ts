import { readable } from 'svelte/store';
import { preferences } from './preview-store';
import { resolveTimeZone, zonedDate } from './time-zone';

/** Calendar labels update at the day boundary, including while the timer is paused. */
export const calendarDay = readable({ now: Date.now(), date: '', timeZone: resolveTimeZone() }, (set) => {
  let selectedZone = 'system';
  let previous = '';
  let timer: ReturnType<typeof setTimeout>;
  function refresh() {
    const now = Date.now();
    const timeZone = resolveTimeZone(selectedZone);
    const date = zonedDate(now, timeZone);
    const key = `${date}/${timeZone}`;
    if (key !== previous) { previous = key; set({ now, date, timeZone }); }
    clearTimeout(timer);
    // One quiet calendar check also notices changes to the computer's time zone.
    timer = setTimeout(refresh, 60_000 - now % 60_000);
  }
  const stop = preferences.subscribe((value) => { selectedZone = value.timeZone ?? 'system'; refresh(); });
  document.addEventListener('visibilitychange', refresh);
  return () => { stop(); clearTimeout(timer); document.removeEventListener('visibilitychange', refresh); };
});
