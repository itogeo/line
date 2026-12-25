// NOAA's snow forecast at the snow stations, updated hourly (fetch_forecast.py, R2 wind/snow_7d.json).
import { data } from './snow.js';
import { today, fmtDay } from './dates.js';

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

/** Inches of new snow in words: 0″, <1″, 4″. */
export const amount = v => v < 0.1 ? '0″' : v < 1 ? '<1″' : `${Math.round(v)}″`;
/** Grey for next to nothing, then deeper blue: 1, 3, 6 and 12 inches. */
export const COLORS = [[0, '#8a97a5'], [1, '#e0f7fa'], [3, '#80deea'], [6, '#26c6da'], [12, '#0288d1']];
export const colorOf = v => COLORS.reduce((c, [s, col]) => v >= s ? col : c, COLORS[0][1]);

/** A station's new snow by day, for its popup. */
export function dayBars(f, elevation_ft) {
  const top = Math.max(4, ...f.days.map(d => d.snow_in)), gust = f.days.reduce((a, d) => (d.gust_mph ?? 0) > (a?.gust_mph ?? 0) ? d : a, null);
  const off = Math.round((elevation_ft - f.grid_ft) / 100) * 100;
  return `<div class="block fc"><h3>New snow ahead: ${amount(f.total)} by ${fmtDay(f.end)}</h3>
    <div class="fc-days">${f.days.map((d, i) => `<div><b>${amount(d.snow_in)}</b><i style="height:${Math.round(d.snow_in / top * 44) + 1}px"></i><span>${i || d.date !== today() ? fmtDay(d.date).slice(0, 3) : 'Now'}</span></div>`).join('')}</div>
    ${gust ? `<div class="rows"><div class="row"><span>Strongest gust forecast</span><span>${gust.gust_mph} mph, ${fmtDay(gust.date)}</span></div></div>` : ''}
    <p class="small muted">NOAA forecast for the 1.6-mile square around the station${Math.abs(off) >= 500 ? `. NOAA has that square ${Math.abs(off).toLocaleString()} ft ${off > 0 ? 'lower than the station, so this may be low' : 'higher than the station, so this may be high'}` : ''}.</p></div>`;
}
