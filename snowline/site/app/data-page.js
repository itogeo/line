// About pages. methods.html: this season's SNOTEL check. metadata.html: ground stations,
// satellite passes, snow history by season. Every number comes from a file read at load time.
import { data, snotelSeason } from './snow.js';
import { today, seasonOf, seasonMonths, daysBetween, fmtShort, fmtDay, fmtFull } from './dates.js';
import { depthChart } from './charts.js';

const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SNOTEL_URL = 'https://wcc.sc.egov.usda.gov/nwcc/';
const MEDIAN_MIN_IN = 3;  // below this, a percent of median means little (AGENTS.md: "% of normal")

const fail = (el, msg) => { if (el) el.innerHTML = `<p class="muted">${msg}</p>`; };

// ── methods.html: this season's agreement with SNOTEL ─────────────────────────
async function agreement() {
  const box = $('agreement');
  if (!box) return;
  const d = await data('/snow/data/snotel_agreement.json');
  if (!d?.dates) return fail(box, 'The station check is not available right now. Try again in a few minutes.');
  const s = seasonOf(today());
  const rows = Object.entries(d.dates)
    .filter(([dt, v]) => dt >= s.start && dt <= s.end && v.evaluated > 0)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  if (!rows.length) return fail(box, `No station checks yet for the ${s.label} season.`);
  const sum = (list, f) => list.reduce((t, [, v]) => t + (f(v) || 0), 0);
  const ev = sum(rows, v => v.evaluated), ag = sum(rows, v => v.agree);
  const miss = sum(rows, v => v.miss), fs = sum(rows, v => v.false_snow);
  const lat = rows.filter(([, v]) => v.latest?.evaluated > 0);
  const le = sum(lat, v => v.latest.evaluated), la = sum(lat, v => v.latest.agree);
  const pct = Math.round(ag / ev * 100);
  const recent = rows.slice(-8).reverse();
  const asOf = (d.generated || '').slice(0, 10);

  box.innerHTML = `
    <p><span class="big">${pct}%</span></p>
    <p>${ag.toLocaleString('en-US')} of ${ev.toLocaleString('en-US')} station checks agreed with the map this season (${s.label}), on ${rows.length} days. Each pass is counted on its own. In ${miss} checks the map missed snow, and in ${fs} it showed snow on bare ground.</p>
    ${le ? `<p class="muted small">With <strong>See past the clouds</strong>, the latest view agrees on ${Math.round(la / le * 100)}% of ${le.toLocaleString('en-US')} checks. It can check more stations because it sees more of the area.</p>` : ''}
    <div class="table-wrap"><table class="stack">
      <thead><tr><th scope="col">Date</th><th scope="col" class="n">Stations</th><th scope="col" class="n">Agree</th><th scope="col" class="n">Missed</th><th scope="col" class="n">False snow</th></tr></thead>
      <tbody>${recent.map(([dt, v]) => `<tr>
        <td data-label="Date"><a href="/snow/#date=${dt}">${fmtDay(dt)}</a></td>
        <td class="n" data-label="Stations">${v.evaluated}</td>
        <td class="n" data-label="Agree">${v.pct}%</td>
        <td class="n" data-label="Missed">${v.miss}</td>
        <td class="n wide" data-label="False snow">${v.false_snow}</td></tr>`).join('')}</tbody>
    </table></div>
    <p class="src">Source: <a href="/snow/data/snotel_agreement.json">snotel_agreement.json</a>, made ${asOf ? fmtFull(asOf) : 'on the last run'}. Ground depth: <a href="${SNOTEL_URL}" target="_blank" rel="noopener">NRCS SNOTEL</a>. Checks count a station as snow at 2 in or more, and bare at 0.</p>`;
}

// ── metadata.html: ground stations ────────────────────────────────────────────
const ST = { rows: [], sort: { key: 'elev', dir: -1 }, season: null, normals: null, open: new Set() };

function stationRow(s) {
  const last = [...(s.history || [])].reverse().find(h => h.depth_in != null && h.date <= today());
  const med = last ? ST.normals?.normals?.[s.id]?.[last.date.slice(5)]?.median : null;
  return {
    id: s.id, name: s.name, elev: s.elevation_ft ?? null,
    depth: last ? last.depth_in : null, asOf: last?.date ?? null,
    swe: last?.swe_in ?? null, median: med ?? null,
    pct: last && med != null && med >= MEDIAN_MIN_IN ? Math.round(last.depth_in / med * 100) : null,
    history: s.history || [],
  };
}

const sortVal = (r, k) => r[k];  // keys: name, elev, depth, median, pct, swe

function renderStations() {
  const body = $('station-rows');
  const q = ($('station-find')?.value || '').trim().toLowerCase();
  const { key, dir } = ST.sort;
  let rows = ST.rows.filter(r => !q || r.name.toLowerCase().includes(q));
  rows.sort((a, b) => {
    const x = sortVal(a, key), y = sortVal(b, key);
    if (x == null && y == null) return a.name.localeCompare(b.name);
    if (x == null) return 1;
    if (y == null) return -1;
    return key === 'name' ? dir * x.localeCompare(y) : dir * (x - y);
  });
  $('stations-status').textContent = `${rows.length} of ${ST.rows.length} stations${q ? ' match' : ''}. Tap a station to see its season.`;
  document.querySelectorAll('#station-table th').forEach(th => {
    const b = th.querySelector('[data-sort]');
    if (!b) return;
    if (b.dataset.sort === key) th.setAttribute('aria-sort', dir > 0 ? 'ascending' : 'descending'); else th.removeAttribute('aria-sort');
  });
  if (!rows.length) { body.innerHTML = `<tr><td colspan="6" class="muted">No station matches “${esc(q)}”.</td></tr>`; return; }
  const f = (v, suffix = '') => (v == null ? '—' : `${Math.round(v * 10) / 10}${suffix}`);
  body.innerHTML = rows.map(r => `
    <tr>
      <td class="nolabel"><button type="button" class="station-btn" aria-expanded="${ST.open.has(r.id)}" aria-controls="ch-${esc(r.id.replace(/[^A-Za-z0-9]/g, ''))}" data-id="${esc(r.id)}">${esc(r.name)}</button>
        <span class="sub">${r.elev != null ? Math.round(r.elev).toLocaleString('en-US') + ' ft, ' : ''}site ${esc(r.id.split(':')[0])}</span></td>
      <td class="n wide" data-label="Elevation">${r.elev != null ? Math.round(r.elev).toLocaleString('en-US') + ' ft' : '—'}</td>
      <td class="n" data-label="Depth"><span>${r.depth != null ? f(r.depth, ' in') : '—'}${r.asOf ? `<span class="sub">${fmtDay(r.asOf)}</span>` : ''}</span></td>
      <td class="n wide" data-label="Median">${f(r.median, ' in')}</td>
      <td class="n" data-label="% of median">${r.pct != null ? r.pct + '%' : '—'}</td>
      <td class="n wide" data-label="Water">${f(r.swe, ' in')}</td>
    </tr>
    <tr class="chart-row" id="ch-${esc(r.id.replace(/[^A-Za-z0-9]/g, ''))}" ${ST.open.has(r.id) ? '' : 'hidden'}>
      <td colspan="6"><div class="chart-box" data-id="${esc(r.id)}"></div></td>
    </tr>`).join('');
  body.querySelectorAll('.chart-box').forEach(drawStation);
}

function drawStation(box) {
  const id = box.dataset.id;
  if (!ST.open.has(id)) return;
  const r = ST.rows.find(x => x.id === id);
  if (!r) return;
  const width = Math.max(200, Math.round(box.clientWidth || 320));
  box.innerHTML = depthChart(r.history, ST.season, {
    median: ST.normals?.normals?.[id] || null, day: today(), width, height: width < 400 ? 170 : 200,
    label: `Snow depth this season at ${r.name}`,
  }) + `<p class="src">${esc(r.name)} this season, from NRCS SNOTEL. Dashed line: the median depth for each day, from 2005 to 2025.</p>`;
}

async function stations() {
  const body = $('station-rows');
  if (!body) return;
  ST.season = seasonOf(today());
  const [season, normals] = await Promise.all([
    snotelSeason(ST.season.year, ST.season.year),
    data('/snow/data/snotel_normals.json'),
  ]);
  ST.normals = normals;
  const list = (season?.stations || []).filter(s => s.id && s.id.endsWith(':SNTL'));
  if (!list.length) {
    body.innerHTML = '<tr><td colspan="6" class="muted">Station readings are not available right now. Try again in a few minutes.</td></tr>';
    $('stations-status').textContent = '';
    return;
  }
  ST.rows = list.map(stationRow);
  const asOf = ST.rows.map(r => r.asOf).filter(Boolean).sort().pop();
  $('stations-src').innerHTML = `Source: <a href="${SNOTEL_URL}" target="_blank" rel="noopener">NRCS SNOTEL</a>, readings in <a href="/snow/data/snotel_season.json">the season file</a>${asOf ? `, latest reading ${fmtFull(asOf)}` : ''}. Medians: <a href="/snow/data/snotel_normals.json">snotel_normals.json</a>, 2005 to 2025. "% of median" is shown when the median is at least ${MEDIAN_MIN_IN} in.`;
  renderStations();
}

function bindStations() {
  const table = $('station-table');
  if (!table) return;
  table.addEventListener('click', e => {
    const s = e.target.closest('[data-sort]');
    if (s) {
      const k = s.dataset.sort;
      ST.sort = ST.sort.key === k ? { key: k, dir: -ST.sort.dir } : { key: k, dir: k === 'name' ? 1 : -1 };
      return renderStations();
    }
    const b = e.target.closest('.station-btn');
    if (b) {
      const id = b.dataset.id;
      if (ST.open.has(id)) ST.open.delete(id); else ST.open.add(id);
      const open = ST.open.has(id);
      b.setAttribute('aria-expanded', String(open));
      const row = b.closest('tr').nextElementSibling;
      row.hidden = !open;
      if (open) drawStation(row.querySelector('.chart-box'));
    }
  });
  $('station-find').addEventListener('input', renderStations);
}

// ── metadata.html: satellite passes this season ───────────────────────────────
const PASS = { rows: [], mapped: new Set(), show: 20 };

function renderPasses() {
  const body = $('pass-rows');
  const shown = PASS.rows.slice(0, PASS.show);
  body.innerHTML = shown.map(r => {
    const seen = r.aoi_cover_pct ?? r.s2aoi;
    const cloud = r.s2cc;
    return `<tr>
      <td class="nolabel"><span>${fmtDay(r.dt)}${r.why ? `<span class="sub">${esc(r.why)}</span>` : ''}</span></td>
      <td class="n" data-label="Seen">${seen != null ? Math.round(seen) + '%' : '—'}</td>
      <td class="n wide" data-label="Cloud">${cloud != null ? Math.round(cloud) + '%' : '—'}</td>
      <td class="n" data-label="Map">${PASS.mapped.has(r.dt) ? `<a href="/snow/#date=${r.dt}">Open this day</a>` : '<span class="muted">No map</span>'}</td>
    </tr>`;
  }).join('') || '<tr><td colspan="4" class="muted">No passes yet this season.</td></tr>';
  const more = $('passes-more');
  const left = PASS.rows.length - shown.length;
  more.hidden = left <= 0;
  more.textContent = `Show ${left} earlier ${left === 1 ? 'day' : 'days'}`;
}

async function passes() {
  const body = $('pass-rows');
  if (!body) return;
  const [sa, dates] = await Promise.all([data('/snow/data/sat_availability.json'), data('/snow/data_10m/dates.json')]);
  PASS.mapped = new Set(dates?.dates || []);
  if (!sa?.rows) {
    body.innerHTML = '<tr><td colspan="4" class="muted">Pass list is not available right now. Try again in a few minutes.</td></tr>';
    return;
  }
  const s = seasonOf(today()), t = today();
  PASS.rows = sa.rows.filter(r => r.dt >= s.start && r.dt <= t).sort((a, b) => (a.dt < b.dt ? 1 : -1));
  renderPasses();
  $('passes-more').onclick = () => { PASS.show = PASS.rows.length; renderPasses(); };
  $('passes-src').innerHTML = `Source: <a href="/snow/data/sat_availability.json">sat_availability.json</a>, Copernicus Sentinel-2 via <a href="https://research.taylorgeospatial.org/s2-stac-geoparquet/" target="_blank" rel="noopener">s2-stac-geoparquet</a>. "Seen" is the share of the Snowline area under the pass. Maps are listed in <a href="/snow/data_10m/dates.json">dates.json</a>.`;
}

// ── metadata.html: snow history by season ─────────────────────────────────────
const SPAN = 273; // Oct 1 to Jun 30

function seasonBins(tiles) {
  const bins = {};
  for (const rows of Object.values(tiles)) {
    for (const [date, snow] of rows) {
      const m = +date.slice(5, 7);
      if (m >= 7 && m <= 9) continue;
      const s = seasonOf(date);
      const day = daysBetween(s.start, date);
      if (day < 0 || day >= SPAN) continue;
      const w = Math.floor(day / 7);
      ((bins[s.label] ||= {})[w] ||= []).push(snow);
    }
  }
  // A centred three-week window, pooled over scenes, so one cloudy week does not jump the line.
  const out = {};
  for (const [label, weeks] of Object.entries(bins)) {
    out[label] = Object.keys(weeks).map(Number).sort((a, b) => a - b).map(w => {
      const pool = [w - 1, w, w + 1].flatMap(k => weeks[k] || []);
      return { w, v: pool.reduce((a, b) => a + b, 0) / pool.length, n: (weeks[w] || []).length };
    }).filter(p => p.n >= 2);
  }
  return out;
}

let HIST = null;
async function loadHistory() {
  const box = $('history-chart');
  if (!box) return;
  HIST = await data('/snow/data/snow_timeline.json');
  if (!HIST?.tiles) {
    box.innerHTML = '<p class="muted">Snow history is not available right now. Try again in a few minutes.</p>';
    return;
  }
  if (HIST.caveat) { const c = $('history-caveat'); c.hidden = false; c.textContent = 'Why some years are thin: ' + HIST.caveat; }
  $('history-src').innerHTML = `Source: <code>s2:snow_ice_percentage</code> from Copernicus Sentinel-2 Collection 1 Level-2A scene metadata, via <a href="https://research.taylorgeospatial.org/s2-stac-geoparquet/" target="_blank" rel="noopener">s2-stac-geoparquet</a>. <a href="/snow/data/snow_timeline.json">Download snow_timeline.json</a>.`;
  renderHistory();
}

function renderHistory() {
  const box = $('history-chart');
  if (!box || !HIST?.tiles) return;
  const bins = seasonBins(HIST.tiles);
  const cur = seasonOf(today()).label;
  const labels = Object.keys(bins).sort();
  const prev = labels.filter(l => l < cur).pop();
  const W = Math.max(200, Math.min(900, Math.round(box.clientWidth || 320)));
  const H = W < 500 ? 230 : 280;
  const P = { l: 40, r: 12, t: 10, b: 26 };
  const cw = W - P.l - P.r, ch = H - P.t - P.b;
  const x = w => P.l + (w + 0.5) / Math.ceil(SPAN / 7) * cw;
  const y = v => P.t + ch - (v / 100) * ch;
  const path = pts => pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.w).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  const season = seasonOf(today());
  let g = '';
  for (const t of [0, 25, 50, 75, 100]) {
    g += `<line x1="${P.l}" x2="${W - P.r}" y1="${y(t)}" y2="${y(t)}" stroke="var(--line)"/>`;
    g += `<text x="${P.l - 6}" y="${y(t) + 4}" text-anchor="end">${t}%</text>`;
  }
  seasonMonths(season).forEach((m, i) => {
    if (i % 2) return;
    const d = daysBetween(season.start, m);
    g += `<text x="${(P.l + d / SPAN * cw).toFixed(1)}" y="${H - 6}">${fmtShort(m).slice(0, 3)}</text>`;
  });
  for (const l of labels) {
    if (l === cur || l === prev || !bins[l].length) continue;
    g += `<path d="${path(bins[l])}" fill="none" stroke="#a4a9b0" stroke-width="1.2" opacity=".7"/>`;
  }
  if (prev && bins[prev]?.length) g += `<path d="${path(bins[prev])}" fill="none" stroke="var(--ink-2)" stroke-width="1.8" stroke-dasharray="5 4"/>`;
  const curPts = bins[cur] || [];
  if (curPts.length) {
    g += `<path d="${path(curPts)}" fill="none" stroke="var(--snow)" stroke-width="2.6" stroke-linejoin="round"/>`;
    for (const p of curPts) g += `<circle cx="${x(p.w).toFixed(1)}" cy="${y(p.v).toFixed(1)}" r="3" fill="var(--snow)"/>`;
  }
  box.innerHTML = `<svg class="hist" viewBox="0 0 ${W} ${H}" role="img" aria-label="Weekly snow share by season, ${esc(cur)} highlighted">${g}</svg>
    <div class="key"><span><svg width="18" height="8" aria-hidden="true"><path d="M0 4h18" stroke="var(--snow)" stroke-width="2.6"/></svg>${esc(cur)} (this season${curPts.length ? `, ${curPts.length} ${curPts.length === 1 ? 'week' : 'weeks'} so far` : ', no clear weeks yet'})</span>
      ${prev ? `<span><svg width="18" height="8" aria-hidden="true"><path d="M0 4h18" stroke="var(--ink-2)" stroke-width="1.8" stroke-dasharray="5 4"/></svg>${esc(prev)}</span>` : ''}
      <span><svg width="18" height="8" aria-hidden="true"><path d="M0 4h18" stroke="#a4a9b0" stroke-width="1.2"/></svg>Earlier seasons</span></div>`;
}

// ── Shared: old #tab= links land on their section; #anchors inside a closed <details> open it ──
const TABS = { snotel: 'stations', scenes: 'passes', history: 'history' };
function openHash() {
  const raw = location.hash.slice(1);
  const tab = new URLSearchParams(raw).get('tab');
  const id = tab ? TABS[tab] : raw;
  const el = id && document.getElementById(id);
  if (!el) return;
  for (let p = el; p; p = p.parentElement) if (p.tagName === 'DETAILS') p.open = true;
  el.scrollIntoView({ block: 'start' });
}

let resizeT;
window.addEventListener('resize', () => {
  clearTimeout(resizeT);
  resizeT = setTimeout(() => {
    renderHistory();
    document.querySelectorAll('#station-rows .chart-box').forEach(drawStation);
  }, 200);
});

agreement();
bindStations();
stations();
passes();
loadHistory().then(openHash);
window.addEventListener('hashchange', openHash);
