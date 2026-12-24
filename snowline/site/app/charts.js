// Small SVG charts. Sizes are real pixels at a 340 px wide panel, so the 12px labels stay readable.
import { fmtShort, daysBetween, seasonDays, seasonMonths, addDays } from './dates.js';

/** Snow depth over a season. history: [{date, depth_in}]; median: {'MM-DD': {median}} or null; day: the date to mark. */
export function depthChart(history, season, { median, day, width = 340, height = 150, label = 'Snow depth this season' } = {}) {
  const pts = history.filter(h => h.depth_in != null && h.date >= season.start && h.date <= season.end);
  if (pts.length < 2) return '<p class="muted small">Not enough readings yet for a chart.</p>';
  const L = 30, R = 6, T = 10, B = 22, days = seasonDays(season);
  const usual = [];
  if (median) for (let d = 0; d <= days; d += 4) {
    const date = addDays(season.start, d), m = median[date.slice(5)]?.median;
    if (m != null) usual.push({ date, depth_in: m });
  }
  const top = Math.max(10, Math.ceil(Math.max(...pts.map(p => p.depth_in), ...usual.map(p => p.depth_in)) / 10) * 10);
  const x = d => L + daysBetween(season.start, d) / days * (width - L - R);
  const y = v => T + (1 - v / top) * (height - T - B);
  const path = a => a.map((p, i) => `${i ? 'L' : 'M'}${x(p.date).toFixed(1)},${y(p.depth_in).toFixed(1)}`).join('');
  const months = seasonMonths(season).filter((_, i) => i % 2 === 0).map(m =>
    `<text x="${x(m).toFixed(1)}" y="${height - 5}">${fmtShort(m).slice(0, 3)}</text>`).join('');
  const grid = [0, top / 2, top].map(v => `<line x1="${L}" x2="${width - R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${Math.round(v)}″</text>`).join('');
  const last = pts.at(-1);
  return `<figure><svg class="chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${label}">${grid}${months}
    <path d="${path(pts)}L${x(last.date).toFixed(1)},${y(0)}L${x(pts[0].date).toFixed(1)},${y(0)}Z" fill="var(--snow-soft)"/>
    ${usual.length > 3 ? `<path d="${path(usual)}" fill="none" stroke="var(--ink-2)" stroke-width="1.5" stroke-dasharray="4 4"/>` : ''}
    ${day && day >= season.start && day <= season.end ? `<line x1="${x(day)}" x2="${x(day)}" y1="${T}" y2="${y(0)}" stroke="var(--ink)" stroke-width="1" opacity=".45"/>` : ''}
    <path d="${path(pts)}" fill="none" stroke="var(--snow)" stroke-width="2" stroke-linejoin="round"/>
    <circle cx="${x(last.date)}" cy="${y(last.depth_in)}" r="3.5" fill="var(--snow)" stroke="var(--card)" stroke-width="1.5"/></svg>
    ${usual.length > 3 ? '<div class="key"><span><svg width="18" height="8"><path d="M0 4h18" stroke="var(--snow)" stroke-width="2"/></svg>This season</span><span><svg width="18" height="8"><path d="M0 4h18" stroke="var(--ink-2)" stroke-width="1.5" stroke-dasharray="4 4"/></svg>20-year median</span></div>' : ''}</figure>`;
}
