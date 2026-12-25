// The season along the bottom of the map: one column per day. A dot is a day with a snow map, brighter
// when the satellite saw more ground; a short tick is a pass too cloudy to map; a ring is a pass to come.
// Bars are the snow at the stations that day: solid when measured, outlined when it is NOAA's forecast.
// Tap or click a day, drag with a mouse, flick with a finger, or use the arrow keys.
import { addDays, daysBetween, seasonOf, fmtDay, fmtShort } from './dates.js';
import { amount } from './weather.js';

const AHEAD = 10;   // days shown after today: Sentinel-2 repeats every 10
const NS = 'http://www.w3.org/2000/svg';

/** The days to draw. stats: {date: [imaged %, clear %]}; passes: rows of sat_availability.json; next: from nextPasses; snow: byDate in weather.js. */
export function timelineDays({ season, dates, stats = {}, passes = [], next = [], snow = {}, today }) {
  const end = seasonOf(today).year === season.year ? addDays(today, AHEAD) : season.end;
  const mapped = new Set(dates), flown = new Set(passes.map(p => p.dt)), due = new Map(next.map(p => [p.date, p.pct]));
  return Array.from({ length: daysBetween(season.start, end) + 1 }, (_, i) => {
    const date = addDays(season.start, i);
    const kind = mapped.has(date) ? 'map' : flown.has(date) ? 'cloudy' : date > today && due.has(date) ? 'next' : '';
    return { date, i, kind, snow: snow[date]?.snow ?? null, ahead: !!snow[date]?.ahead, today: date === today, seen: stats[date]?.[0] ?? null, clear: kind === 'next' ? due.get(date) : stats[date]?.[1] ?? null };
  });
}
/** The day with a map closest to a place on the strip (in days from the season's start). */
export function nearestMap(days, at) {
  return days.filter(d => d.kind === 'map').reduce((a, b) => !a || Math.abs(b.i + 0.5 - at) < Math.abs(a.i + 0.5 - at) ? b : a, null);
}
/** Day numbers that fit: every map day whose number keeps `gap` pixels from the last one. The chosen day always gets its number. */
export function dayLabels(days, px, chosen, gap = 21) {
  const pick = days.find(d => d.date === chosen), out = pick ? [pick] : [];
  for (const d of [...days].reverse()) if (d.kind === 'map' && out.every(o => Math.abs(o.i - d.i) * px >= gap)) out.push(d);
  return out;
}

export class Timeline {
  constructor(el, onPick) {
    this.el = el; this.onPick = onPick; this.days = []; this.date = null;
    el.innerHTML = '<div class="tl-tip" hidden></div><div class="tl-scroll" tabindex="0" role="slider" aria-label="Day"></div>';
    [this.tip, this.box] = el.children;
    let down = false, wait;
    const under = e => nearestMap(this.days, (e.clientX - this.box.getBoundingClientRect().left + this.box.scrollLeft) / this.px);
    const exact = e => this.days[Math.floor((e.clientX - this.box.getBoundingClientRect().left + this.box.scrollLeft) / this.px)];
    this.box.addEventListener('pointerdown', e => { if (e.pointerType === 'mouse' && e.button === 0) { down = true; this.box.setPointerCapture(e.pointerId); } });
    this.box.addEventListener('pointermove', e => {
      if (e.pointerType !== 'mouse') return;
      const d = under(e), here = exact(e);
      this.label(!down && here && here.kind !== 'map' && (here.kind || here.snow != null) ? here : d);
      if (!down || !d || d.date === this.date) return;
      this.mark(d.date, false);                                   // the marker follows the pointer; the map loads when it rests
      clearTimeout(wait); wait = setTimeout(() => this.onPick(d.date), 160);
    });
    const up = () => { down = false; };
    this.box.addEventListener('pointerup', up); this.box.addEventListener('pointercancel', up);
    this.box.addEventListener('pointerleave', () => { if (!down) this.tip.hidden = true; });
    this.box.addEventListener('click', e => { const d = under(e); clearTimeout(wait); if (d) this.onPick(d.date); });
    this.box.addEventListener('wheel', e => {
      if (this.box.scrollWidth <= this.box.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      this.box.scrollLeft += e.deltaY; e.preventDefault();
    }, { passive: false });
    this.box.addEventListener('scroll', () => this.tip.hidden = true, { passive: true });
    new ResizeObserver(() => requestAnimationFrame(() => { if (this.box.clientWidth !== this.width) this.draw(); })).observe(this.box);
  }
  set(days) { this.days = days; this.draw(); }
  words(d) {
    const p = v => `${Math.round(v)}%`;
    return `<b>${fmtDay(d.date)}</b>` + (d.kind === 'map' ? (d.seen != null ? ` passed over ${p(d.seen)} of the area, ${p(d.clear)} clear` : ' snow map')
      : d.kind === 'cloudy' ? ' too cloudy to map' : d.kind === 'next' ? ` next pass, about ${p(d.clear)} of the area` : '')
      + (d.snow == null ? '' : `<br>${d.ahead ? 'NOAA expects' : 'Snow stations got'} ${amount(d.snow)}${d.ahead ? ' of new snow' : ' deeper'}, on average`);
  }
  label(d) {
    this.tip.hidden = !d;
    if (!d) return;
    this.tip.innerHTML = this.words(d);
    const x = (d.i + 0.5) * this.px - this.box.scrollLeft, half = this.tip.offsetWidth / 2;
    this.tip.style.left = `${Math.max(half, Math.min(this.box.clientWidth - half, x))}px`;
  }
  draw() {
    this.width = this.box.clientWidth;
    if (!this.days.length || !this.width) return;
    const coarse = matchMedia('(pointer: coarse)').matches;
    const px = this.px = Math.max(coarse ? 16 : 9, this.width / this.days.length), W = Math.ceil(px * this.days.length), x = d => ((d.i + 0.5) * px).toFixed(1);
    const parts = [`<line x1="0" x2="${W}" y1="34" y2="34" class="tl-line"/>`];
    const top = Math.max(5, ...this.days.map(d => d.snow ?? 0));
    for (const d of this.days) {
      if (d.snow >= 0.1) { const h = Math.max(1.5, d.snow / top * 17), w = Math.min(10, px - 2); parts.push(`<rect x="${(+x(d) - w / 2).toFixed(1)}" y="${(21 - h).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="1" class="tl-snow${d.ahead ? ' ahead' : ''}"/>`); }
      if (d.date.endsWith('-01')) parts.push(`<line x1="${(d.i * px).toFixed(1)}" x2="${(d.i * px).toFixed(1)}" y1="2" y2="42" class="tl-month"/><text x="${(d.i * px + 5).toFixed(1)}" y="12" class="tl-mon">${fmtShort(d.date).slice(0, 3)}</text>`);
      if (d.today) parts.push(`<rect x="${(d.i * px).toFixed(1)}" y="23" width="${px.toFixed(1)}" height="22" rx="4" class="tl-today"/>`);
      if (d.kind === 'map') parts.push(`<circle cx="${x(d)}" cy="34" r="5" class="tl-dot ${d.clear == null || d.clear >= 50 ? 'clear' : d.clear >= 20 ? 'part' : 'dim'}"/>`);
      if (d.kind === 'cloudy') parts.push(`<line x1="${x(d)}" x2="${x(d)}" y1="31" y2="37" class="tl-tick"/>`);
      if (d.kind === 'next') parts.push(`<circle cx="${x(d)}" cy="34" r="4" class="tl-next"/>`);
    }
    this.box.innerHTML = `<svg width="${W}" height="60" viewBox="0 0 ${W} 60" aria-hidden="true">${parts.join('')}<g class="tl-nums"></g><circle r="8" cy="34" class="tl-now"/></svg>`;
    if (this.date) this.mark(this.date, true, 'auto');
  }
  mark(date, reveal = true, behavior = 'smooth') {
    this.date = date;
    const d = this.days.find(x => x.date === date), svg = this.box.firstElementChild;
    if (!svg) return;
    const now = svg.querySelector('.tl-now');
    now.style.display = d ? '' : 'none';
    if (!d) return;
    const x = (d.i + 0.5) * this.px;
    now.setAttribute('cx', x);
    svg.querySelector('.tl-nums').replaceChildren(...dayLabels(this.days, this.px, date).map(l => {
      const t = document.createElementNS(NS, 'text');
      t.setAttribute('x', (l.i + 0.5) * this.px); t.setAttribute('y', 57); t.textContent = +l.date.slice(8);
      if (l.date === date) t.setAttribute('class', 'on');
      return t;
    }));
    this.box.setAttribute('aria-valuemin', 0); this.box.setAttribute('aria-valuemax', this.days.length - 1); this.box.setAttribute('aria-valuenow', d.i);
    this.box.setAttribute('aria-valuetext', fmtDay(date));
    if (reveal && (x < this.box.scrollLeft + 40 || x > this.box.scrollLeft + this.box.clientWidth - 40)) this.box.scrollTo({ left: x - this.box.clientWidth * 0.6, behavior });
  }
}
