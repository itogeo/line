// Snow by elevation and slope direction, for one pass. The rules (open ground against forest, the 30% tree
// cut-off, which cells count, the lowest band seen) are ported from the old terrain.html.
//
// Memory: terrain_classes.webp is 3600 x 2784 of class codes. It is decoded ONCE at half size with
// nearest-neighbour sampling (class codes are never smoothed) and split into three Uint8 arrays. Each pass is
// painted onto one reused canvas at the same half size, and its snow class is kept in one Uint8 array.
import { createMap, ready } from './basemap.js';
import { ImageLayer, snowColors, paint } from './imagery.js';
import { data, mapMeta, layersFor, feet } from './snow.js';
import { fmtDay } from './dates.js';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];          // aspect 1..8 in the grid (0 = flat)
const ASPECT_NAME = { N: 'North', NE: 'Northeast', E: 'East', SE: 'Southeast', S: 'South', SW: 'Southwest', W: 'West', NW: 'Northwest' };
const RINGS = [[0, 5000], [5000, 6000], [6000, 7000], [7000, 8000], [8000, 9000], [9000, 99999]];   // feet
const ringOfFt = ft => RINGS.findIndex(([lo, hi]) => ft >= lo && ft < hi);
const ringName = ([lo, hi]) => lo === 0 ? `Below ${hi.toLocaleString('en-US')} ft`
  : hi > 20000 ? `Above ${lo.toLocaleString('en-US')} ft` : `${lo.toLocaleString('en-US')}–${hi.toLocaleString('en-US')} ft`;
const toFt = m => m * 3.28084;
const MIN_CELLS = 10;   // clear open grid cells (half size) a band or wedge needs to count
const SNOW = 2, BARE = 1;   // class codes from snowClass()
const sum = a => a.reduce((x, y) => x + y, 0);
const cellKey = (k, r) => k * 10 + r;
const mix = f => { const a = [38, 58, 86], b = [100, 210, 255], t = Math.max(0, Math.min(1, f)); return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join(',')})`; };
const cardWidth = id => Math.max(220, Math.min(560, $(id).clientWidth || 300));

const SEL = { cells: new Set(), range: 0 };    // rose cells (aspect × elevation ring) and one area; empty = all
const selActive = () => SEL.cells.size > 0 || SEL.range > 0;
let TS = null, CM = null, DATE = null, turn = 0, map = null, snowLayer = null, mapReady = null;
let W2 = 0, H2 = 0, N = 0, GRID = null, LON = null, LAT = null, WORK = null;
let BAND = null, ASP = null, PACK = null, RING_OF_BAND = null, CLS = null, T = null, KM2 = 0;
let OVC = null, OVIM = null;

// ── Grid: decode once, at half size, nearest-neighbour ──
async function loadGrid() {
  const W = CM.width, H = CM.height;
  W2 = Math.round(W / 2); H2 = Math.round(H / 2); N = W2 * H2;
  const res = await fetch('/snow/data/terrain_classes.webp');
  if (!res.ok) throw new Error(`terrain classes ${res.status}`);
  const bmp = await createImageBitmap(await res.blob(), { resizeWidth: W2, resizeHeight: H2, resizeQuality: 'pixelated' });
  WORK = document.createElement('canvas');
  WORK.width = W2; WORK.height = H2;
  const ctx = WORK.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const px = ctx.getImageData(0, 0, W2, H2).data;   // R band, G aspect, B zone << 4 | tree cover / 10
  BAND = new Uint8Array(N); ASP = new Uint8Array(N); PACK = new Uint8Array(N);
  for (let i = 0, j = 0; i < N; i++, j += 4) { BAND[i] = px[j]; ASP[i] = px[j + 1]; PACK[i] = px[j + 2]; }
  const [[w, nth], [e], [, sth]] = CM.coordinates;
  const merc = l => Math.log(Math.tan(Math.PI / 4 + l * Math.PI / 360));
  const y0 = merc(nth), y1 = merc(sth);
  LON = Float64Array.from({ length: W2 }, (_, x) => w + (x + 0.5) * (e - w) / W2);
  LAT = Float64Array.from({ length: H2 }, (_, y) => (2 * Math.atan(Math.exp(y0 + (y + 0.5) / H2 * (y1 - y0))) - Math.PI / 2) * 180 / Math.PI);
  GRID = { west: w, east: e, north: nth, south: sth };
  RING_OF_BAND = Uint8Array.from({ length: 30 }, (_, b) => Math.max(0, ringOfFt(toFt(zc(b)))));
  const mid = (nth + sth) / 2;
  KM2 = (e - w) / W2 * 111.32 * Math.cos(mid * Math.PI / 180) * (nth - sth) / H2 * 110.574;
}
/** Centre of elevation band b, in metres. */
const zc = b => CM.band_lo_m + CM.band_m * (b + 0.5);

/** The snow class of every grid cell for one pass: snow, bare ground, cloud, or 0 for no data. */
async function sampleSnow(meta) {
  const files = layersFor(meta).snow;
  const ctx = WORK.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, W2, H2);
  // A part that didn't load is blank, and blank reads as bare ground. No numbers beat wrong ones.
  if (await paint(WORK, files, GRID, { smooth: false })) return null;
  const a = ctx.getImageData(0, 0, W2, H2).data;
  // Cells under a tile: alpha 0 under a tile is bare ground, outside every tile it is no data.
  const cover = new Uint8Array(N);
  for (const f of files) {
    const b = f.bounds, xs = [], ys = [];
    for (let x = 0; x < W2; x++) if (LON[x] >= b.west && LON[x] <= b.east) xs.push(x);
    for (let y = 0; y < H2; y++) if (LAT[y] >= b.south && LAT[y] <= b.north) ys.push(y);
    for (const y of ys) for (const x of xs) cover[y * W2 + x] = 1;
  }
  const cls = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    if (!cover[i]) continue;
    const v = a[i * 4 + 3];
    cls[i] = v === 200 ? SNOW : v === 0 ? BARE : (v === 160 || v === 100) ? 3 : 0;   // 120 and 60: not seen
  }
  return cls;
}

// Open ground (tree cover 30% or less) by band and aspect; forest by band apart. Range filter applies here.
function tally() {
  const t = { snow: Array.from({ length: 30 }, () => new Array(9).fill(0)), clear: Array.from({ length: 30 }, () => new Array(9).fill(0)),
    fsnow: new Array(30).fill(0), fclear: new Array(30).fill(0) };
  for (let i = 0; i < N; i++) {
    const c = CLS[i];
    if (c !== BARE && c !== SNOW) continue;
    if (SEL.range && (PACK[i] >> 4) !== SEL.range) continue;
    const b = BAND[i];
    if (b >= 30) continue;
    if ((PACK[i] & 15) > 3) { t.fclear[b]++; if (c === SNOW) t.fsnow[b]++; continue; }
    t.clear[b][ASP[i]]++;
    if (c === SNOW) t.snow[b][ASP[i]]++;
  }
  return t;
}
function cellFrac(k, r) {   // share of snow for aspect k (1..8) in ring r, or null
  let s = 0, c = 0;
  for (let b = 0; b < 30; b++) if (RING_OF_BAND[b] === r) { s += T.snow[b][k]; c += T.clear[b][k]; }
  return c >= MIN_CELLS ? s / c : null;
}
function inSel(i) {
  if (SEL.range && (PACK[i] >> 4) !== SEL.range) return false;
  if (SEL.cells.size && !SEL.cells.has(cellKey(ASP[i], RING_OF_BAND[BAND[i]]))) return false;
  return true;
}
const dirOn = k => RINGS.every((_, r) => SEL.cells.has(cellKey(k, r)));
const ringOn = r => [0, 1, 2, 3, 4, 5, 6, 7, 8].every(k => SEL.cells.has(cellKey(k, r)));

// ── Lead sentence: the whole area, from the pass's own numbers ──
function renderLead() {
  const t = TS.dates[DATE], el = $('lead'), band = TS.band_m / 2;
  const rows = t.bands_m.map((z, i) => ({ z: z + band, f: sum(t.clear_open[i]) >= TS.min_band_px ? sum(t.snow_open[i]) / sum(t.clear_open[i]) : null })).filter(r => r.f != null);
  if (t.snowline_m) {
    const n = t.by_aspect.N, s = t.by_aspect.S;
    el.innerHTML = `Snow line about <b>${feet(t.snowline_m)}</b> on ${fmtDay(DATE)}.`
      + (n && s ? ` Snow is continuous above ${feet(n)} on north slopes and ${feet(s)} on south slopes.` : '');
  } else if (rows.length && rows[rows.length - 1].f < 0.5) el.innerHTML = `Mostly bare at every elevation the satellite saw on ${fmtDay(DATE)}.`;
  else if (rows.length && rows[0].f >= 0.5) el.innerHTML = `Snow down to the lowest ground seen on ${fmtDay(DATE)} (${feet(rows[0].z - band)}).`;
  else el.textContent = 'Not enough clear ground on this pass to place a snow line.';
}

// ── Profile: share of ground with snow, by elevation ──
function renderProfile() {
  const el = $('profile');
  if (!T) { el.innerHTML = '<p class="small muted">Loading the snow map…</p>'; return; }
  const W = cardWidth('profile'), H = 230, pl = 50, pr = 12, pt = 10, pb = 28, zLo = 3500, zHi = 12500;
  const X = f => pl + f * (W - pl - pr), Y = ft => pt + (1 - (ft - zLo) / (zHi - zLo)) * (H - pt - pb);
  const open = [], forest = [];
  for (let b = 0; b < 30; b++) {
    const c = sum(T.clear[b]), z = toFt(zc(b));
    if (c >= MIN_CELLS) open.push({ z, f: sum(T.snow[b]) / c });
    if (T.fclear[b] >= MIN_CELLS) forest.push({ z, f: T.fsnow[b] / T.fclear[b] });
  }
  const path = rows => rows.map((r, i) => `${i ? 'L' : 'M'}${X(r.f).toFixed(1)},${Y(r.z).toFixed(1)}`).join(' ');
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Share of ground with snow by elevation">`;
  for (let ft = 4000; ft <= 12000; ft += 2000) {
    svg += `<line x1="${pl}" x2="${W - pr}" y1="${Y(ft)}" y2="${Y(ft)}" stroke="rgba(139,189,217,.14)"/>`
      + `<text x="${pl - 6}" y="${Y(ft) + 4}" text-anchor="end">${ft.toLocaleString('en-US')}</text>`;
  }
  for (const f of [0, 0.5, 1]) svg += `<text x="${X(f).toFixed(1)}" y="${H - 6}" text-anchor="${f === 0 ? 'start' : f === 1 ? 'end' : 'middle'}">${f * 100}%</text>`;
  const picked = [...new Set([...SEL.cells].map(x => x % 10))];
  for (const r of picked) {
    const [lo, hi] = RINGS[r];
    svg += `<rect x="${pl}" y="${Y(Math.min(hi, zHi))}" width="${W - pl - pr}" height="${Y(Math.max(lo, zLo)) - Y(Math.min(hi, zHi))}" fill="rgba(176,141,87,0.16)"/>`;
  }
  if (forest.length > 1) svg += `<path d="${path(forest)}" fill="none" stroke="#69f0ae" stroke-width="2" stroke-dasharray="4 3"/>`;
  if (open.length > 1) svg += `<path d="${path(open)}" fill="none" stroke="#64d2ff" stroke-width="2.5" stroke-linejoin="round"/>`;
  const t = TS.dates[DATE];
  if (t.snowline_m && !SEL.range) {
    const y = Y(toFt(t.snowline_m));
    svg += `<line x1="${pl}" x2="${W - pr}" y1="${y}" y2="${y}" stroke="#dbe6f0" stroke-width="1.3" stroke-dasharray="5 4"/>`
      + `<text x="${W - pr}" y="${y - 5}" text-anchor="end" style="fill:#dbe6f0">snow line</text>`;
  }
  el.innerHTML = `<p class="small muted" style="margin-bottom:4px">Area: ${SEL.range ? esc(CM.ranges[SEL.range]) : 'whole area'}</p>${svg}</svg>`;
}

// ── Rose: snow share by slope direction (wedges) and elevation (rings), outside in ──
function renderRose() {
  const el = $('rose');
  if (!T) { el.innerHTML = '<p class="small muted">Loading the snow map…</p>'; return; }
  const W = cardWidth('rose'), C = W / 2, R = W / 2 - 26, rw = R / RINGS.length;
  const arc = (r0, r1, a0, a1) => {
    const p = (r, a) => [C + r * Math.sin(a), C - r * Math.cos(a)];
    const [x0, y0] = p(r1, a0), [x1, y1] = p(r1, a1), [x2, y2] = p(r0, a1), [x3, y3] = p(r0, a0);
    return `M${x0.toFixed(1)},${y0.toFixed(1)} A${r1},${r1} 0 0 1 ${x1.toFixed(1)},${y1.toFixed(1)} L${x2.toFixed(1)},${y2.toFixed(1)}`
      + (r0 > 0 ? ` A${r0},${r0} 0 0 0 ${x3.toFixed(1)},${y3.toFixed(1)}` : '') + ' Z';
  };
  let svg = `<svg viewBox="0 0 ${W} ${W}" role="img" aria-label="Snow share by slope direction and elevation">`;
  RINGS.forEach((rg, ri) => {
    const r1 = R - ri * rw, r0 = R - (ri + 1) * rw;
    for (let k = 1; k <= 8; k++) {
      const a = (k - 1) * Math.PI / 4, f = cellFrac(k, ri), on = SEL.cells.has(cellKey(k, ri));
      svg += `<path class="cell${on ? ' on' : ''}" data-k="${k}" data-r="${ri}" d="${arc(r0, r1, a - Math.PI / 8, a + Math.PI / 8)}"`
        + ` fill="${f == null ? '#1b2940' : mix(f)}" stroke="#0f1a2e" stroke-width="1"><title>${ASPECT_NAME[COMPASS[k - 1]]}, ${ringName(rg).toLowerCase()}: ${f == null ? 'not enough clear open ground' : Math.round(f * 100) + '% snow'}</title></path>`;
    }
  });
  for (let k = 1; k <= 8; k++) {
    const a = (k - 1) * Math.PI / 4, r = R + 14;
    svg += `<text class="dir${dirOn(k) ? ' on' : ''}" x="${(C + r * Math.sin(a)).toFixed(1)}" y="${(C - r * Math.cos(a) + 4).toFixed(1)}" text-anchor="middle">${COMPASS[k - 1]}</text>`;
  }
  el.innerHTML = svg + '</svg>';
}

function renderChips() {
  $('dirs').innerHTML = COMPASS.map((n, i) => `<button type="button" class="chip" data-k="${i + 1}" aria-pressed="${dirOn(i + 1)}">${n}</button>`).join('');
  $('bands').innerHTML = RINGS.map((rg, r) => `<button type="button" class="chip" data-r="${r}" aria-pressed="${ringOn(r)}">${ringName(rg)}</button>`).join('');
}
function renderSelLine() {
  const el = $('sel-line');
  if (!selActive()) { el.textContent = 'Nothing picked: the whole area is shown.'; return; }
  if (!T) { el.textContent = 'Loading the snow map…'; return; }
  let s = 0, c = 0;
  for (let b = 0; b < 30; b++) for (let k = 0; k <= 8; k++) {
    if (SEL.cells.size && !SEL.cells.has(cellKey(k, RING_OF_BAND[b]))) continue;
    s += T.snow[b][k]; c += T.clear[b][k];
  }
  const scope = (SEL.range ? esc(CM.ranges[SEL.range]) : 'Whole area') + (SEL.cells.size ? ', picked directions and elevations' : '');
  el.innerHTML = `<b>${scope}</b>: ` + (c < MIN_CELLS ? 'not enough clear open ground on this pass for that.'
    : `${Math.round(100 * s / c)}% of the open ground the satellite saw there had snow (about ${Math.round(c * KM2).toLocaleString('en-US')} km² seen).`);
}

// ── Map: snow on the pass, with everything not picked faded ──
// The highlight canvas exists before the map does, so the map can always add it.
function makeOverlay() {
  W2 = Math.round(CM.width / 2); H2 = Math.round(CM.height / 2);
  OVC = document.createElement('canvas');
  OVC.width = W2; OVC.height = H2;
  OVIM = OVC.getContext('2d').createImageData(W2, H2);
}
function ensureMap() {
  map = createMap('map', {});
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  snowLayer = new ImageLayer(map, 'snow', { smooth: false, recolor: snowColors, opacity: 0.9, before: 'shade' });
  mapReady = ready(map).then(() => {
    map.addSource('overlay', { type: 'canvas', canvas: OVC, coordinates: CM.coordinates, animate: false });
    map.addLayer({ id: 'overlay', type: 'raster', source: 'overlay', paint: { 'raster-resampling': 'nearest', 'raster-fade-duration': 0 } }, 'river');
  });
}
function refreshOverlay() {
  if (!OVC || !CLS || !map?.getSource('overlay')) return;
  const o = OVIM.data;
  o.fill(0);
  if (selActive()) for (let i = 0; i < N; i++) {
    const j = i * 4;
    if (BAND[i] >= 30) continue;
    if (inSel(i)) { if (CLS[i] === BARE) { o[j] = 176; o[j + 1] = 141; o[j + 2] = 87; o[j + 3] = 130; } }   // picked, bare: warm
    else { o[j] = 246; o[j + 1] = 245; o[j + 2] = 241; o[j + 3] = 165; }                                    // not picked: faded
  }
  OVC.getContext('2d').putImageData(OVIM, 0, 0);
  const src = map.getSource('overlay');
  src.play(); src.pause();   // a canvas source redraws when it is played once
}

function note(text) {
  const el = $('map-note');
  el.textContent = text;
  el.hidden = !text;
}

function refresh() {
  if (CLS) T = tally();
  renderRose(); renderProfile(); renderChips(); renderSelLine(); refreshOverlay();
}

async function setDate(d) {
  const mine = ++turn;
  DATE = d;
  history.replaceState(null, '', '#date=' + d);
  renderLead();
  CLS = null; T = null; refresh();
  note('Loading the snow map…');
  await mapReady;
  const meta = await mapMeta(d);
  if (mine !== turn) return;
  if (!meta) { note('The snow map for this day is not available.'); return; }
  const files = layersFor(meta), shown = snowLayer.show(files.snow, files.area);
  const cls = await sampleSnow(meta);
  if (mine !== turn) return;
  if (!cls) { note('Some of the snow map did not load. Pick the pass again to retry.'); return; }
  CLS = cls;
  refresh();
  await shown;
  if (mine === turn) note(snowLayer.failed ? 'Some of the snow map did not load. Pick the pass again to retry.' : '');
}

function toggle(keys) {
  const all = keys.every(k => SEL.cells.has(k));
  keys.forEach(k => all ? SEL.cells.delete(k) : SEL.cells.add(k));
  refresh();
}

async function start() {
  const [ts, cm] = await Promise.all([data('/snow/data/terrain_stats.json'), data('/snow/data/terrain_classes.json')]);
  if (!ts?.dates || !cm) { $('lead').textContent = 'The elevation data could not be loaded. Try again in a minute.'; return; }
  TS = ts; CM = cm;
  const dates = Object.keys(TS.dates).filter(d => TS.dates[d].clear_px).sort().reverse();
  if (!dates.length) { $('lead').textContent = 'No clear satellite pass yet this season.'; return; }
  $('date-sel').innerHTML = dates.map(d => `<option value="${d}">${fmtDay(d)} · ${Math.round(100 * TS.dates[d].snow_px / TS.dates[d].clear_px)}% snow</option>`).join('');
  $('area-sel').innerHTML = '<option value="0">Whole area</option>' + CM.ranges.map((n, i) => i ? `<option value="${i}">${esc(n)}</option>` : '').join('');
  const want = new URLSearchParams(location.hash.slice(1)).get('date');
  const first = dates.includes(want) ? want : dates[0];
  $('date-sel').value = first;
  $('date-sel').onchange = e => setDate(e.target.value);
  $('area-sel').onchange = e => { SEL.range = +e.target.value; refresh(); };
  $('clear').onclick = () => { SEL.cells.clear(); SEL.range = 0; $('area-sel').value = '0'; refresh(); };
  $('rose').onclick = e => { const p = e.target.closest('path.cell'); if (p) toggle([cellKey(+p.dataset.k, +p.dataset.r)]); };
  $('dirs').onclick = e => { const b = e.target.closest('button'); if (b) toggle(RINGS.map((_, r) => cellKey(+b.dataset.k, r))); };
  $('bands').onclick = e => { const b = e.target.closest('button'); if (b) toggle([0, 1, 2, 3, 4, 5, 6, 7, 8].map(k => cellKey(k, +b.dataset.r))); };
  makeOverlay();
  ensureMap();
  refresh();
  // Redraw the rose and profile at the width they are shown, so their 12 px text stays 12 px.
  let lastW = 0;
  new ResizeObserver(() => {
    const w = $('terr-cards-box').clientWidth;
    if (w && w !== lastW) { lastW = w; renderRose(); renderProfile(); }
  }).observe($('terr-cards-box'));
  try {
    await loadGrid();
  } catch (e) {
    note('The snow grid could not be loaded. Try again in a minute.');
    console.error(e);
    return;
  }
  await setDate(first);
}

start().catch(e => { $('lead').textContent = 'Could not load the elevation data: ' + e.message; console.error(e); });
