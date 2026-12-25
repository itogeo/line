// NOAA's forecast at the snow stations, updated hourly (fetch_forecast.py, R2 wind/snow_7d.json).
import { data } from './snow.js';
import { today } from './dates.js';

const STALE = 12 * 3600e3;
/** {station id: {days, total, end, grid_ft, updated}}, or null when it is missing or over 12 hours old. */
export function read(d, now = Date.now()) {
  if (!d?.stations || now - Date.parse(d.generated) > STALE) return null;
  const from = today(new Date(now));
  return Object.fromEntries(Object.entries(d.stations).map(([id, s]) => {
    const days = s.days.filter(x => x.date >= from);
    return [id, { ...s, days, total: days.reduce((a, x) => a + x.snow_in, 0), end: days.at(-1)?.date }];
  }).filter(([, s]) => s.days.length));
}
export const load = async () => read(await data('/snow/api/wind/snow_7d.json'));

/** Grey for next to nothing, then deeper blue: 1, 3, 6 and 12 inches. */
export const COLORS = [[0, '#8a97a5'], [1, '#e0f7fa'], [3, '#80deea'], [6, '#26c6da'], [12, '#0288d1']];
export const colorOf = v => COLORS.reduce((c, [s, col]) => v >= s ? col : c, COLORS[0][1]);
