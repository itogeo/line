// The map page. Data rules are in snow.js, painting in imagery.js; this file connects them to the page.
import { createMap, ready, setBase, AREA, SHADE } from './basemap.js';
import { ImageLayer, snowColors, alphaAt, overlap } from './imagery.js';
import { today, seasonOf, addDays, fmtDay, fmtShort, fmtFull, ago } from './dates.js';
import { CLASS_OF_ALPHA, layersFor, canFill, fillByDefault, photoDays, cover, isSnotel, readingAt, regionDepth, nextPasses, inside, miles, feet, data, mapMeta, snotelSeason } from './snow.js';
import { depthChart } from './charts.js';
import * as wind from './wind.js';
import * as forecast from './forecast.js';
import * as weather from './weather.js';
import { byRange } from './ranges.js';
import { Timeline, timelineDays } from './timeline.js';
import { addCams, showCams, spotCams, SPOTS } from './cam-ui.js';

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const inches = v => `${Math.round(v)}″`;
const isSheet = () => matchMedia('(max-width: 900px)').matches && !matchMedia('(max-height: 500px)').matches;

const hash = new URLSearchParams(location.hash.slice(1));
const S = {
  dates: [], stats: {}, date: null, meta: null,
  // Snow over the satellite photo on big screens. Phones start with the snow alone: half the download and memory.
  photo: hash.get('show') ? hash.get('show') !== 'snow' : !isSheet(), snow: hash.get('show') !== 'photo', fade: 0.75, fill: false, fillChoice: { latest: true, pass: false }[hash.get('view')],
  forecast: null, show: { past: 'past', forecast: 'ahead' }[hash.get('stations')] || 'depth',   // what the station numbers are: depth, or the snow of the last or next 7 days
  stations: [], normals: null, passes: [], terrain: null, agreement: null,
  on: { stations: true, cams: true, wind: false, relief: true, tilt: false },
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
if (!isSheet()) map.addControl(new maplibregl.FullscreenControl({ container: document.body }), 'top-right');
map.touchZoomRotate.enableRotation();
map.on('moveend', e => { if (!e.originalEvent && !S.date) return; const c = map.getCenter(); remember({ map: `${map.getZoom().toFixed(2)}/${c.lat.toFixed(4)}/${c.lng.toFixed(4)}` }); });
const snowLayer = new ImageLayer(map, 'snow', { smooth: false, recolor: snowColors, opacity: 0.75, before: ['shade'] });
const photoLayer = new ImageLayer(map, 'photo', { before: ['snow', 'shade'] });

/** The part of the map the panel doesn't cover. */
function room() {
  const small = matchMedia('(max-height: 500px)').matches;
  return isSheet() ? { top: 14, left: 10, right: 10, bottom: 215 } : { top: 30, left: small ? 316 : 430, right: small ? 60 : 130, bottom: 40 };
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
  const files = layersFor(S.meta, S.fill), photo = S.photo && files.photo.length > 0, snow = S.snow || !photo;
  setShade();
  snowLayer.setOpacity(photo ? S.fade : Math.min(1, S.fade + 0.15));
  // Snow first, because it is small. The photo then fills in underneath.
  if (snow) await snowLayer.show(files.snow, files.area); else snowLayer.show(null);
  if (mine !== turn) return;
  if (photo) {
    busy('Loading the photo');
    if (S.fill && canFill(S.meta)) files.photo = await stackedPhotos();
    if (mine !== turn) return;
    await photoLayer.show(files.photo);
  } else photoLayer.show(null);
  if (mine !== turn) return;
  (snow && snowLayer.failed) || (photo && photoLayer.failed) ? busy(null, () => paintMap()) : busy();
  if (!isSheet() && !navigator.connection?.saveData) warm(S.dates[S.dates.indexOf(S.date) - 1]);
}
/** A photo has its own shadows, but fresh snow is flat white. */
const setShade = () => map.setPaintProperty('shade', 'raster-opacity', !S.on.relief ? 0 : photoOn() ? 0.3 : SHADE);
const photoOn = () => S.photo && !!S.meta && layersFor(S.meta).photo.length > 0;
/** Fetch the day before's snow map into the browser's cache, so stepping back is quick. */
function warm(date) {
  if (date) setTimeout(async () => { const m = S.date > date && await mapMeta(date); if (m) layersFor(m).snow.forEach(i => fetch(i.url, { priority: 'low' }).catch(() => {})); }, 1200);
}
/** Photos of every pass the filled map uses, oldest first, so the newest ends up on top. */
async function stackedPhotos() {
  const days = photoDays(S.date, S.meta.latest.sources || [], S.stats);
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

// ── Panel and timeline ──
const timeline = new Timeline($('strip'), d => { stopPlay(); if (d !== S.date) showDay(d); });
function renderDay() {
  const i = S.dates.indexOf(S.date), s = seasonOf(S.date), now = s.year === seasonOf(today()).year;
  $('day').value = S.date;
  $('day-name').textContent = fmtDay(S.date).slice(0, 5) + fmtFull(S.date);
  $('tl-date').textContent = now ? fmtDay(S.date) : fmtFull(S.date);
  $('day-age').textContent = S.date === newest() ? `Newest, ${ago(S.date)}` : now ? ago(S.date) : `${s.label} season`;
  $('day-age').classList.toggle('past', S.date !== newest());
  $('prev').disabled = i <= 0;
  $('next-day').disabled = i >= S.dates.length - 1;
  if (S.strip !== s.year) renderStrip();
  timeline.mark(S.date);
}
function renderStrip() {
  const s = seasonOf(S.date);
  S.strip = s.year;
  $('season').value = s.year;
  timeline.set(timelineDays({ season: s, dates: S.dates, stats: S.stats, passes: S.passes, next: nextPasses(S.passes, today(), 12), snow: S.seasonYear === s.year ? weather.byDate(S.stations.filter(isSnotel), S.forecast) : {}, today: today() }));
}
function renderAll() {
  const m = S.meta, c = cover(m, S.fill), d = regionDepth(S.stations.filter(isSnotel), stationDay(), S.normals);
  const part = c.seen != null && c.seen < 99 ? ` the satellite could see (${Math.round(c.seen)}% of the area)` : '';
  $('headline').innerHTML = [
    c.snow != null ? `Snow on <b>${Math.round(c.snow)}%</b> of the ground${part}.` : '',
    d.n >= 5 ? `Snow stations average <b>${inches(d.depth)}</b> deep` + (d.change7 != null && Math.round(d.change7) ? `, <span class="${d.change7 > 0 ? 'up' : 'down'}">${d.change7 > 0 ? 'up' : 'down'} ${inches(Math.abs(d.change7))} this week</span>` : '') + '.' : '',
  ].join(' ');
  const hasPhoto = layersFor(m).photo.length > 0;
  $('show-photo').textContent = !hasPhoto ? 'No photo' : `Photo: ${S.photo ? 'on' : 'off'}`;
  $('show-photo').setAttribute('aria-pressed', S.photo && hasPhoto);
  $('show-photo').disabled = !hasPhoto;
  const snow = S.snow || !(S.photo && hasPhoto);
  $('show-snow').textContent = `Snow: ${snow ? 'on' : 'off'}`;
  $('show-snow').setAttribute('aria-pressed', snow);
  $('views').hidden = !canFill(m);
  $('view-pass').setAttribute('aria-pressed', !S.fill); $('view-fill').setAttribute('aria-pressed', S.fill);
  $('view-note').textContent = S.fill ? 'Where this pass saw cloud or nothing, the newest clear look from the 10 days before it.' : `Only what the satellite saw on ${fmtShort(S.date)}.`;
  renderFacts(d);
  renderRanges();
  if ($('season-box').open) renderSeason();
  setStations();
}
function renderFacts(d) {
  const t = S.terrain?.[S.date], g = S.agreement?.[S.date], a = S.fill && g?.latest || g;
  const next = nextPasses(S.passes, today(), 4);
  const row = (k, v) => `<div class="row"><span>${k}</span><span>${v}</span></div>`;
  $('next-box').hidden = !next.length;
  $('next').innerHTML = next.map(p => `<span>${fmtDay(p.date)} <i>${p.pct}%</i></span>`).join('');
  $('snowline').href = `/snow/terrain.html#date=${S.date}`;
  $('snowline').innerHTML = t?.snowline_m ? `Snow line about <b>${feet(t.snowline_m)}</b> <span>Snow by terrain →</span>` : '<span>Snow by terrain →</span>';
  $('facts').innerHTML = [
    a?.evaluated ? row('Map matches the snow stations it could see', `${a.agree} of ${a.evaluated}`) : row('Map checked at snow stations', 'none in view'),
    d.pctUsual != null ? row('Snow depth against usual', `${d.pctUsual}% of the 20-year median`) : '',
    row('Images', `<a href="/snow/metadata.html#tab=scenes&date=${S.date}">See the scenes</a>`),
  ].join('');
}
/** Mean depth of a group of stations on each of the last `n` days. */
const meanDays = (list, end, n) => Array.from({ length: n }, (_, i) => addDays(end, i - n + 1)).map(date => {
  const v = list.map(s => readingAt(s.history, date, 2)?.depth_in).filter(x => x != null);
  return v.length ? { date, depth_in: v.reduce((a, b) => a + b, 0) / v.length } : null;
}).filter(Boolean);
/** The forecast is only shown with the newest map: on an older day it would sit beside old depths. */
const canAhead = () => !!S.forecast && S.date === newest();
const showing = () => S.show === 'ahead' && !canAhead() ? 'depth' : S.show;
for (const k of ['depth', 'past', 'ahead']) $(`st-${k}`).onclick = () => { S.show = k; remember({ stations: { past: 'past', ahead: 'forecast' }[k] }); renderAll(); };
/** New snow at a station over the last or next 7 days, or null. */
const newSnow = s => showing() === 'ahead' ? S.forecast[s.id]?.total ?? null : weather.past(s.history, stationDay(), 7)?.snow ?? null;
function renderRanges() {
  const day = stationDay(), show = showing(), ahead = show === 'ahead', ends = S.forecast && Object.values(S.forecast)[0]?.end;
  $('st-ahead').hidden = !canAhead();
  for (const k of ['depth', 'past', 'ahead']) $(`st-${k}`).setAttribute('aria-pressed', k === show);
  $('ranges-title').textContent = { depth: 'Snow depth by range', past: 'New snow by range', ahead: 'Snow forecast by range' }[show];
  $('ranges-note').textContent = ahead ? `NOAA forecast of new snow at the snow stations, from now to ${fmtDay(ends)}. Average for each range.` : show === 'past' ? `How much deeper the snow got, added up over the 7 days before ${S.date === newest() ? 'today' : `and on ${fmtDay(day)}`}. Snow settles, so more than that fell.` : 'Average of the snow stations, and the change in 7 days.';
  $('station-key').textContent = ahead ? 'Snow forecast, least to most' : show === 'past' ? 'New snow, least to most' : 'Stations, least to most snow';
  document.body.classList.toggle('new-snow', show !== 'depth');
  if (show !== 'depth') {
    const mean = l => l.reduce((a, s) => a + newSnow(s), 0) / l.length;
    $('ranges').innerHTML = byRange(S.stations.filter(s => isSnotel(s) && newSnow(s) != null)).map(([name, list]) => ({ name, list, v: mean(list) })).sort((a, b) => b.v - a.v).map(({ name, list, v }) =>
      `<details><summary><span>${name} <i>(${list.length})</i></span><span></span><span></span><b>${weather.amount(v)}</b></summary>
      ${[...list].sort((a, b) => newSnow(b) - newSnow(a)).map(s => `<button type="button" data-station="${s.id}"><span>${esc(s.name)}</span><i>${Math.round(s.elevation_ft).toLocaleString()} ft</i><b>${weather.amount(newSnow(s))}</b></button>`).join('')}</details>`).join('');
    return;
  }
  $('ranges').innerHTML = byRange(S.stations.filter(isSnotel)).map(([name, list]) => {
    const d = regionDepth(list, day), week = meanDays(list, day, 8).map(p => p.depth_in), lo = Math.min(...week), span = Math.max(...week) - lo || 1, ch = Math.round(d.change7 ?? 0);
    const line = week.map((v, i) => `${i ? 'L' : 'M'}${(2 + i / (week.length - 1 || 1) * 44).toFixed(1)},${(14 - (v - lo) / span * 11).toFixed(1)}`).join('');
    return `<details><summary><span>${name} <i>(${list.length})</i></span><svg width="48" height="17" aria-hidden="true">${week.length > 1 ? `<path d="${line}L46,17L2,17Z" class="a"/><path d="${line}" class="l"/>` : ''}</svg>
      <span class="${ch > 0 ? 'up' : ch < 0 ? 'down' : ''}">${ch ? `${ch > 0 ? '↑' : '↓'}${Math.abs(ch)}″` : '–'}</span><b>${d.depth != null ? inches(d.depth) : '–'}</b></summary>
      ${[...list].sort((a, b) => b.elevation_ft - a.elevation_ft).map(s => { const r = readingAt(s.history, day); return `<button type="button" data-station="${s.id}"><span>${esc(s.name)}</span><i>${Math.round(s.elevation_ft).toLocaleString()} ft</i><b>${r ? inches(r.depth_in) : '–'}</b></button>`; }).join('')}</details>`;
  }).join('') || '<p class="small muted">Loading the stations…</p>';
}
$('ranges').onclick = e => { const b = e.target.closest('[data-station]'); if (b) openStation(b.dataset.station, true); };
function renderSeason() {
  const s = seasonOf(S.date), list = S.stations.filter(isSnotel), end = stationDay(), days = Math.round((Date.parse(end) - Date.parse(s.start)) / 864e5) + 1;
  const median = {};
  for (const x of list) for (const [k, v] of Object.entries(S.normals?.normals?.[x.id] || {})) if (v.median != null) (median[k] ||= []).push(v.median);
  for (const k in median) median[k] = { median: median[k].reduce((a, b) => a + b, 0) / median[k].length };
  $('season-chart').innerHTML = depthChart(meanDays(list, end, Math.max(2, days)), s, { median, day: S.date, width: homeWidth(), label: 'Average snow depth this season' });
}
$('season-box').ontoggle = () => $('season-box').open && renderSeason();
$('wind-box').ontoggle = async () => {
  if (!$('wind-box').open || $('wind-list').childElementCount) return;
  $('wind-list').innerHTML = '<p class="small muted">Loading…</p>';
  windStations = await wind.stations();
  const rows = windStations.map(s => ({ s, w: wind.summary(s, 48) })).filter(r => r.w?.gust).sort((a, b) => b.w.gust.mph - a.w.gust.mph);
  $('wind-list').innerHTML = rows.length ? `<p class="small muted">Strongest gust at each station, mph.</p>${rows.map(({ s, w }) => `<button type="button" data-wind="${esc(s.id)}"><span>${esc(s.name)}</span><i>${wind.fmtHour(w.gust.t)}</i><b>${Math.round(w.gust.mph)}</b></button>`).join('')}` : '<p class="small muted">No wind readings right now.</p>';
};
$('wind-list').onclick = e => { const b = e.target.closest('[data-wind]'); if (b) openWind(b.dataset.wind, true); };
/** Charts are drawn at the width they are shown, so their 12px labels stay 12px. */
const homeWidth = () => Math.max(240, Math.min(608, $('panel').clientWidth - 40));
const paneWidth = () => isSheet() ? homeWidth() : 320;
const step = n => { const d = S.dates[S.dates.indexOf(S.date) + n]; if (d) { stopPlay(); showDay(d); } };
$('prev').onclick = () => step(-1);
$('next-day').onclick = () => step(1);
$('day').onchange = e => { stopPlay(); showDay(e.target.value); };
$('season').onchange = e => { stopPlay(); showDay(S.dates.filter(d => seasonOf(d).year === +e.target.value).at(-1)); };
document.addEventListener('keydown', e => {
  if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) || e.target.closest?.('.maplibregl-canvas-container, dialog')) return;
  if (e.key === 'ArrowLeft') step(-1);
  if (e.key === 'ArrowRight') step(1);
});
function setShow(k, on) {
  S[k] = on;
  if (!S.photo && !S.snow) S[k === 'photo' ? 'snow' : 'photo'] = true;    // turning off the last one brings back the other
  remember({ show: S.photo && S.snow ? 'both' : S.photo ? 'photo' : 'snow' }); renderAll(); paintMap();
}
$('show-snow').onclick = e => setShow('snow', e.currentTarget.getAttribute('aria-pressed') !== 'true');
$('show-photo').onclick = () => setShow('photo', !S.photo);
function setFill(on) { if (S.fill === on) return; S.fill = S.fillChoice = on; remember({ view: on ? 'latest' : 'pass' }); renderAll(); paintMap(); }
$('view-pass').onclick = () => setFill(false);
$('view-fill').onclick = () => setFill(true);
$('snow-fade').oninput = e => { S.fade = e.target.value / 100; snowLayer.setOpacity(photoOn() ? S.fade : Math.min(1, S.fade + 0.15)); };

let playing = false;
function stopPlay() { playing = false; $('play').setAttribute('aria-pressed', false); $('play').textContent = '▶▶'; }
$('play').onclick = async () => {
  if (playing) return stopPlay();
  playing = true; $('play').setAttribute('aria-pressed', true); $('play').textContent = '❚❚';
  const s = seasonOf(S.date), list = S.dates.filter(d => d >= s.start && d <= s.end);
  let i = list.indexOf(S.date) + 1;
  if (i >= list.length) i = 0;
  for (; playing && i < list.length; i++) { await showDay(list[i]); await new Promise(r => setTimeout(r, 700)); }
  stopPlay();
};

// ── Snow stations, webcams, wind ──
async function loadSeason(s) {
  S.seasonYear = s.year;
  const d = await snotelSeason(s.year, seasonOf(today()).year);
  if (S.seasonYear !== s.year) return;
  S.stations = d?.stations || [];
  if (S.meta) { renderAll(); renderStrip(); }
}
const points = list => ({ type: 'FeatureCollection', features: list.map(p => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [p.lon, p.lat] }, properties: p.props })) });
/** Red for the least snow of any station that day, through white, to deep blue for the most. */
const RAMP = ['#ff5252', '#ffb74d', '#e0f7fa', '#26c6da', '#0288d1'];
function setStations() {
  const day = stationDay(), list = S.stations.filter(isSnotel).map(s => ({ s, r: readingAt(s.history, day) }));
  const order = list.filter(x => x.r).map(x => x.r.depth_in).sort((a, b) => a - b);
  if (showing() !== 'depth') {
    map.getSource('stations')?.setData(points(S.on.stations ? list.map(({ s }) => ({ s, v: newSnow(s) })).filter(x => x.v != null).map(({ s, v }) => ({ ...s, props: { id: s.id, name: s.name, label: weather.amount(v), depth: v, color: forecast.colorOf(v) } })) : []));
    return;
  }
  map.getSource('stations')?.setData(points(S.on.stations ? list.map(({ s, r }) =>
    ({ ...s, props: { id: s.id, name: s.name, label: r ? inches(r.depth_in) : '', depth: r?.depth_in ?? -1, color: r ? RAMP[Math.min(4, Math.floor(order.indexOf(r.depth_in) / order.length * 5))] : '#8a97a5' } })) : []));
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
  addCams(map);
  for (const id of ['wind', 'wind-stations', 'stations', 'spot']) map.addSource(id, { type: 'geojson', data: points([]) });
  map.addLayer({ id: 'wind', type: 'symbol', source: 'wind', layout: { 'icon-image': 'wind-arrow', 'icon-size': ['interpolate', ['linear'], ['get', 'spd'], 0, 0.45, 30, 0.95], 'icon-rotate': ['+', ['get', 'dir'], 180], 'icon-rotation-alignment': 'map', 'icon-padding': 12, 'symbol-sort-key': ['-', ['get', 'spd']] }, paint: { 'icon-color': windColor, 'icon-opacity': 0.75, 'icon-halo-color': '#fff', 'icon-halo-width': 1 } });
  map.addLayer({ id: 'wind-stations', type: 'symbol', source: 'wind-stations', layout: { 'icon-image': 'wind-arrow', 'icon-size': 1.15, 'icon-rotate': ['+', ['get', 'dir'], 180], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'text-field': ['get', 'label'], 'text-font': font, 'text-size': 13, 'text-offset': [1.1, 0.9], 'text-optional': true }, paint: { 'icon-color': windColor, 'icon-halo-color': '#fff', 'icon-halo-width': 2, 'text-color': '#1b2530', ...halo } });
  map.addLayer({ id: 'stations', type: 'circle', source: 'stations', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 7, 5, 11, 8], 'circle-color': ['get', 'color'], 'circle-stroke-color': '#16202c', 'circle-stroke-width': 1.75 } });
  map.addLayer({ id: 'station-depth', type: 'symbol', source: 'stations', layout: { 'text-field': ['step', ['zoom'], ['get', 'label'], 10, ['concat', ['get', 'label'], '\n', ['get', 'name']]], 'text-font': font, 'text-size': 13, 'text-offset': [0, -0.7], 'text-anchor': 'bottom', 'text-padding': 1, 'symbol-sort-key': ['-', ['get', 'depth']] }, paint: { 'text-color': '#1b2530', ...halo } });
  map.addLayer({ id: 'spot', type: 'circle', source: 'spot', paint: { 'circle-radius': 9, 'circle-color': 'rgba(255,255,255,.25)', 'circle-stroke-color': '#1b2530', 'circle-stroke-width': 3 } });
}
document.querySelectorAll('[data-layer]').forEach(b => b.onchange = () => {
  const k = b.dataset.layer, on = S.on[k] = b.checked;
  if (k === 'stations') setStations();
  if (k === 'cams') showCams(map, on);
  if (k === 'wind') setWind();
  if (k === 'relief') setShade();
  if (k === 'tilt') { map.setTerrain(on ? { source: 'dem', exaggeration: 1.4 } : null); map.easeTo({ pitch: on ? 58 : 0, bearing: on ? map.getBearing() : 0, duration: 700 }); }
});
const saved = (k, v) => { try { return v === undefined ? localStorage.getItem(k) : localStorage.setItem(k, v); } catch (e) { return null; } };
function base(kind) {
  document.querySelectorAll('[data-base]').forEach(b => b.setAttribute('aria-pressed', b.dataset.base === kind));
  setBase(map, kind); saved('snowline_base', kind);
}
document.querySelectorAll('[data-base]').forEach(b => b.onclick = () => base(b.dataset.base));
const openLayers = on => { $('layer-list').hidden = !on; $('layers-open').setAttribute('aria-expanded', on); document.body.classList.toggle('layers-on', on); };
$('layers-open').onclick = () => openLayers($('layer-list').hidden);
const hidePanel = off => { $('panel').hidden = off; $('show-panel').hidden = !off; document.body.classList.toggle('no-panel', off); };
$('hide-panel').onclick = () => hidePanel(true);
$('show-panel').onclick = () => hidePanel(false);

// ── Tap the map ──
map.on('click', e => {
  const touch = matchMedia('(pointer: coarse)').matches, r = touch ? 16 : 6, p = e.point;
  const hit = map.queryRenderedFeatures([[p.x - r, p.y - r], [p.x + r, p.y + r]], { layers: ['stations', 'cams', 'wind-stations', ...(touch ? [] : ['cam-fans'])] })   // a finger on a fan means the snow under it
    .map(f => ({ f, d: Math.hypot(map.project(f.geometry.coordinates).x - p.x, map.project(f.geometry.coordinates).y - p.y) })).sort((a, b) => a.d - b.d)[0]?.f;
  if (hit) return { stations: openStation, cams: openCams, 'cam-fans': openCams, 'wind-stations': openWind }[hit.layer.id](hit.properties.id ?? hit.properties.i);
  if (!isSheet() && !$('detail').hidden) return closeDetail();
  const { lng, lat } = e.lngLat;
  if (lng > AREA.west && lng < AREA.east && lat > AREA.south && lat < AREA.north) openSpot(lng, lat);
});
for (const id of ['stations', 'cams', 'cam-fans', 'wind-stations']) {
  map.on('mouseenter', id, () => map.getCanvas().style.cursor = 'pointer');
  map.on('mouseleave', id, () => map.getCanvas().style.cursor = '');
}
// With a mouse, resting on a camera shows its pictures; a click keeps them open.
let peeked = null, leave;
if (matchMedia('(hover: hover)').matches) for (const id of ['cams', 'cam-fans']) {
  map.on('mouseenter', id, e => { clearTimeout(leave); const i = e.features[0].properties.i; if (peeked !== i && (peeked != null || $('detail').hidden)) openCams(i, true); });
  map.on('mouseleave', id, () => away());
}
function away() { clearTimeout(leave); leave = setTimeout(() => { if (peeked != null && !$('detail').matches(':hover')) closeDetail(); }, 350); }
$('detail').addEventListener('mouseleave', () => peeked != null && !document.querySelector('dialog[open]') && away());

// ── One thing you tapped: a popup beside it, or the sheet on phones ──
let open = 0, popup = null;
function detail(content, lon, lat, { wide = 348, peek = false, fly = false } = {}) {
  if (popup || !$('detail').hidden) closeDetail();
  peeked = peek ? -1 : null;
  const el = $('detail');
  el.replaceChildren(typeof content === 'string' ? document.createRange().createContextualFragment(content) : content);
  el.hidden = false;
  if (isSheet()) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'back'; b.textContent = '‹ Back'; b.onclick = closeDetail;
    el.prepend(b);
    $('home').hidden = true;
    el.scrollTop = 0;
    size('mid');
    const q = map.project([lon, lat]), h = map.getContainer().clientHeight;   // keep the spot in sight above the sheet
    if (fly || q.y > h * 0.4) map.panBy([fly ? q.x - map.getContainer().clientWidth / 2 : 0, q.y - h * 0.25], { duration: 300 });
  } else {
    popup = new maplibregl.Popup({ maxWidth: `${wide}px`, closeOnClick: false, closeButton: !peek, focusAfterOpen: false, offset: 12 }).setLngLat([lon, lat]).setDOMContent(el).addTo(map);
    popup.on('close', closeDetail);
  }
  if (!peek) map.getSource('spot').setData(points([{ lon, lat, props: {} }]));
  return ++open;
}
/** Move the map so the popup isn't under the panel, the bars or the edge. */
function clear() {
  const p = popup?.getElement()?.getBoundingClientRect(), m = map.getContainer().getBoundingClientRect();
  if (!p) return;
  const left = $('panel').hidden ? m.left + 10 : $('panel').getBoundingClientRect().right + 12, dx = p.left < left ? p.left - left : p.right > m.right - 60 ? p.right - m.right + 60 : 0;
  const dy = p.top < m.top + 10 ? p.top - m.top - 10 : p.bottom > m.bottom - 10 ? p.bottom - m.bottom + 10 : 0;
  if (dx || dy) map.panBy([dx, dy], { duration: 300 });
}
new ResizeObserver(() => { if (popup && peeked == null) requestAnimationFrame(clear); }).observe($('detail'));   // it grows as answers arrive
function closeDetail() {
  open++;
  peeked = null;
  $('detail').hidden = true; $('home').hidden = false;
  $('panel').append($('detail'));                      // the popup borrowed it
  const p = popup; popup = null; p?.remove();
  map.getSource('spot').setData(points([]));
  if (isSheet()) size('peek');
}
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('detail').hidden && !document.querySelector('dialog[open]')) closeDetail(); });

function openStation(id, fly) {
  const s = S.stations.find(x => x.id === id), day = stationDay(), r = readingAt(s.history, day);
  const d = regionDepth([s], day, S.normals), median = S.normals?.normals?.[id];
  const peak = s.history.reduce((a, h) => h.depth_in != null && h.date <= day && h.depth_in > (a?.depth_in ?? 0) ? h : a, null);
  detail(`<div><h2>${esc(s.name)}</h2><p class="muted">Snow station at ${Math.round(s.elevation_ft).toLocaleString()} ft</p></div>
    <p class="big">${r ? `${inches(r.depth_in)} <small>deep on ${fmtShort(r.date)}</small>` : '<small>No reading for this day</small>'}</p>
    ${weather.strip(s, day, S.date === newest() ? S.forecast?.[id] : null)}
    ${depthChart(s.history, seasonOf(S.date), { median, day, width: paneWidth() })}
    <div class="rows">
      ${d.change7 != null ? `<div class="row"><span>Change in a week</span><span>${d.change7 > 0 ? '+' : ''}${inches(d.change7)}</span></div>` : ''}
      ${d.pctUsual != null ? `<div class="row"><span>Against usual</span><span>${d.pctUsual}% of the 20-year median</span></div>` : ''}
      ${r?.swe_in != null ? `<div class="row"><span>Water in the snow</span><span>${r.swe_in.toFixed(1)}″</span></div>` : ''}
      ${peak ? `<div class="row"><span>Deepest so far</span><span>${inches(peak.depth_in)} on ${fmtShort(peak.date)}</span></div>` : ''}
    </div>
    <p class="small muted">Measured by <a href="https://wcc.sc.egov.usda.gov/nwcc/site?sitenum=${id.split(':')[0]}" target="_blank" rel="noopener">USDA SNOTEL</a>.</p>`, s.lon, s.lat, { fly });
}
function openCams(i, peek = false) {
  const s = SPOTS[i], n = s.cams.length;
  detail(spotCams(i), s.lon, s.lat, { wide: n === 1 ? 320 : n === 2 ? 440 : 560, peek });
  if (peek) peeked = i;
}
function openWind(id, fly) {
  const s = windStations.find(x => x.id === id), a = wind.summary(s, 48), w = wind.summary(s, 168);
  detail(`<div><h2>${esc(s.name)}</h2><p class="muted">Wind station at ${Math.round(s.elevation_ft).toLocaleString()} ft</p></div>
    ${a ? `<p class="big">${Math.round(a.last[1])} <small>mph${a.last[3] != null ? ` from the ${wind.from(a.last[3])}` : ''}, ${wind.fmtHour(a.last[0])}</small></p>` : ''}${wind.chart48(s, paneWidth())}
    <div class="rows">${a?.gust ? `<div class="row"><span>Strongest, 48 hours</span><span>${Math.round(a.gust.mph)} mph, ${wind.fmtHour(a.gust.t)}</span></div>` : ''}
    ${w?.gust ? `<div class="row"><span>Strongest, 7 days</span><span>${Math.round(w.gust.mph)} mph</span></div>` : ''}</div>
    <p class="small muted">From ${esc(s.source || 'Montana Mesonet')}.</p>`, s.lon, s.lat, { fly });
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
  const full = panel.parentElement.clientHeight - $('timeline').offsetHeight - 12;
  const peek = Math.min(full, $('home').hidden ? 120 : $('peek').offsetHeight + 22 + 12);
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
new ResizeObserver(() => requestAnimationFrame(() => { if (isSheet() && !drag) size(panel.dataset.size); })).observe($('peek'));
new ResizeObserver(() => requestAnimationFrame(() => panel.parentElement.style.setProperty('--tl', $('timeline').offsetHeight + 'px'))).observe($('timeline'));
addEventListener('resize', () => { if (isSheet()) size(panel.dataset.size); });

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
  $('season').innerHTML = [...new Set([...S.dates].reverse().map(d => seasonOf(d).year))].map(y => `<option value="${y}">${seasonOf(`${y}-10-01`).label}</option>`).join('');
  $('day').innerHTML = [...seasons].map(([label, list]) => `<optgroup label="${label}">${list.map(d => `<option value="${d}">${fmtDay(d)}${S.stats[d]?.[1] != null ? `, ${Math.round(S.stats[d][1])}% clear` : ''}</option>`).join('')}</optgroup>`).join('');
  const later = (path, use) => data(path).then(d => { if (d) { use(d); if (S.meta) renderAll(); } });
  later('/snow/data/snotel_normals.json', d => S.normals = d);
  later('/snow/data/sat_availability.json', d => { S.passes = d.rows || []; if (S.date) { renderStrip(); timeline.mark(S.date); } });
  later('/snow/data/terrain_stats.json', d => S.terrain = d.dates);
  later('/snow/data/snotel_agreement.json', d => S.agreement = d.dates);
  forecast.load().then(f => { S.forecast = f; if (S.meta) { renderAll(); renderStrip(); } });
  await ready(map);
  const kind = saved('snowline_base');
  if (kind === 'dark' || kind === 'sat') base(kind);
  addPoints();
  if (isSheet()) { size('peek'); }
  await showDay(S.dates.includes(hash.get('date')) ? hash.get('date') : newest());
}
start();
