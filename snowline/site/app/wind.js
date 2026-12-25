// Wind: station readings for 7 days and a 48-hour map, updated hourly (fetch_wind.py, R2 wind/).
import { data } from './snow.js';

export const stations = async () => (await data('/snow/api/wind/stations_7d.json'))?.stations || [];
export const grid = () => data('/snow/api/wind/grid_48h.json');
const HOUR = 3600e3, TZ = 'America/Denver';
export const COLORS = [[0, '#9aa3ab'], [10, '#c98a1b'], [20, '#d2601a'], [35, '#b3261e']];
export const colorOf = v => COLORS.reduce((c, [s, col]) => v >= s ? col : c, COLORS[0][1]);
export const from = deg => ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'][Math.round(((deg % 360) + 360) % 360 / 45) % 8];
export const fmtHour = t => new Date(t).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', timeZone: TZ });

/** What a station did in the last `hours`: obs rows are [time, speed, gust, direction]. null with no readings. */
export function summary(s, hours, now = Date.now()) {
  const rows = s.obs.filter(o => Date.parse(o[0]) >= now - hours * HOUR);
  if (!rows.length) return null;
  let gust = null, x = 0, y = 0;
  for (const [t, spd, g, dir] of rows) {
    const v = g ?? spd;
    if (v != null && (!gust || v > gust.mph)) gust = { mph: v, t };
    if (dir != null) { x += spd * Math.sin(dir * Math.PI / 180); y += spd * Math.cos(dir * Math.PI / 180); }
  }
  return { rows, gust, last: rows.at(-1), mean: rows.reduce((a, o) => a + (o[1] || 0), 0) / rows.length,
    from: x || y ? from(Math.atan2(x, y) * 180 / Math.PI) : null };
}

export function chart48(s, width = 340, height = 140) {
  const sm = summary(s, 48);
  if (!sm) return '<p class="muted small">No readings in the last 48 hours.</p>';
  const L = 26, R = 6, T = 8, B = 22, t1 = Date.now(), t0 = t1 - 48 * HOUR;
  const top = Math.max(20, Math.ceil(Math.max(...sm.rows.map(o => Math.max(o[1] || 0, o[2] || 0))) / 10) * 10);
  const x = t => L + (Date.parse(t) - t0) / (t1 - t0) * (width - L - R), y = v => T + (1 - v / top) * (height - T - B);
  const line = i => sm.rows.filter(o => o[i] != null).map((o, k) => `${k ? 'L' : 'M'}${x(o[0]).toFixed(1)},${y(o[i]).toFixed(1)}`).join('');
  return `<figure><svg class="chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Wind, last 48 hours">
    ${[0, top / 2, top].map(v => `<line x1="${L}" x2="${width - R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${L - 5}" y="${y(v) + 4}" text-anchor="end">${Math.round(v)}</text>`).join('')}
    ${[36, 24, 12].map(h => { const t = new Date(t1 - h * HOUR).toISOString(); return `<text x="${x(t)}" y="${height - 5}" text-anchor="middle">${fmtHour(t)}</text>`; }).join('')}
    <path d="${line(2)}" fill="none" stroke="#d2601a" stroke-width="1.5" opacity=".6"/><path d="${line(1)}" fill="none" stroke="var(--ink)" stroke-width="2"/></svg>
    <div class="key"><span><span class="sw" style="background:var(--ink);height:3px"></span>Speed, mph</span><span><span class="sw" style="background:#d2601a;height:3px"></span>Gusts</span></div></figure>`;
}

/** A downwind arrow the map can recolour. Tip up; rotate by direction + 180. */
export function arrow() {
  const s = 48, c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d');
  g.fillStyle = '#000';
  g.beginPath(); g.moveTo(24, 3); g.lineTo(39, 26); g.lineTo(28, 22); g.lineTo(28, 45); g.lineTo(20, 45); g.lineTo(20, 22); g.lineTo(9, 26); g.closePath(); g.fill();
  return g.getImageData(0, 0, s, s);
}
const bytes = b64 => Uint8Array.from(atob(b64), c => c.charCodeAt(0));
export function gridPoints(g, hour) {
  if (!g?.hours?.length) return { type: 'FeatureCollection', features: [] };
  const { west, north, res, nx, ny } = g.grid, h = g.hours[hour], spd = bytes(h.spd), dir = bytes(h.dir);
  return { type: 'FeatureCollection', features: Array.from({ length: nx * ny }, (_, k) => ({ type: 'Feature',
    geometry: { type: 'Point', coordinates: [west + (k % nx + 0.5) * res, north - ((k / nx | 0) + 0.5) * res] }, properties: { spd: spd[k], dir: dir[k] * 2 } })) };
}
