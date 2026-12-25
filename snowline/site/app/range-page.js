// Snowline by mountain range. The rules (what counts as snow, open ground against forest, the lowest band
// seen, trust wording, thresholds) are ported from the old range.html. Painting and data come from the shared modules.
import { createMap, ready } from './basemap.js';
import { ImageLayer, snowColors, overlap } from './imagery.js';
import { data, mapMeta, layersFor, inside, feet } from './snow.js';
import { seasonOf, today, fmtDay } from './dates.js';
import { depthChart } from './charts.js';
import * as wind from './wind.js';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const MIN_SEEN = 50;   // % of a range seen clearly for a pass to be its default
const EDGE_KM = 3;     // stations this close outside a zone count as "just outside"
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const ASPECT_NAME = { N: 'north', NE: 'northeast', E: 'east', SE: 'southeast', S: 'south', SW: 'southwest', W: 'west', NW: 'northwest' };
const SRC = {
  sentinel: 'https://sentinel.esa.int/web/sentinel/missions/sentinel-2',
  gnfac: 'https://www.mtavalanche.com',
  mesonet: 'https://climate.umt.edu/mesonet/',
  nrcs: 'https://www.nrcs.usda.gov/wps/portal/wcc/home/snowClimateMonitoring/snotel/',
};
const link = (href, text) => `<a href="${href}" target="_blank" rel="noopener">${text}</a>`;
const EMPTY = { type: 'FeatureCollection', features: [] };

const S = { RS: null, NORMALS: null, SNOTEL: null, MESONET: null, AGREE: null, ZONES: null, WIND: null, names: [], RANGE: null, DAY: null };
let map = null, snowLayer = null, photoLayer = null, mapReady = null, mapTurn = 0, wantPhoto = false, lastWidth = 0;

// ── Small helpers ──
const sum = a => a.reduce((x, y) => x + y, 0);
const pct = (a, b) => b ? 100 * a / b : null;
const inch = v => `${Math.round(v)}″`;
const signed = v => `${v > 0 ? '+' : ''}${Math.round(v)}″`;
const ftText = ft => `${Math.round(ft).toLocaleString('en-US')} ft`;
const clean = n => n.replace(/ SNOTEL$/, '');
const toFt = m => m * 3.28084;
const addDays = (d, n) => { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const fmtStamp = t => t ? new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Denver' }) : '–';
const width = el => Math.max(220, Math.min(760, el.clientWidth || 340));
const hasDepth = s => (s.history || []).some(h => h.depth_in != null);

// ── Zones: a station is in a range, just outside it, or elsewhere ──
const zoneFeat = name => S.ZONES.features.find(f => f.properties.name === name);
const outerRings = g => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).map(p => p[0]);
function edgeKm(p, ring) {
  const k = Math.cos(p.lat * Math.PI / 180);
  let best = Infinity;
  for (let i = 1; i < ring.length; i++) {
    const ax = ring[i - 1][0] * k, ay = ring[i - 1][1], bx = ring[i][0] * k, by = ring[i][1], px = p.lon * k, py = p.lat;
    const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(px - ax - t * dx, py - ay - t * dy) * 111.2);
  }
  return best;
}
function where(p, name) {
  const f = zoneFeat(name);
  if (!f || p.lat == null || p.lon == null) return null;
  if (inside([p.lon, p.lat], f.geometry)) return 'in';
  return outerRings(f.geometry).some(r => edgeKm(p, r) <= EDGE_KM) ? 'edge' : null;
}
const edgeTag = w => w === 'edge' ? '<span class="tag">just outside</span>' : '';
function zoneBox(name) {
  const f = zoneFeat(name), pts = f ? outerRings(f.geometry).flat() : [];
  return pts.length ? { west: Math.min(...pts.map(p => p[0])), east: Math.max(...pts.map(p => p[0])), south: Math.min(...pts.map(p => p[1])), north: Math.max(...pts.map(p => p[1])) } : null;
}

// ── Satellite passes for a range ──
const passesFor = name => Object.keys(S.RS.dates).filter(d => S.RS.dates[d][name]?.clear_px > 0).sort().reverse();
function defaultPass(name) {
  const ps = passesFor(name);
  return ps.find(d => S.RS.dates[d][name].seen_pct >= MIN_SEEN)
    || ps.slice().sort((a, b) => S.RS.dates[b][name].seen_pct - S.RS.dates[a][name].seen_pct)[0] || null;
}
/** Each elevation band: clear open ground, snow on it, and the share with snow (null if too little ground). */
function bandRows(r) {
  return r.bands_m.map((z, i) => {
    const co = sum(r.clear_open[i]), so = sum(r.snow_open[i]);
    return { z, co, so, f: co >= S.RS.min_band_px ? so / co : null, fc: r.clear_forest[i], fs: r.snow_forest[i] };
  });
}
/** The snow line in words, as the old page said it. */
function lineWords(r) {
  if (r.snowline_m) return `Snow line about ${feet(r.snowline_m)}`;
  const rows = bandRows(r).filter(x => x.f != null);
  if (rows.length && rows[0].f >= 0.5) return `Snow down to the lowest ground seen (${feet(rows[0].z)})`;
  if (rows.length && rows[rows.length - 1].f < 0.5) return 'Mostly bare at every elevation seen';
  return 'Too little clear ground for a snow line';
}

// ── Snow stations: one row per station, with its 7-day change (same rules as the old page) ──
function depthRowsFor(name) {
  const rows = [];
  for (const s of S.SNOTEL?.stations || []) {
    const w = where(s, name);
    if (!w || !hasDepth(s)) continue;
    const h = s.history, last = h.at(-1), wk = h.find(x => x.date >= addDays(last.date, -7));
    rows.push({ w, src: 'SNOTEL', name: s.name, elev: s.elevation_ft, lon: s.lon, lat: s.lat, id: s.id, date: last.date, depth: last.depth_in,
      d7: wk && last.depth_in != null && wk.depth_in != null ? last.depth_in - wk.depth_in : null,
      med: S.NORMALS?.normals?.[s.id]?.[last.date.slice(5)]?.median ?? null });
  }
  for (const s of S.MESONET?.stations || []) {
    const w = where(s, name);
    const h = (s.history || []).filter(x => x.depth_in != null), last = h.at(-1);
    if (!w || !last) continue;
    const wk = h.find(x => x.date >= addDays(last.date, -7));
    rows.push({ w, src: 'Mesonet', name: s.name, elev: s.elevation_ft, lon: s.lon, lat: s.lat, id: s.id, date: last.date, depth: last.depth_in,
      d7: wk ? last.depth_in - wk.depth_in : null, med: null });
  }
  return rows.sort((a, b) => b.elev - a.elev);
}
const snotelIn = name => (S.SNOTEL?.stations || []).filter(s => where(s, name) && hasDepth(s));

// ── Overview: every range, with the numbers a visitor wants first ──
function renderOverview() {
  $('rows').innerHTML = S.names.map(name => {
    const d = defaultPass(name), r = d && S.RS.dates[d][name];
    const dep = depthRowsFor(name).filter(x => x.src === 'SNOTEL' && x.depth != null);
    const d7s = dep.filter(x => x.d7 != null).map(x => x.d7);
    const avg = dep.length ? sum(dep.map(x => x.depth)) / dep.length : null;
    const chg = d7s.length ? sum(d7s) / d7s.length : null;
    const facts = avg == null ? '<span>No snow-depth stations here</span>'
      : `<span><b>${inch(avg)}</b> average depth, ${dep.length} station${dep.length === 1 ? '' : 's'}</span>`
        + (chg == null ? '' : `<span><b>${signed(chg)}</b> in 7 days</span>`);
    const pass = r ? `<span class="range-row-pass">Satellite pass ${fmtDay(d)}, saw ${Math.round(r.seen_pct)}% of the range</span>`
      : '<span class="range-row-pass">No clear satellite pass yet this season</span>';
    return `<a class="range-row" href="#range=${encodeURIComponent(name)}">
      <span class="range-row-name">${esc(name)}</span>
      <span class="range-row-line">${r ? esc(lineWords(r)) : 'Waiting for a clear pass'}</span>
      <span class="range-row-facts">${facts}</span>${pass}</a>`;
  }).join('');
  $('overview-src').innerHTML = `Snow: ${link(SRC.sentinel, 'Sentinel-2 (ESA)')} passes, via Snowline. Depth: ${link(SRC.nrcs, 'NRCS snow stations')} and ${link(SRC.mesonet, 'Montana Mesonet')}. `
    + `The 7-day change compares each station with its reading a week earlier. Ranges are the ${link(SRC.gnfac, 'Gallatin National Forest Avalanche Center')} zones.`;
}

// ── Summary: one sentence ──
function summaryText(r) {
  if (!S.DAY || !r || !r.clear_px) return 'There is no clear satellite pass over this range yet this season.';
  const when = fmtDay(S.DAY), open = pct(r.open_snow_px, r.open_clear_px);
  if (open == null) return `On ${when} the satellite saw too little open ground in ${esc(S.RANGE)} to measure snow.`;
  const rows = bandRows(r).filter(x => x.f != null);
  let tail = '';
  if (r.snowline_m) tail = `, with the snow line about <b>${feet(r.snowline_m)}</b>`;
  else if (rows.length && rows[0].f >= 0.5) tail = `, reaching the lowest ground seen (${feet(rows[0].z)})`;
  else if (rows.length && rows[rows.length - 1].f < 0.5) tail = `, and still mostly bare at ${feet(rows[rows.length - 1].z + S.RS.band_m)}`;
  else if (!rows.length) tail = ' (too little clear ground to place a snow line)';
  return `On ${when}, snow covered <b>${Math.round(open)}%</b> of the open ground the satellite saw in ${esc(S.RANGE)}${tail}.`;
}

// ── Card: snow by elevation ──
function snowCard(r, el) {
  if (!r || !r.clear_px) { el.innerHTML = '<p class="muted">The satellite has not seen this range clearly yet this season.</p>'; return; }
  const rows = bandRows(r).filter(x => x.co + x.fc > 0).reverse();   // highest band on top
  const W = width(el), RH = 20, BH = 14, L = 54, PR = 44, bw = W - L - PR;
  const H = rows.length * RH + 6;
  let bars = '';
  rows.forEach((x, i) => {
    const y = 3 + i * RH;
    if (x.z % 300 === 0) bars += `<text x="${L - 6}" y="${y + 12}" text-anchor="end">${(Math.round(toFt(x.z) / 100) * 100).toLocaleString('en-US')}</text>`;
    bars += `<rect x="${L}" y="${y}" width="${bw}" height="${BH}" rx="3" fill="rgba(139,189,217,.12)"/>`;
    if (x.f == null) return;
    bars += `<rect x="${L}" y="${y}" width="${(bw * x.f).toFixed(1)}" height="${BH}" rx="3" fill="#64d2ff"/>`;
    const fw = x.fc >= S.RS.min_band_px ? x.fs / x.fc : null;
    if (fw != null) bars += `<circle cx="${(L + bw * fw).toFixed(1)}" cy="${y + BH / 2}" r="3.5" fill="#69f0ae" stroke="#0f1a2e" stroke-width="1"/>`;
    bars += `<text x="${W - 2}" y="${y + 12}" text-anchor="end">${Math.round(100 * x.f)}%</text>`;
  });
  let line = '';
  if (r.snowline_m) {
    const idx = rows.findIndex(x => x.z <= r.snowline_m && r.snowline_m < x.z + S.RS.band_m);
    if (idx >= 0) {
      const frac = (r.snowline_m - rows[idx].z) / S.RS.band_m, y = 3 + idx * RH + (1 - frac) * BH;
      line = `<line x1="${L - 2}" x2="${W - PR + 4}" y1="${y}" y2="${y}" stroke="#dbe6f0" stroke-width="1.3" stroke-dasharray="4 3"/>`;
    }
  }
  const svg = H > 6 ? `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Share of open ground with snow, by elevation">${bars}${line}</svg>` : '';
  const aspects = COMPASS.filter(k => r.by_aspect[k] != null).map(k => `<li><span>${ASPECT_NAME[k][0].toUpperCase() + ASPECT_NAME[k].slice(1)}</span><b>${feet(r.by_aspect[k])}</b></li>`).join('');
  const prev = Object.keys(S.RS.dates).sort().filter(d => d < S.DAY && (S.RS.dates[d][S.RANGE]?.seen_pct || 0) >= 25).pop();
  let change = '';
  if (prev) {
    const p = S.RS.dates[prev][S.RANGE], a = pct(r.open_snow_px, r.open_clear_px), b = pct(p.open_snow_px, p.open_clear_px);
    if (a != null && b != null) {
      const d = a - b;
      change = `<p class="lead-line">Since ${fmtDay(prev)}, snow on open ground ${d >= 0 ? 'rose' : 'fell'} <b class="${d >= 0 ? 'up' : 'down'}">${Math.abs(d).toFixed(0)} points</b>`
        + (p.snowline_m && r.snowline_m ? `, and the snow line moved ${r.snowline_m <= p.snowline_m ? 'down' : 'up'} ${Math.abs(Math.round(toFt(r.snowline_m - p.snowline_m))).toLocaleString('en-US')} ft` : '')
        + '.</p><p class="src">The two passes may not have seen the same parts of the range.</p>';
    }
  }
  const minBand = (S.RS.min_band_px * S.RS.pixel_m2 / 1e6).toFixed(1), minCell = (S.RS.min_cell_px * S.RS.pixel_m2 / 1e6).toFixed(2);
  el.innerHTML = `<p class="src">Each bar is one 100 m band of elevation, top to bottom. Bar = share of open ground (not under trees) with snow. `
    + `<span class="dot" style="background:#69f0ae"></span>forest, where trees hide the snow, reads low. A dashed line marks the snow line, when there is one.</p>`
    + svg
    + `${change}`
    + `<p class="sub-head">Snow line by slope direction</p>`
    + (aspects ? `<ul class="aspects">${aspects}</ul>` : '<p class="muted small">Not enough clear ground on any slope direction.</p>')
    + `<p class="src">Satellite pass ${fmtDay(S.DAY)}, from ${link(SRC.sentinel, 'Sentinel-2 (ESA)')}. A band counts with at least ${minBand} km² of clear ground, a direction with ${minCell} km². Lower snow line = snow reaches lower on that slope.</p>`;
}

// ── Card: snow depth at snow stations ──
function depthCard(el) {
  const rows = depthRowsFor(S.RANGE);
  if (!rows.length) { el.innerHTML = '<p class="muted">No snow stations in or near this range.</p>'; return; }
  const sn = rows.filter(r => r.src === 'SNOTEL' && r.depth != null).sort((a, b) => b.depth - a.depth);
  const deep = sn[0];
  const body = rows.map(r => {
    const of = r.med != null && r.med >= 1 && r.depth != null ? Math.round(100 * r.depth / r.med) : null;
    const cls = r.d7 > 0 ? 'up' : r.d7 < 0 ? 'down' : 'muted';
    return `<li><div><b>${esc(clean(r.name))}</b>${r.src === 'Mesonet' ? '<span class="tag">Mesonet</span>' : ''}${edgeTag(r.w)}<div class="muted small">${ftText(r.elev)}</div></div>`
      + `<div class="val"><b>${r.depth == null ? '–' : inch(r.depth)}</b>`
      + `<span class="small ${cls}">${r.d7 == null ? 'no 7-day figure' : signed(r.d7) + ' in 7 days'}</span>`
      + `${of != null ? `<span class="small muted">${of}% of usual</span>` : ''}</div></li>`;
  }).join('');
  const season = seasonOf(S.DAY || today());
  const stations = snotelIn(S.RANGE);
  const hist = new Map(), medSum = {}, medN = {};
  for (const s of stations) {
    for (const h of s.history || []) if (h.depth_in != null) { const a = hist.get(h.date) || [0, 0]; a[0] += h.depth_in; a[1]++; hist.set(h.date, a); }
    for (const [md, v] of Object.entries(S.NORMALS?.normals?.[s.id] || {})) if (v?.median != null) { medSum[md] = (medSum[md] || 0) + v.median; medN[md] = (medN[md] || 0) + 1; }
  }
  const history = [...hist].sort(([a], [b]) => a < b ? -1 : 1).map(([date, [t, n]]) => ({ date, depth_in: t / n }));
  const median = Object.fromEntries(Object.keys(medSum).map(md => [md, { median: medSum[md] / medN[md] }]));
  const yrs = S.NORMALS?.years || [];
  el.innerHTML = `${deep ? `<p class="lead-line">Deepest: <b>${inch(deep.depth)}</b> at ${esc(clean(deep.name))} (${ftText(deep.elev)}).</p>` : ''}`
    + depthChart(history, season, { median, day: S.DAY, width: width(el), height: 170, label: 'Average snow depth at snow stations in this range, this season' })
    + `<ul class="list">${body}</ul>`
    + `<p class="src">Readings for ${fmtDay(rows.map(r => r.date).sort().pop())}. Chart: average of the snow stations in this range. Usual = the ${yrs.length ? `${yrs[0]}–${yrs.at(-1)}` : 'past 20 years'} median for the same day at each station. `
    + `Stations: ${link(SRC.nrcs, 'NRCS SNOTEL')} and ${link(SRC.mesonet, 'Montana Mesonet')}. Click the map to find a station.</p>`;
}

// ── Card: wind ──
function windCard(el) {
  const rows = (S.WIND?.stations || []).filter(s => s.obs?.length).map(s => ({ s, w: where(s, S.RANGE) })).filter(x => x.w)
    .map(({ s, w }) => ({ s, w, a: wind.summary(s, 48), wk: wind.summary(s, 168) })).filter(x => x.a?.gust)
    .sort((p, q) => q.s.elevation_ft - p.s.elevation_ft);
  if (!rows.length) { el.innerHTML = '<p class="muted">No wind stations report in or near this range.</p>'; return; }
  const top = rows.slice().sort((p, q) => q.a.gust.mph - p.a.gust.mph)[0];
  const ridge = rows.filter(r => r.s.elevation_ft >= 7000);
  let ridgeFrom = null;
  if (ridge.length >= 2) {
    let x = 0, y = 0;
    for (const r of ridge) for (const o of r.a.rows) if (o[3] != null) { const sp = o[1] ?? 0; x += sp * Math.sin(o[3] * Math.PI / 180); y += sp * Math.cos(o[3] * Math.PI / 180); }
    if (x || y) ridgeFrom = wind.from(Math.atan2(x, y) * 180 / Math.PI);
  }
  const list = rows.map(({ s, w, a, wk }) => {
    const l = a.last, src = (s.source || 'Mesonet').replace('Montana ', '').replace('NRCS ', '');
    const arrow = l[3] == null ? '' : `<svg class="arrow" viewBox="-6 -6 12 12" aria-hidden="true"><path d="M0,-5 L4,3 L0,1 L-4,3 Z" fill="${wind.colorOf(l[1] ?? 0)}" transform="rotate(${l[3] + 180})"/></svg>`;
    return `<li><div><b>${esc(clean(s.name))}</b><span class="tag">${esc(src)}</span>${edgeTag(w)}<div class="muted small">${ftText(s.elevation_ft)}</div></div>`
      + `<div class="val"><b>${Math.round(a.gust.mph)} mph</b><span class="small muted">gust, last 48 h</span>`
      + `<span class="small muted">${arrow}now ${l[1] == null ? '–' : Math.round(l[1])} mph${wk?.gust ? `, 7-day gust ${Math.round(wk.gust.mph)}` : ''}</span></div></li>`;
  }).join('');
  el.innerHTML = `<p class="lead-line">Strongest gust in the last 48 hours: <b><span class="dot" style="background:${wind.colorOf(top.a.gust.mph)}"></span>${Math.round(top.a.gust.mph)} mph</b> at ${esc(clean(top.s.name))} (${ftText(top.s.elevation_ft)}), ${wind.fmtHour(top.a.gust.t)}.`
    + (ridgeFrom ? ` Stations above 7,000 ft have blown mostly from the <b>${ridgeFrom}</b>.` : '') + '</p>'
    + `<ul class="list">${list}</ul>`
    + `<p class="src">Hourly readings from ${link(SRC.mesonet, 'Montana Mesonet')}, ${link(SRC.nrcs, 'NRCS snow stations')} and the National Weather Service. Gust = the highest gust in each hour (or the speed where no gust is reported). Arrows point downwind. `
    + `Sensors sit at different heights and exposures, so a ridge and a valley station are not directly comparable. Updated ${fmtStamp(S.WIND?.generated)}.</p>`;
}

// ── Card: how far to trust this ──
function trustCard(r, el) {
  const ids = new Set(snotelIn(S.RANGE).map(s => s.id));
  const VERDICT = { snow_agree: ['agrees: snow', 'ok'], bare_agree: ['agrees: bare', 'ok'], miss: ['missed snow', 'no'], false_snow: ['snow where bare', 'no'], cloud: ['cloud', 'muted'], skipped: ['too shallow to judge', 'muted'] };
  const CLASS = { snow: 'snow', ground: 'bare', cloud: 'cloud' };
  const day = S.AGREE?.dates?.[S.DAY];
  const checks = (day?.stations || []).filter(x => ids.has(x[0]));
  let season = { n: 0, ok: 0 };
  for (const [d, v] of Object.entries(S.AGREE?.dates || {})) {
    if (d < S.RS.season_start) continue;
    for (const x of v.stations || []) if (ids.has(x[0]) && /agree|miss|false/.test(x[4])) { season.n++; if (x[4].endsWith('agree')) season.ok++; }
  }
  let all = { n: 0, ok: 0 };
  for (const v of Object.values(S.AGREE?.dates || {})) { all.n += v.evaluated || 0; all.ok += v.agree || 0; }
  let cov = '';
  if (r && r.all_px) {
    cov = `On this pass the satellite photographed <b>${Math.round(100 * r.imaged_px / r.all_px)}%</b> of the range, saw <b>${Math.round(r.seen_pct)}%</b> of it clearly, and cloud covered <b>${Math.round(r.cloud_pct)}%</b>.`
      + (r.imaged_px < 0.6 * r.all_px ? ' The pass missed part of the range, so these numbers describe only the part it photographed.' : '')
      + (r.seen_pct < MIN_SEEN ? ' Less than half the range was seen clearly, so treat the snow numbers as partial.' : '');
  }
  const table = checks.length ? `<table class="agree">${checks.map(x => {
    const [lab, cls] = VERDICT[x[4]] || [x[4], 'muted'];
    return `<tr><td>${esc(x[1])}</td><td class="n">${x[2] == null ? '–' : x[2] + '″'}</td><td class="muted">${CLASS[x[3]] || x[3] || '–'}</td><td class="${cls}">${lab}</td></tr>`;
  }).join('')}</table>` : '';
  el.innerHTML = `<p class="lead-line">${cov || 'No clear pass for this range yet, so there is nothing to check.'}</p>`
    + (S.DAY && checks.length ? `<p class="small" style="margin-top:6px">On ${fmtDay(S.DAY)} the snow map is checked against the ${checks.length} snow station${checks.length === 1 ? '' : 's'} in or near this range:</p>${table}` : (S.DAY ? '<p class="small muted">No station check for this pass in this range.</p>' : ''))
    + `<p class="small">This season, at this range's stations, <b>${season.n ? `${season.ok} of ${season.n}` : 'no'}</b> judged readings agree${season.n ? ` (${Math.round(100 * season.ok / season.n)}%)` : ''}.</p>`
    + `<p class="small">Across all passes so far, the map agreed with <b>${all.ok}</b> of <b>${all.n}</b> station readings${all.n ? ` (${Math.round(100 * all.ok / all.n)}%)` : ''}.</p>`
    + `<p class="src">A station counts as snow at ${S.AGREE?.method?.snow_depth_in ?? 2}″ of depth or more. Depth of 1″ is not judged, and neither is cloud. A station is one point: a miss can be a real miss, a drift or a shaded clearing. `
    + `Built: satellite ${fmtStamp(S.RS.generated)}, snow stations ${fmtStamp(S.SNOTEL?.generated_at)}, Mesonet ${fmtStamp(S.MESONET?.generated)}, wind ${fmtStamp(S.WIND?.generated)}. `
    + `${link(SRC.sentinel, 'Sentinel-2 (ESA)')}, ${link(SRC.nrcs, 'NRCS snow stations')}. <a href="/snow/methods.html">How the map is made</a>.</p>`;
}

// ── Map: the zone, its pass, and its stations ──
function ensureMap() {
  if (map) return;
  map = createMap('map', {});
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  snowLayer = new ImageLayer(map, 'snow', { smooth: false, recolor: snowColors, opacity: 0.9, before: 'shade' });
  photoLayer = new ImageLayer(map, 'photo', { before: 'shade' });
  mapReady = ready(map).then(addMapLayers);
}
function addMapLayers() {
  map.addSource('outside', { type: 'geojson', data: EMPTY });
  map.addLayer({ id: 'outside', type: 'fill', source: 'outside', paint: { 'fill-color': '#f6f5f1', 'fill-opacity': 0.6 } });
  map.addSource('zones', { type: 'geojson', data: S.ZONES });
  map.addLayer({ id: 'zones-other', type: 'line', source: 'zones', paint: { 'line-color': '#55616d', 'line-width': 1.2, 'line-dasharray': [2, 2] } });
  map.addLayer({ id: 'zone-line', type: 'line', source: 'zones', filter: ['==', ['get', 'name'], ''], paint: { 'line-color': '#1b2530', 'line-width': 2.5 } });
  map.addLayer({ id: 'zones-label', type: 'symbol', source: 'zones', filter: ['!=', ['get', 'name'], ''],
    layout: { 'text-field': ['get', 'name'], 'text-size': 12, 'text-font': ['Noto Sans Regular'] },
    paint: { 'text-color': '#414b56', 'text-halo-color': 'rgba(255,255,255,.92)', 'text-halo-width': 1.6 } });
  map.addSource('stations', { type: 'geojson', data: EMPTY });
  map.addLayer({ id: 'st-dot', type: 'circle', source: 'stations', paint: { 'circle-radius': 6, 'circle-color': '#1673d1', 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 } });
  map.addLayer({ id: 'st-label', type: 'symbol', source: 'stations', layout: { 'text-field': ['get', 'label'], 'text-size': 12, 'text-offset': [0, -0.9], 'text-anchor': 'bottom', 'text-font': ['Noto Sans Bold'] },
    paint: { 'text-color': '#1b2530', 'text-halo-color': 'rgba(255,255,255,.95)', 'text-halo-width': 1.8 } });
  // Tap outside the range to open the range next door.
  map.on('click', 'outside', e => {
    const hit = S.ZONES.features.find(f => outerRings(f.geometry).some(r => inside([e.lngLat.lng, e.lngLat.lat], { type: 'Polygon', coordinates: [r] })));
    if (hit && S.names.includes(hit.properties.name)) location.hash = `range=${encodeURIComponent(hit.properties.name)}`;
  });
}
function drawZone(name) {
  const f = zoneFeat(name), box = zoneBox(name);
  if (!f || !box) return;
  map.getSource('outside').setData({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[-125, 40], [-100, 40], [-100, 50], [-125, 50], [-125, 40]], ...outerRings(f.geometry)] } });
  map.setFilter('zone-line', ['==', ['get', 'name'], name]);
  map.setFilter('zones-label', ['!=', ['get', 'name'], name]);
  map.fitBounds([[box.west, box.south], [box.east, box.north]], { padding: 28, duration: 0, maxZoom: 11.5 });
}
function setStationDots() {
  const features = depthRowsFor(S.RANGE).filter(r => r.src === 'SNOTEL' && r.lon != null).map(r => ({ type: 'Feature',
    geometry: { type: 'Point', coordinates: [r.lon, r.lat] }, properties: { label: r.depth == null ? '' : inch(r.depth) } }));
  map.getSource('stations')?.setData({ type: 'FeatureCollection', features });
}
async function showMap(day, fit) {
  ensureMap();
  const mine = ++mapTurn;
  await mapReady;
  if (fit) drawZone(S.RANGE);
  setStationDots();
  const note = $('map-note');
  note.hidden = true;
  const meta = day ? await mapMeta(day) : null;
  if (mine !== mapTurn) return;
  const files = meta ? layersFor(meta) : { snow: [], photo: [] };
  const zb = zoneBox(S.RANGE);
  $('show-photo').disabled = !files.photo.length;
  const photo = wantPhoto && files.photo.length > 0;
  map.setPaintProperty('shade', 'raster-opacity', photo ? 0 : 0.75);   // the photo has its own shadows
  // Only the tiles that touch this range: each one is cropped while it is painted.
  const want = (photo ? files.photo : files.snow).filter(i => zb && overlap(i.bounds, zb));
  const [on, off] = photo ? [photoLayer, snowLayer] : [snowLayer, photoLayer];
  off.show(null);
  await on.show(want);
  if (mine !== mapTurn) return;
  const msg = !day ? 'There is no clear satellite pass for this range yet.' : !meta ? 'The satellite map for this day is not available.'
    : !want.length ? 'This pass did not photograph this range.' : on.failed ? 'Some of the map did not load. Pick the pass again to retry.' : '';
  note.textContent = msg;
  note.hidden = !msg;
}
function setPhoto(on) {
  wantPhoto = on;
  $('show-snow').setAttribute('aria-pressed', String(!on));
  $('show-photo').setAttribute('aria-pressed', String(on));
  if (S.RANGE) showMap(S.DAY, false);
}

// ── Page: one range at a time ──
function setHash() {
  history.replaceState(null, '', `#range=${encodeURIComponent(S.RANGE)}${S.DAY ? '&date=' + S.DAY : ''}`);
}
function renderTitle() {
  const f = zoneFeat(S.RANGE);
  $('title').textContent = S.RANGE;
  document.title = `${S.RANGE} · Snowline`;
  $('forecast').innerHTML = f?.properties.link ? `<a href="${esc(f.properties.link)}" target="_blank" rel="noopener">Avalanche forecast for this zone</a> · Not an avalanche forecast.` : 'Not an avalanche forecast.';
}
function renderAll() {
  const r = S.DAY ? S.RS.dates[S.DAY]?.[S.RANGE] || null : null;
  $('summary').innerHTML = summaryText(r);
  snowCard(r, $('snow-body'));
  depthCard($('depth-body'));
  windCard($('wind-body'));
  trustCard(r, $('trust-body'));
}
function showRange(name, want) {
  const newZone = S.RANGE !== name;
  S.RANGE = name;
  const ps = passesFor(name);
  S.DAY = ps.includes(want) ? want : defaultPass(name);
  $('range').value = name;
  $('overview').hidden = true;
  $('intro').hidden = true;
  $('detail').hidden = false;
  $('day').innerHTML = ps.map(d => `<option value="${d}">${fmtDay(d)} · saw ${Math.round(S.RS.dates[d][name].seen_pct)}% of the range</option>`).join('')
    || '<option value="">No clear passes yet this season</option>';
  $('day').disabled = !ps.length;
  if (S.DAY) $('day').value = S.DAY;
  setHash();
  renderTitle();
  renderAll();
  ensureMap();
  map.resize();
  showMap(S.DAY, newZone);
}
function showOverview() {
  S.RANGE = null; S.DAY = null;
  $('detail').hidden = true;
  $('overview').hidden = false;
  $('intro').hidden = false;
  $('range').value = '';
  $('title').textContent = 'Mountain ranges';
  document.title = 'Mountain ranges · Snowline';
  renderOverview();
}
function route() {
  const h = new URLSearchParams(location.hash.slice(1)), name = h.get('range');
  if (S.names.includes(name)) showRange(name, h.get('date'));
  else showOverview();
}

async function start() {
  const [rs, zones, normals, snotel, mesonet, agree, wnd] = await Promise.all([
    data('/snow/data/range_stats.json'), data('/snow/data/gnfac_zones.geojson'), data('/snow/data/snotel_normals.json'),
    data('/snow/data/snotel_season.json'), data('/snow/data/mesonet_snow.json'), data('/snow/data/snotel_agreement.json'),
    data('/snow/api/wind/stations_7d.json')]);
  if (!rs?.dates || !zones?.features) {
    $('title').textContent = 'Mountain ranges';
    $('intro').textContent = 'The range data could not be loaded. Try again in a minute.';
    $('overview').hidden = false;
    return;
  }
  Object.assign(S, { RS: rs, ZONES: zones, NORMALS: normals, SNOTEL: snotel, MESONET: mesonet, AGREE: agree, WIND: wnd });
  S.names = rs.ranges.filter(n => zones.features.some(f => f.properties.name === n));
  $('range').innerHTML = '<option value="">All ranges</option>' + S.names.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
  $('range').onchange = e => { location.hash = e.target.value ? `range=${encodeURIComponent(e.target.value)}` : ''; };
  $('day').onchange = e => { S.DAY = e.target.value; setHash(); renderAll(); showMap(S.DAY, false); };
  $('show-snow').onclick = () => setPhoto(false);
  $('show-photo').onclick = () => setPhoto(true);
  window.addEventListener('hashchange', route);
  route();
  // Charts are drawn at the width they are shown, so the 12 px labels stay 12 px.
  new ResizeObserver(() => {
    const w = $('detail').clientWidth;
    if (w && w !== lastWidth) { lastWidth = w; if (S.RANGE) renderAll(); }
  }).observe($('detail'));
}

start().catch(e => { $('intro').textContent = 'Could not load the range data: ' + e.message; $('overview').hidden = false; console.error(e); });
