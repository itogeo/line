// Weather at the snow stations: what they measured each day, and NOAA's forecast for the days ahead.
import { addDays, daysBetween, fmtDay, fmtShort } from './dates.js';

const made = new WeakMap();
/** {date: {snow, water, hi, lo}} from a station's daily readings. snow: how much deeper it got that day. A rise with
 *  no new water in the snow or the gauge is wind or sensor noise and counts as none. null: a reading is missing. */
export function measured(history) {
  if (!made.has(history)) {
    const by = new Map(history.map(h => [h.date, h]));
    made.set(history, Object.fromEntries(history.map(h => {
      const b = by.get(addDays(h.date, -1)), up = k => h[k] != null && b?.[k] != null ? h[k] - b[k] : null;
      const depth = up('depth_in'), water = up('swe_in'), wet = Math.max(water ?? 0, up('precip_in') ?? 0) > 0.05;
      return [h.date, { snow: depth == null ? null : wet ? Math.max(0, depth) : 0, water: water == null ? null : Math.max(0, water), hi: h.hi_f ?? null, lo: h.lo_f ?? null }];
    })));
  }
  return made.get(history);
}
const add = (list, k) => { const v = list.map(d => d[k]).filter(x => x != null); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
/** The last day on or before `day` with a snow reading, at most 2 days back. */
const lastDay = (days, day) => [0, 1, 2].map(n => addDays(day, -n)).find(d => days[d]?.snow != null) ?? null;
/** Snow and water over the n days up to the newest reading. null when over a quarter of the days are missing. */
export function past(history, day, n) {
  const days = measured(history), end = lastDay(days, day);
  if (!end) return null;
  const list = Array.from({ length: n }, (_, i) => days[addDays(end, -i)]).filter(d => d?.snow != null);
  return list.length >= n * 0.75 ? { snow: add(list, 'snow'), water: add(list, 'water'), end } : null;
}
/** Average new snow at the stations on every day of the season: {date: {snow, ahead}}. */
export function byDate(stations, forecast) {
  const all = {}, put = (date, v, ahead) => { if (v != null) { const d = all[date] ||= { m: [], f: [] }; d[ahead ? 'f' : 'm'].push(v); } };
  for (const s of stations) {
    for (const [date, d] of Object.entries(measured(s.history))) put(date, d.snow, false);
    for (const d of forecast?.[s.id]?.days || []) put(d.date, d.snow_in, true);
  }
  return Object.fromEntries(Object.entries(all).map(([date, d]) => [date, d.m.length >= 5 ? d.m : d.f.length >= 5 ? d.f : null, d.m.length < 5]).filter(d => d[1])
    .map(([date, v, ahead]) => [date, { snow: v.reduce((a, b) => a + b, 0) / v.length, ahead }]));
}

/** Inches in words: 0″, <1″, 4″. */
export const amount = v => v < 0.1 ? '0″' : v < 1 ? '<1″' : `${Math.round(v)}″`;

/** A station's days before and after `day`: bars, high and low, and totals. f: its forecast, only with the newest map. */
export function strip(s, day, f) {
  const got = measured(s.history), ahead = new Map((f?.days || []).map(d => [d.date, { snow: d.snow_in, water: d.water_in ?? null, hi: d.hi_f ?? null, lo: d.lo_f ?? null, ahead: true }]));
  let days = Array.from({ length: 14 }, (_, i) => addDays(day, i - 6)).map(date => ({ date, ...(got[date]?.snow != null ? got[date] : ahead.get(date) || got[date] || { snow: null }) }));
  while (days.length > 7 && days.at(-1).snow == null) days.pop();
  if (!days.some(d => d.snow != null)) return '';
  const top = Math.max(4, ...days.map(d => d.snow ?? 0)), deg = v => v == null ? '' : `<span class="${Math.round(v) > 32 ? 'warm' : ''}">${Math.round(v)}</span>`;
  const row = (name, t) => t ? `<tr><th>${name}</th><td>${amount(t.snow)}</td><td>${t.water == null ? '' : `${t.water.toFixed(1)}″`}</td></tr>` : '';
  const next = n => { const l = (f?.days || []).slice(0, n); return l.length ? { snow: add(l, 'snow_in'), water: add(l, 'water_in') } : null; };
  const after = f ? [] : days.filter(d => d.date > day && d.snow != null), one = past(s.history, day, 1), temps = days.some(d => d.hi != null);
  const off = f ? Math.round((s.elevation_ft - f.grid_ft) / 100) * 100 : 0, gust = (f?.days || []).reduce((a, d) => (d.gust_mph ?? 0) > (a?.gust_mph ?? 0) ? d : a, null);
  return `<div class="block wx"><h3>New snow each day</h3>
    <div class="wx-days">${days.map(d => `<div class="${d.ahead ? 'ahead' : ''}${d.date === day ? ' on' : ''}" title="${fmtDay(d.date)}"><b>${d.snow >= 0.5 ? Math.round(d.snow) : ''}</b><i style="height:${d.snow == null ? 0 : Math.round(d.snow / top * 40) + 1}px"></i><u>${+d.date.slice(8)}</u>${temps ? `<s>${deg(d.hi)}</s><s>${deg(d.lo)}</s>` : ''}</div>`).join('')}</div>
    <p class="wx-key small muted"><span><i></i>measured</span>${f ? '<span><i class="ahead"></i>NOAA forecast</span>' : ''}${temps ? '<span>high and low °F, <b class="warm">above freezing</b></span>' : ''}</p>
    <table><tr><th></th><td>Snow</td><td>Water in it</td></tr>
      ${one ? row(fmtShort(one.end), one) + row(`3 days to ${fmtShort(one.end)}`, past(s.history, day, 3)) + row(`7 days to ${fmtShort(one.end)}`, past(s.history, day, 7)) : ''}
      ${f ? row(`Forecast to ${fmtDay(f.days[Math.min(2, f.days.length - 1)].date)}`, next(3)) + row(`Forecast to ${fmtDay(f.end)}`, next(99)) : ''}
      ${after.length ? row(`Next ${after.length === 1 ? 'day' : `${after.length} days`}`, { snow: add(after, 'snow'), water: add(after, 'water') }) : ''}</table>
    ${gust?.gust_mph ? `<div class="rows"><div class="row"><span>Strongest gust forecast</span><span>${gust.gust_mph} mph, ${fmtDay(gust.date)}</span></div></div>` : ''}
    <p class="small muted">Measured snow is how much deeper it got. Snow settles, so more than that fell.${f ? ` NOAA forecasts fresh snow, so compare the water. Its forecast is for the 1.6-mile square around the station${Math.abs(off) >= 500 ? `, which it has ${Math.abs(off).toLocaleString()} ft ${off > 0 ? 'lower than the station, so snow may be low' : 'higher than the station, so snow may be high'}` : ''}.` : ''}</p></div>`;
}
