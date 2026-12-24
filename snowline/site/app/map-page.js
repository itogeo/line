// The map page. Data rules are in snow.js, painting in imagery.js; this file connects them to the page.
import { createMap, ready, AREA, SHADE } from './basemap.js';
import { ImageLayer, snowColors, alphaAt, overlap } from './imagery.js';
import { today, seasonOf, seasonMonths, seasonDays, daysBetween, fmtDay, fmtShort, fmtFull, ago } from './dates.js';
import { CLASS_OF_ALPHA, layersFor, canFill, fillByDefault, cover, isSnotel, readingAt, regionDepth, nextPasses, inside, miles, feet, data, mapMeta, snotelSeason } from './snow.js';
import { depthChart } from './charts.js';
import * as wind from './wind.js';
import { WEBCAMS, camSrc } from './cams.js';

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const inches = v => `${Math.round(v)}″`;
const isSheet = () => matchMedia('(max-width: 900px)').matches && !matchMedia('(max-height: 500px)').matches;

const hash = new URLSearchParams(location.hash.slice(1));
const S = {
  dates: [], stats: {}, date: null, meta: null,
  photo: hash.get('show') === 'photo', fill: false, fillChoice: { latest: true, pass: false }[hash.get('view')],
  stations: [], normals: null, passes: [], terrain: null, agreement: null,
  on: { stations: true, cams: false, wind: false, tilt: false },
};

// ── The address keeps the view, so a link opens what you see ──
function remember(changes) {
  for (const [k, v] of Object.entries(changes)) v ? hash.set(k, v) : hash.delete(k);
  history.replaceState(null, '', '#' + hash.toString().replace(/%2F/g, '/'));
}
const newest = () => S.dates.at(-1);
// The newest map goes with today's station readings; an older map with that day's.
const stationDay = () => S.date === newest() ? today() : S.date;

// ── Map ──
const at = (hash.get('map') || '').split('/').map(Number);
const map = createMap('map', at.length === 3 && at.every(Number.isFinite) ? { center: [at[2], at[1]], zoom: at[0] } : { fitBoundsOptions: { padding: room() } });
map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
map.touchZoomRotate.enableRotation();
map.on('moveend', e => { if (!e.originalEvent && !S.date) return; const c = map.getCenter(); remember({ map: `${map.getZoom().toFixed(2)}/${c.lat.toFixed(4)}/${c.lng.toFixed(4)}` }); });
const snowLayer = new ImageLayer(map, 'snow', { smooth: false, recolor: snowColors, opacity: 0.88, before: 'shade' });
const photoLayer = new ImageLayer(map, 'photo', { before: 'shade' });

/** The part of the map the panel doesn't cover. */
function room() {
  return isSheet() ? { top: 14, left: 10, right: 10, bottom: 300 } : { top: 30, left: matchMedia('(max-height: 500px)').matches ? 336 : 410, right: 60, bottom: 30 };
}

// ── Show a day ──
let turn = 0;
async function showDay(date) {
  const mine = ++turn;
  S.date = date;
  remember({ date: date === newest() ? null : date });
  renderDay();
  busy('Loading snow map');
  const meta = await mapMeta(date);
  if (mine !== turn) return;
  if (!meta) return busy(null, () => showDay(date));
  S.meta = meta;
  S.fill = S.fillChoice ?? (date === newest() && fillByDefault(meta));
  if (seasonOf(date).year !== S.seasonYear) loadSeason(seasonOf(date));
  renderAll();
  await paintMap(mine);
}
async function paintMap(mine = ++turn) {
  busy('Loading snow map');
  const files = layersFor(S.meta, S.fill);
  const photo = S.photo && files.photo.length;
  if (photo && S.fill && canFill(S.meta)) files.photo = await stackedPhotos();
  if (mine !== turn) return;
  map.setPaintProperty('shade', 'raster-opacity', photo ? 0.3 : SHADE);   // a photo has its own shadows, but fresh snow is flat white
  const [show, hide] = photo ? [photoLayer, snowLayer] : [snowLayer, photoLayer];
  hide.show(null);
  await show.show(photo ? files.photo : files.snow, photo ? undefined : files.area);
  if (mine !== turn) return;
  show.failed ? busy(null, () => paintMap()) : busy();
}
/** Photos of every pass the filled map uses, oldest first, so the newest ends up on top. */
async function stackedPhotos() {
  const days = (S.meta.latest.sources || []).filter(s => s.pct_of_seen > 0).map(s => s.date).sort();
  const metas = await Promise.all(days.map(mapMeta));
  return metas.filter(Boolean).flatMap(m => layersFor(m).photo.map(p => ({ ...p, over: true })));
}
function busy(text, retry) {
  const el = $('busy');
  el.hidden = !text && !retry;
  el.classList.toggle('failed', !!retry);
  el.lastElementChild.textContent = retry ? 'Some of the map didn’t load.' : text || '';
  if (retry) { const b = document.createElement('button'); b.textContent = 'Try again'; b.onclick = retry; el.lastElementChild.append(' ', b); }
}

// ── Panel: home ──
function renderDay() {
  const i = S.dates.indexOf(S.date);
  $('day').value = S.date;
  $('day-name').textContent = seasonOf(S.date).year === seasonOf(today()).year ? fmtDay(S.date) : fmtFull(S.date);
  $('day-age').textContent = S.date === newest() ? `Newest map, ${ago(S.date)}` : seasonOf(S.date).year === seasonOf(today()).year ? ago(S.date) : `${seasonOf(S.date).label} season`;
  $('prev').disabled = i <= 0;
  $('next').disabled = i >= S.dates.length - 1;
  renderStrip();
}
function renderAll() {
  const m = S.meta, c = cover(m, S.fill), d = regionDepth(S.stations.filter(isSnotel), stationDay(), S.normals);
  const part = c.seen != null && c.seen < 99 ? ` the satellite could see (${Math.round(c.seen)}% of the area)` : '';
  $('headline').innerHTML = [
    c.snow != null ? `Snow on <b>${Math.round(c.snow)}%</b> of the ground${part}.` : '',
    d.n >= 5 ? `Snow stations average <b>${inches(d.depth)}</b> deep` + (d.change7 != null && Math.round(d.change7) ? `, <span class="${d.change7 > 0 ? 'up' : 'down'}">${d.change7 > 0 ? 'up' : 'down'} ${inches(Math.abs(d.change7))} in a week</span>` : '') + '.' : '',
  ].join(' ');
  const hasPhoto = layersFor(m).photo.length > 0;
  $('show-snow').setAttribute('aria-pressed', !(S.photo && hasPhoto));
  $('show-photo').setAttribute('aria-pressed', S.photo && hasPhoto);
  $('show-photo').disabled = !hasPhoto;
  $('show-photo').title = hasPhoto ? '' : 'No photo was kept for this day';
  $('key').hidden = S.photo && hasPhoto;
  $('fill-row').hidden = !canFill(m);
  $('fill').checked = S.fill;
  renderFacts(d);
  setStations();
  setCams();
}
function renderFacts(d) {
  const t = S.terrain?.[S.date], g = S.agreement?.[S.date], a = S.fill && g?.latest || g;
  const next = S.date === newest() ? nextPasses(S.passes, today()) : [];
  const row = (k, v) => `<div class="row"><span>${k}</span><span>${v}</span></div>`;
  $('facts').innerHTML = [
    t?.snowline_m ? row('Snow line', `<a href="/snow/terrain.html#date=${S.date}">about ${feet(t.snowline_m)}</a>`) : row('Snow by elevation', `<a href="/snow/terrain.html#date=${S.date}">See the chart</a>`),
    d.pctUsual != null ? row('Snow depth against usual', `${d.pctUsual}% of the 20-year median`) : '',
    a?.evaluated ? row('Checked at snow stations', `${a.agree} of ${a.evaluated} match`) : '',
    next.length ? row('Next satellite pass', `${fmtDay(next[0].date)}, about ${next[0].pct}% of the area`) : '',
  ].join('');
}
/** Charts are drawn at the panel's real width, so their 12px labels stay 12px. */
const paneWidth = () => Math.max(240, Math.min(608, $('panel').clientWidth - 32));
/** The season as a line of days: tap one. Fuller dots were clearer days. */
function renderStrip() {
  const s = seasonOf(S.date), W = paneWidth(), days = seasonDays(s), x = d => 8 + daysBetween(s.start, d) / days * (W - 16);
  const list = S.dates.filter(d => d >= s.start && d <= s.end);
  $('season-name').textContent = `${s.label} season`;
  $('strip').innerHTML = `<svg viewBox="0 0 ${W} 52" aria-hidden="true"><line x1="8" x2="${W - 8}" y1="16" y2="16" stroke="var(--line)" stroke-width="2"/>`
    + list.map(d => `<circle cx="${x(d).toFixed(1)}" cy="16" r="${d === S.date ? 8 : 3 + (S.stats[d]?.[1] ?? 50) / 50}" fill="${d === S.date ? 'var(--ink)' : 'var(--snow)'}" ${d === S.date ? 'stroke="#fff" stroke-width="2"' : 'opacity=".75"'}/>`).join('')
    + seasonMonths(s).map(m => `<text x="${x(m).toFixed(1)}" y="46">${fmtShort(m).slice(0, 3)}</text>`).join('') + '</svg>';
  $('strip').firstChild.onclick = e => {
    const r = e.currentTarget.getBoundingClientRect(), px = (e.clientX - r.left) / r.width * W;
    showDay(list.reduce((a, b) => Math.abs(x(b) - px) < Math.abs(x(a) - px) ? b : a));
  };
}
const step = n => { const d = S.dates[S.dates.indexOf(S.date) + n]; if (d) { stopPlay(); showDay(d); } };
$('prev').onclick = () => step(-1);
$('next').onclick = () => step(1);
$('day').onchange = e => { stopPlay(); showDay(e.target.value); };
document.addEventListener('keydown', e => {
  if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) || e.target.closest?.('.maplibregl-canvas-container, dialog')) return;
  if (e.key === 'ArrowLeft') step(-1);
  if (e.key === 'ArrowRight') step(1);
});
function setPhoto(on) { S.photo = on; remember({ show: on ? 'photo' : null }); renderAll(); paintMap(); }
$('show-snow').onclick = () => setPhoto(false);
$('show-photo').onclick = () => setPhoto(true);
$('fill').onchange = e => { S.fill = S.fillChoice = e.target.checked; remember({ view: S.fill ? 'latest' : 'pass' }); renderAll(); paintMap(); };

let playing = false;
function stopPlay() { playing = false; $('play').setAttribute('aria-pressed', false); $('play').textContent = 'Play'; }
$('play').onclick = async () => {
  if (playing) return stopPlay();
  playing = true; $('play').setAttribute('aria-pressed', true); $('play').textContent = 'Stop';
  const s = seasonOf(S.date), list = S.dates.filter(d => d >= s.start && d <= s.end);
  let i = list.indexOf(S.date) + 1;
  if (i >= list.length) i = 0;
  for (; playing && i < list.length; i++) { await showDay(list[i]); await new Promise(r => setTimeout(r, 800)); }
  stopPlay();
};

// ── Snow stations, webcams, wind ──
async function loadSeason(s) {
  S.seasonYear = s.year;
  const d = await snotelSeason(s.year, seasonOf(today()).year);
  if (S.seasonYear !== s.year) return;
  S.stations = d?.stations || [];
  if (S.meta) renderAll();
}
const points = list => ({ type: 'FeatureCollection', features: list.map(p => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lon, p.lat] }, properties: p.props })) });
function setStations() {
  const day = stationDay();
  map.getSource('stations')?.setData(points(S.on.stations ? S.stations.filter(isSnotel).map(s => {
    const r = readingAt(s.history, day);
    return { ...s, props: { id: s.id, name: s.name, label: r ? inches(r.depth_in) : '', depth: r?.depth_in ?? -1 } };
  }) : []));
}
// Cameras within 3 km of each other are one dot on the map.
const camSpots = WEBCAMS.reduce((out, c) => {
  const near = out.find(s => miles(s, c) < 1.9);
  near ? near.cams.push(c) : out.push({ lat: c.lat, lon: c.lon, cams: [c] });
  return out;
}, []);
function setCams() {
  // Cameras show now, so they only go with the newest map.
  map.getSource('cams')?.setData(points(S.on.cams && S.date === newest() ? camSpots.map((s, i) => ({ ...s, props: { i } })) : []));
}
let windGrid = null, windStations = [];
async function setWind() {
  const on = S.on.wind;
  if (on && !windGrid) {
    busy('Loading wind');
    [windGrid, windStations] = await Promise.all([wind.grid(), wind.stations()]);
    busy(null, windGrid || windStations.length ? undefined : () => setWind());
    if (windGrid) { $('wind-hour').max = windGrid.hours.length - 1; $('wind-hour').value = windGrid.hours.length - 1; }
  }
  $('wind-bar').hidden = !S.on.wind || !windGrid;
  drawWindHour();
  map.getSource('wind-stations').setData(points(S.on.wind ? windStations.map(s => ({ ...s, o: s.obs.at(-1) })).filter(s => s.o).map(s =>
    ({ ...s, props: { id: s.id, spd: s.o[1] || 0, dir: s.o[3] ?? 0, label: `${Math.round(s.o[1] || 0)}` } })) : []));
}
function drawWindHour() {
  const h = +$('wind-hour').value;
  map.getSource('wind').setData(S.on.wind ? wind.gridPoints(windGrid, h) : points([]));
  if (windGrid) $('wind-time').textContent = wind.fmtHour(windGrid.hours[h].t);
}
$('wind-hour').oninput = drawWindHour;

function addPoints() {
  const font = ['Noto Sans Bold'], halo = { 'text-halo-color': '#fff', 'text-halo-width': 2 };
  const windColor = ['step', ['get', 'spd'], wind.COLORS[0][1], ...wind.COLORS.slice(1).flat()];
  map.addImage('wind-arrow', wind.arrow(), { sdf: true, pixelRatio: 2 });
  for (const id of ['wind', 'wind-stations', 'cams', 'stations', 'spot']) map.addSource(id, { type: 'geojson', data: points([]) });
  map.addLayer({ id: 'wind', type: 'symbol', source: 'wind', layout: { 'icon-image': 'wind-arrow', 'icon-size': ['interpolate', ['linear'], ['get', 'spd'], 0, 0.45, 30, 0.95], 'icon-rotate': ['+', ['get', 'dir'], 180], 'icon-rotation-alignment': 'map', 'icon-padding': 12, 'symbol-sort-key': ['-', ['get', 'spd']] }, paint: { 'icon-color': windColor, 'icon-opacity': 0.75, 'icon-halo-color': '#fff', 'icon-halo-width': 1 } });
  map.addLayer({ id: 'wind-stations', type: 'symbol', source: 'wind-stations', layout: { 'icon-image': 'wind-arrow', 'icon-size': 1.15, 'icon-rotate': ['+', ['get', 'dir'], 180], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'text-field': ['get', 'label'], 'text-font': font, 'text-size': 13, 'text-offset': [1.1, 0.9], 'text-optional': true }, paint: { 'icon-color': windColor, 'icon-halo-color': '#fff', 'icon-halo-width': 2, 'text-color': '#1b2530', ...halo } });
  map.addLayer({ id: 'cams', type: 'circle', source: 'cams', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 7, 5, 11, 8], 'circle-color': '#1d7440', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
  map.addLayer({ id: 'stations', type: 'circle', source: 'stations', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 7, 4, 11, 7], 'circle-color': '#1b2530', 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.75 } });
  map.addLayer({ id: 'station-depth', type: 'symbol', source: 'stations', layout: { 'text-field': ['step', ['zoom'], ['get', 'label'], 10, ['concat', ['get', 'label'], '\n', ['get', 'name']]], 'text-font': font, 'text-size': 13, 'text-offset': [0, -0.7], 'text-anchor': 'bottom', 'text-padding': 1, 'symbol-sort-key': ['-', ['get', 'depth']] }, paint: { 'text-color': '#1b2530', ...halo } });
  map.addLayer({ id: 'spot', type: 'circle', source: 'spot', paint: { 'circle-radius': 9, 'circle-color': 'rgba(255,255,255,.25)', 'circle-stroke-color': '#1b2530', 'circle-stroke-width': 3 } });
}
document.querySelectorAll('[data-layer]').forEach(b => b.onclick = () => {
  const k = b.dataset.layer, on = S.on[k] = !S.on[k];
  b.setAttribute('aria-pressed', on);
  if (k === 'stations') setStations();
  if (k === 'cams') { if (on && S.date !== newest()) showDay(newest()); else setCams(); }
  if (k === 'wind') setWind();
  if (k === 'tilt') { map.setTerrain(on ? { source: 'dem', exaggeration: 1.4 } : null); map.easeTo({ pitch: on ? 58 : 0, bearing: on ? map.getBearing() : 0, duration: 700 }); if (isSheet()) size('peek'); }
});

// ── Tap the map ──
map.on('click', e => {
  const r = matchMedia('(pointer: coarse)').matches ? 16 : 6, p = e.point;
  const hit = map.queryRenderedFeatures([[p.x - r, p.y - r], [p.x + r, p.y + r]], { layers: ['stations', 'cams', 'wind-stations'] })
    .map(f => ({ f, d: Math.hypot(map.project(f.geometry.coordinates).x - p.x, map.project(f.geometry.coordinates).y - p.y) })).sort((a, b) => a.d - b.d)[0]?.f;
  if (hit) return { stations: openStation, cams: openCams, 'wind-stations': openWind }[hit.layer.id](hit.properties.id ?? hit.properties.i);
  const { lng, lat } = e.lngLat;
  if (lng > AREA.west && lng < AREA.east && lat > AREA.south && lat < AREA.north) openSpot(lng, lat);
});
for (const id of ['stations', 'cams', 'wind-stations']) {
  map.on('mouseenter', id, () => map.getCanvas().style.cursor = 'pointer');
  map.on('mouseleave', id, () => map.getCanvas().style.cursor = '');
}

// ── Panel: one thing you tapped ──
let open = 0;
function detail(html, lon, lat) {
  $('home').hidden = true;
  $('detail').hidden = false;
  $('detail').innerHTML = `<button type="button" class="back">‹ Back</button>${html}`;
  $('detail').scrollTop = 0;
  $('detail').firstChild.onclick = closeDetail;
  map.getSource('spot').setData(points([{ lon, lat, props: {} }]));
  if (isSheet()) size('mid');
  // Keep the spot where it can be seen above the sheet.
  const q = map.project([lon, lat]), h = map.getContainer().clientHeight;
  if (isSheet() && q.y > h * 0.4) map.panBy([0, q.y - h * 0.25], { duration: 300 });
  return ++open;
}
function closeDetail() {
  open++;
  $('detail').hidden = true; $('home').hidden = false;
  map.getSource('spot').setData(points([]));
  if (isSheet()) size('peek');
}
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('detail').hidden && !$('feedback').open) closeDetail(); });

function openStation(id) {
  const s = S.stations.find(x => x.id === id), day = stationDay(), r = readingAt(s.history, day);
  const d = regionDepth([s], day, S.normals), median = S.normals?.normals?.[id];
  const peak = s.history.reduce((a, h) => h.depth_in != null && h.date <= day && h.depth_in > (a?.depth_in ?? 0) ? h : a, null);
  detail(`<div><h2>${esc(s.name)}</h2><p class="muted">Snow station at ${Math.round(s.elevation_ft).toLocaleString()} ft</p></div>
    <p class="big">${r ? `${inches(r.depth_in)} <small>deep on ${fmtShort(r.date)}</small>` : '<small>No reading for this day</small>'}</p>
    ${depthChart(s.history, seasonOf(S.date), { median, day, width: paneWidth() })}
    <div class="rows">
      ${d.change7 != null ? `<div class="row"><span>Change in a week</span><span>${d.change7 > 0 ? '+' : ''}${inches(d.change7)}</span></div>` : ''}
      ${d.pctUsual != null ? `<div class="row"><span>Against usual</span><span>${d.pctUsual}% of the 20-year median</span></div>` : ''}
      ${r?.swe_in != null ? `<div class="row"><span>Water in the snow</span><span>${r.swe_in.toFixed(1)}″</span></div>` : ''}
      ${peak ? `<div class="row"><span>Deepest so far</span><span>${inches(peak.depth_in)} on ${fmtShort(peak.date)}</span></div>` : ''}
    </div>
    <p class="small muted">Measured by <a href="https://wcc.sc.egov.usda.gov/nwcc/site?sitenum=${id.split(':')[0]}" target="_blank" rel="noopener">USDA SNOTEL</a>.</p>`, s.lon, s.lat);
}
function openCams(i) {
  const s = camSpots[i], stamp = Math.floor(Date.now() / 120000);
  detail(`<h2>${s.cams.length === 1 ? 'Webcam' : `${s.cams.length} webcams here`}</h2>${s.cams.map(c => `<div class="cam"><a href="${esc(c.link)}" target="_blank" rel="noopener">${c.type === 'iframe'
    ? '<span class="cam-live">Watch live video</span>' : `<img src="${esc(camSrc(c, stamp))}" alt="${esc(c.name)}" loading="lazy">`}</a><span class="small">${esc(c.name)}</span></div>`).join('')}`, s.lon, s.lat);
  $('detail').querySelectorAll('img').forEach(img => img.onerror = () => { img.closest('.cam').innerHTML = `<p class="small muted">${esc(img.alt)}: no picture right now.</p>`; });
}
function openWind(id) {
  const s = windStations.find(x => x.id === id), a = wind.summary(s, 48), w = wind.summary(s, 168);
  detail(`<div><h2>${esc(s.name)}</h2><p class="muted">Wind station at ${Math.round(s.elevation_ft).toLocaleString()} ft</p></div>
    ${a ? `<p class="big">${Math.round(a.last[1])} <small>mph${a.last[3] != null ? ` from the ${wind.from(a.last[3])}` : ''}, ${wind.fmtHour(a.last[0])}</small></p>` : ''}${wind.chart48(s, paneWidth())}
    <div class="rows">${a?.gust ? `<div class="row"><span>Strongest, 48 hours</span><span>${Math.round(a.gust.mph)} mph, ${wind.fmtHour(a.gust.t)}</span></div>` : ''}
    ${w?.gust ? `<div class="row"><span>Strongest, 7 days</span><span>${Math.round(w.gust.mph)} mph</span></div>` : ''}</div>
    <p class="small muted">From ${esc(s.source || 'Montana Mesonet')}.</p>`, s.lon, s.lat);
}

const WORD = { snow: 'Snow', ground: 'No snow', cloud: 'Cloud', unseen: 'Not seen' };
async function classOn(date, lng, lat) {
  const m = await mapMeta(date);
  const im = m && layersFor(m).snow.find(i => lng >= i.bounds.west && lng < i.bounds.east && lat > i.bounds.south && lat <= i.bounds.north);
  const a = im && await alphaAt(im, lng, lat);
  return a == null ? 'unseen' : CLASS_OF_ALPHA[a] || 'unseen';
}
/** Was there snow at this spot? Reads the pixel from each pass, newest first. */
function openSpot(lng, lat) {
  const s = seasonOf(S.date), days = S.dates.filter(d => d >= s.start && d <= S.date).reverse();
  const here = { lat, lon: lng };
  const near = S.stations.filter(x => isSnotel(x) && readingAt(x.history, stationDay())).map(x => ({ x, mi: miles(here, x) })).sort((a, b) => a.mi - b.mi).slice(0, 3);
  const next = S.date === newest() ? nextPasses(S.passes, today(), 6).find(p => inside([lng, lat], p.footprint)) : null;
  const id = detail(`<h2>Snow at this spot</h2><p class="big" id="spot-now"><small>Checking satellite passes…</small></p><div id="looks"></div>
    <button type="button" class="btn" id="looks-more" hidden>Show the whole season</button>
    ${next ? `<p>The satellite next looks here on <b>${fmtDay(next.date)}</b>, if it’s clear.</p>` : ''}
    <div class="block"><h3>Nearest snow stations</h3><div class="rows">${near.map(({ x, mi }) => `<div class="row"><span><button type="button" class="link" data-station="${x.id}">${esc(x.name)}</button> <span class="muted small">${mi.toFixed(0)} mi, ${Math.round(x.elevation_ft).toLocaleString()} ft</span></span><span>${inches(readingAt(x.history, stationDay()).depth_in)}</span></div>`).join('')}</div></div>
    <p class="small muted">${lat.toFixed(4)}, ${lng.toFixed(4)}. The satellite sees whether there is snow, not how deep, and can miss snow under trees.</p>`, lng, lat);
  $('detail').querySelectorAll('[data-station]').forEach(b => b.onclick = () => openStation(b.dataset.station));
  let i = 0, clear = null;
  const read = async upTo => {
    $('looks-more').hidden = true;
    for (; i < Math.min(upTo, days.length); i++) {
      const d = days[i], c = await classOn(d, lng, lat);
      if (id !== open) return;
      if (!clear && (c === 'snow' || c === 'ground')) { clear = c; $('spot-now').innerHTML = `${WORD[c]} <small>on ${fmtDay(d)}, the last clear look</small>`; }
      $('looks').insertAdjacentHTML('beforeend', `<div class="look"><i class="sw ${c}"></i><span>${WORD[c]}</span><span>${fmtDay(d)}</span></div>`);
    }
    if (!clear) $('spot-now').innerHTML = `<small>No clear look ${i < days.length ? `in the last ${i} passes` : 'yet this season'}</small>`;
    $('looks-more').hidden = i >= days.length;
  };
  $('looks-more').onclick = () => read(days.length);
  read(6);
}

// ── Phone sheet: three heights, by dragging or tapping the grip ──
const panel = $('panel');
const heights = () => {
  const full = panel.parentElement.clientHeight - 12;
  const peek = Math.min(full, $('home').hidden ? 120 : $('peek').offsetHeight + 26 + 16);
  return { peek, mid: Math.max(peek, Math.round(full * 0.58)), full };
};
function size(name) {
  panel.dataset.size = name;
  $('grip').setAttribute('aria-expanded', name !== 'peek');
  $('grip').setAttribute('aria-label', name === 'peek' ? 'Show more' : 'Show less');
  if (name === 'peek') $('home').scrollTop = 0;
  panel.parentElement.style.setProperty('--h', heights()[name] + 'px');
}
let drag = null;
$('grip').onpointerdown = e => { drag = { y: e.clientY, h: panel.offsetHeight, moved: false }; $('grip').setPointerCapture(e.pointerId); };
$('grip').onpointermove = e => {
  if (!drag) return;
  if (Math.abs(e.clientY - drag.y) > 5) drag.moved = true;
  if (!drag.moved) return;
  panel.classList.add('drag');
  const h = heights();
  panel.parentElement.style.setProperty('--h', Math.max(110, Math.min(h.full, drag.h + drag.y - e.clientY)) + 'px');
};
$('grip').onpointerup = $('grip').onpointercancel = () => {
  if (!drag) return;
  panel.classList.remove('drag');
  if (drag.moved) { const now = panel.offsetHeight, h = heights(); size(Object.keys(h).reduce((a, b) => Math.abs(h[b] - now) < Math.abs(h[a] - now) ? b : a)); drag.justMoved = true; }
  const moved = drag.moved; drag = null;
  if (moved) { skipClick = true; setTimeout(() => skipClick = false, 50); }
};
let skipClick = false;
$('grip').onclick = () => { if (!skipClick) size(panel.dataset.size === 'peek' ? 'mid' : panel.dataset.size === 'mid' ? 'full' : 'peek'); };
new ResizeObserver(() => { if (isSheet() && !drag) size(panel.dataset.size); }).observe($('peek'));
addEventListener('resize', () => { if (isSheet()) size(panel.dataset.size); if (S.date) renderStrip(); });

// ── Feedback ──
$('say').onclick = () => { $('fb-status').textContent = ''; $('fb-send').disabled = false; $('feedback').showModal(); };
$('fb-send').onclick = async () => {
  const text = $('fb-text').value.trim();
  if (!text) return $('fb-text').focus();
  $('fb-send').disabled = true;
  try {
    const r = await fetch('/snow/api/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, date: S.date }) });
    if (!r.ok) throw 0;
    $('fb-text').value = ''; $('fb-status').textContent = 'Sent. Thank you.';
  } catch (e) {
    $('fb-send').disabled = false;
    $('fb-status').innerHTML = `That didn’t send. <a href="mailto:itogeospatial@gmail.com?subject=Snowline%20feedback&body=${encodeURIComponent(text)}">Email it instead</a>.`;
  }
};

// ── Start ──
async function start() {
  const index = await data('/snow/data_10m/dates.json');
  if (!index?.dates?.length) return busy(null, () => location.reload());
  S.dates = [...index.dates].sort();
  S.stats = index.stats || {};
  const seasons = Map.groupBy ? Map.groupBy([...S.dates].reverse(), d => seasonOf(d).label) : [...S.dates].reverse().reduce((m, d) => m.set(seasonOf(d).label, [...(m.get(seasonOf(d).label) || []), d]), new Map());
  $('day').innerHTML = [...seasons].map(([label, list]) => `<optgroup label="${label}">${list.map(d => `<option value="${d}">${fmtDay(d)}${S.stats[d]?.[1] != null ? `, ${Math.round(S.stats[d][1])}% clear` : ''}</option>`).join('')}</optgroup>`).join('');
  const later = (path, use) => data(path).then(d => { if (d) { use(d); if (S.meta) renderAll(); } });
  later('/snow/data/snotel_normals.json', d => S.normals = d);
  later('/snow/data/sat_availability.json', d => S.passes = d.rows || []);
  later('/snow/data/terrain_stats.json', d => S.terrain = d.dates);
  later('/snow/data/snotel_agreement.json', d => S.agreement = d.dates);
  await ready(map);
  addPoints();
  if (isSheet()) { size('peek'); }
  await showDay(S.dates.includes(hash.get('date')) ? hash.get('date') : newest());
}
start();
