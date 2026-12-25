// Dates and seasons. Every date is a 'YYYY-MM-DD' string; arithmetic is in UTC
// so a day never shifts with the visitor's clock.
export const DAY = 86400000;
export const ms = d => Date.parse(d);
export const addDays = (d, n) => new Date(ms(d) + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (a, b) => Math.round((ms(b) - ms(a)) / DAY);

/** Today in Montana, where the snow is. */
export const today = (now = new Date()) => now.toLocaleDateString('en-CA', { timeZone: 'America/Denver' });

const show = opts => d => new Date(ms(d)).toLocaleDateString('en-US', { timeZone: 'UTC', ...opts });
export const fmtShort = show({ month: 'short', day: 'numeric' });                                   // Dec 22
export const fmtDay = show({ weekday: 'short', month: 'short', day: 'numeric' });                   // Tue, Dec 22
export const fmtFull = show({ month: 'short', day: 'numeric', year: 'numeric' });                   // Dec 22, 2026

export function ago(d, t = today()) {
  const n = daysBetween(d, t);
  return n <= 0 ? 'today' : n === 1 ? 'yesterday' : `${n} days ago`;
}

/** Oct 1 to May 31, named by both years. June to September belong to the season before. */
export function seasonOf(d) {
  const y = +d.slice(0, 4), start = +d.slice(5, 7) >= 10 ? y : y - 1;
  return { year: start, label: `${start}–${String(start + 1).slice(2)}`, start: `${start}-10-01`, end: `${start + 1}-05-31` };
}
export const seasonDays = s => daysBetween(s.start, s.end);
export const seasonMonths = s => Array.from({ length: 8 }, (_, i) => {
  const m = (9 + i) % 12 + 1;
  return `${m >= 10 ? s.year : s.year + 1}-${String(m).padStart(2, '0')}-01`;
});
