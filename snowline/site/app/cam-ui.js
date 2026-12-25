// Webcams on a map and as pictures, the same on the map page and the Webcams page.
// Every picture says when the camera took it. FAA cameras also keep their last six hours.
import { WEBCAMS, camSrc } from './cams.js';
import { miles } from './snow.js';
import { today, fmtShort } from './dates.js';

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const TZ = 'America/Denver', MIN = 60000;
export const REFRESH = 2 * MIN;
const dayOf = t => new Date(t).toLocaleDateString('en-CA', { timeZone: TZ });
export const clock = t => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: TZ });

/** When a picture was taken, in words: "12:51 PM, 8 min ago". Old ones carry their date. */
export function taken(t, now = Date.now()) {
  if (!t) return { text: '', old: false };
  const min = Math.max(0, Math.round((now - Date.parse(t)) / MIN)), day = dayOf(t);
  if (min < 60) return { text: `${clock(t)}, ${min < 1 ? 'just now' : `${min} min ago`}`, old: false };
  if (day === today(new Date(now))) { const h = Math.round(min / 60); return { text: `${clock(t)}, ${h} hour${h > 1 ? 's' : ''} ago`, old: min > 180 }; }
  return { text: `${fmtShort(day)}, ${clock(t)}`, old: min > 180 };
}

/** "MDT — Clancy (North)" is the place Clancy, looking North. */
export function names(cam) {
  const [a, b] = cam.name.split(' — '), view = cam.name.match(/\(([^)]*)\)\s*$/)?.[1] || '';
  const strip = s => s.replace(/\s*\([^)]*\)$/, '');
  return /^(MDT|FAA|KBZK)$/.test(a) ? { place: strip(b), view: view || a, by: a } : { place: strip(a), view: strip(b || a), by: '' };
}
// Cameras within 3 km of each other are one place on the map.
export const SPOTS = WEBCAMS.reduce((out, c) => {
  const near = out.find(s => s.cams.some(o => miles(o, c) < 1.9));
  near ? near.cams.push(c) : out.push({ cams: [c] });
  return out;
}, []).map(s => ({ ...s, lat: s.cams.reduce((a, c) => a + c.lat, 0) / s.cams.length, lon: s.cams.reduce((a, c) => a + c.lon, 0) / s.cams.length,
  title: [...new Set(s.cams.map(c => names(c).place))].join(' / ') }));

// ── When pictures were taken: asked for together, up to 20 at a time ──
const keyOf = cam => cam.type === 'youtube' ? null : cam.type === 'faa' ? ['faa', cam.src] : /^https:\/\/(img\.youtube|video\.)/.test(cam.src) ? null : ['u', cam.src];
let queue = new Map(), timer;
function timeOf(cam) {
  const key = keyOf(cam);
  if (!key) return Promise.resolve(null);
  return new Promise(ok => {
    queue.set(key[1], { key, done: [...(queue.get(key[1])?.done || []), ok] });
    clearTimeout(timer); timer = setTimeout(ask, 60);
  });
}
function ask() {
  const all = [...queue.entries()];
  queue = new Map();
  for (let i = 0; i < all.length; i += 20) {
    const part = all.slice(i, i + 20);
    fetch('/snow/api/camtimes?' + new URLSearchParams(part.map(([, q]) => q.key))).then(r => r.ok ? r.json() : {}).catch(() => ({}))
      .then(times => part.forEach(([k, q]) => q.done.forEach(ok => ok(times[k] || null))));
  }
}

/** One camera as a button with its picture, name and time. Opens the viewer. */
export function thumb(cam, group = [cam], title) {
  const n = names(cam), b = document.createElement('button');
  b.type = 'button'; b.className = 'cam';
  const still = cam.type !== 'iframe', video = cam.type === 'youtube';
  b.innerHTML = `<span class="cam-pic">${still ? `<img alt="${esc(cam.name)}" decoding="async">` : ''}<span class="cam-none">${still ? 'No picture right now' : '▶ Live video'}</span></span>
    <span class="cam-name">${esc(title ?? n.view)}</span><span class="cam-time">${still && !video ? '' : 'Live video'}</span>`;
  b.classList.toggle('live', !still);
  b.onclick = () => openViewer(cam, group);
  const img = b.querySelector('img');
  if (img) { img.onload = () => b.classList.remove('dead'); img.onerror = () => { b.classList.add('dead'); }; }
  b.load = () => {
    if (!img) return;
    img.src = camSrc(cam, Math.floor(Date.now() / REFRESH));
    if (!video) timeOf(cam).then(t => showTime(b.querySelector('.cam-time'), t));
  };
  return b;
}
function showTime(el, t) {
  const w = taken(t);
  el.textContent = w.text; el.classList.toggle('old', w.old);
}

// ── The viewer: one big picture, its time, the cameras beside it, and earlier pictures where they exist ──
let dlg, S = { list: [], i: 0, turn: 0, shots: [] };
function build() {
  dlg = document.createElement('dialog');
  dlg.className = 'viewer';
  dlg.innerHTML = `<div class="v-top"><div><h2></h2><p class="v-time"></p></div><button type="button" class="v-x" aria-label="Close">✕</button></div>
    <div class="v-pic"><img alt=""><span class="cam-none">No picture right now</span><button type="button" class="v-prev" aria-label="Camera before">‹</button><button type="button" class="v-next" aria-label="Next camera">›</button></div>
    <div class="v-past" hidden><span class="v-from"></span><input type="range" aria-label="Earlier pictures" min="0" step="1"><span>Now</span></div>
    <div class="v-foot"><div class="chips"></div><a target="_blank" rel="noopener">Source ↗</a></div>`;
  document.body.append(dlg);
  const q = s => dlg.querySelector(s);
  q('.v-x').onclick = () => dlg.close();
  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
  dlg.addEventListener('close', () => { S.turn++; q('iframe')?.remove(); q('img').removeAttribute('src'); });
  q('.v-prev').onclick = () => step(-1); q('.v-next').onclick = () => step(1);
  dlg.addEventListener('keydown', e => {
    e.stopPropagation();   // the map's own arrow keys change the day
    if (e.target.type === 'range') return;
    if (e.key === 'ArrowLeft') step(-1);
    if (e.key === 'ArrowRight') step(1);
  });
  q('img').onload = () => dlg.classList.remove('dead'); q('img').onerror = () => { if (q('img').getAttribute('src')) dlg.classList.add('dead'); };
  let wait;
  q('input').oninput = e => {
    const s = S.shots[+e.target.value];
    showTime(q('.v-time'), s.t);
    clearTimeout(wait); wait = setTimeout(() => q('img').src = s.u, 90);   // the picture loads when the slider rests
  };
}
const step = n => view((S.i + n + S.list.length) % S.list.length);
export function openViewer(cam, list = [cam]) {
  if (!dlg) build();
  S.list = list;
  if (!dlg.open) dlg.showModal();
  view(Math.max(0, list.indexOf(cam)));
}
async function view(i) {
  S.i = i;
  const mine = ++S.turn, cam = S.list[i], n = names(cam), q = s => dlg.querySelector(s), live = cam.type === 'iframe', video = cam.type === 'youtube';
  q('iframe')?.remove();
  q('h2').textContent = n.place === n.view ? n.place : `${n.place}, ${n.view}`;
  q('.v-time').textContent = live || video ? 'Live video' : ''; q('.v-time').classList.remove('old');
  q('.v-past').hidden = true;
  q('.v-foot a').href = cam.link; q('.v-foot a').textContent = live ? 'Watch the live video ↗' : 'Source ↗';
  dlg.classList.toggle('one', S.list.length < 2);
  dlg.classList.remove('dead'); dlg.classList.toggle('live', live); dlg.classList.toggle('video', video);
  q('img').alt = cam.name;
  live ? q('img').removeAttribute('src') : q('img').src = camSrc(cam, Math.floor(Date.now() / REFRESH));
  const same = S.list.filter(c => names(c).place === n.place);
  q('.chips').replaceChildren(...(same.length < 2 ? [] : same.map(c => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'chip'; b.textContent = names(c).view; b.setAttribute('aria-pressed', c === cam);
    b.onclick = () => view(S.list.indexOf(c));
    return b;
  })));
  if (video) {   // plays here, without sound, over its still
    const f = document.createElement('iframe');
    f.title = `${cam.name}, live video`; f.allow = 'autoplay; fullscreen; picture-in-picture'; f.allowFullscreen = true;
    f.src = `https://www.youtube-nocookie.com/embed/${cam.src}?autoplay=1&mute=1&playsinline=1&rel=0`;
    q('img').after(f);
  }
  if (live || video) return;
  const t = await timeOf(cam);
  if (mine !== S.turn) return;
  showTime(q('.v-time'), t);
  if (cam.type !== 'faa') return;
  const shots = await fetch('/snow/api/faahistory?id=' + cam.src).then(r => r.ok ? r.json() : []).catch(() => []);
  if (mine !== S.turn || shots.length < 3) return;
  S.shots = shots;
  q('.v-past').hidden = false; q('.v-from').textContent = clock(shots[0].t);
  q('input').max = shots.length - 1; q('input').value = shots.length - 1;
}

// ── On a map: a fan for each camera, pointing the way it looks ──
function fanIcon() {
  const W = 96, H = 104, c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d'), x = W / 2, y = H - 14, len = H - 22, a1 = -Math.PI / 2 - 0.56, a2 = -Math.PI / 2 + 0.56;
  const fill = g.createRadialGradient(x, y, 8, x, y, len);
  fill.addColorStop(0, 'rgba(67,190,90,.75)'); fill.addColorStop(1, 'rgba(67,190,90,.18)');
  g.beginPath(); g.moveTo(x, y); g.arc(x, y, len, a1, a2); g.closePath(); g.fillStyle = fill; g.fill();
  g.strokeStyle = 'rgba(25,120,50,.8)'; g.lineWidth = 2.5; g.stroke();
  return g.getImageData(0, 0, W, H);
}
export function addCams(map) {
  const FC = f => ({ type: 'FeatureCollection', features: f }), pt = (o, properties) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [o.lon, o.lat] }, properties });
  map.addImage('cam-fan', fanIcon(), { pixelRatio: 2 });
  map.addSource('cam-fans', { type: 'geojson', data: FC(SPOTS.flatMap((s, i) => [...new Set(s.cams.filter(c => c.bearing != null).map(c => c.bearing))].map(b => pt(s, { i, b })))) });
  map.addSource('cams', { type: 'geojson', data: FC(SPOTS.map((s, i) => pt(s, { i, title: s.title }))) });
  map.addLayer({ id: 'cam-fans', type: 'symbol', source: 'cam-fans', layout: { 'icon-image': 'cam-fan', 'icon-anchor': 'bottom', 'icon-offset': [0, 7], 'icon-size': ['interpolate', ['linear'], ['zoom'], 6, 0.35, 9, 0.6, 13, 1.1], 'icon-rotate': ['get', 'b'], 'icon-rotation-alignment': 'map', 'icon-pitch-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true } });
  map.addLayer({ id: 'cams', type: 'circle', source: 'cams', paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, 3, 9, 4.5, 13, 7], 'circle-color': '#2e9e46', 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } });
  map.addLayer({ id: 'cam-names', type: 'symbol', source: 'cams', minzoom: 9.5, layout: { 'text-field': ['get', 'title'], 'text-font': ['Noto Sans Bold'], 'text-size': 12, 'text-offset': [0, 0.9], 'text-anchor': 'top', 'text-max-width': 9 }, paint: { 'text-color': '#1c6b30', 'text-halo-color': '#fff', 'text-halo-width': 1.8 } });
}
export const CAM_LAYERS = ['cam-fans', 'cams', 'cam-names'];
export const showCams = (map, on) => CAM_LAYERS.forEach(id => map.getLayer(id) && map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'));

/** The cameras of one place, for a popup or a sheet. */
export function spotCams(i) {
  const s = SPOTS[i], el = document.createElement('div');
  el.className = 'cam-spot';
  el.innerHTML = `<h2>${esc(s.title)}</h2><div class="cam-grid n${Math.min(3, s.cams.length)}"></div>`;
  // A place can have a dozen cameras: only the pictures scrolled to are loaded.
  const near = new IntersectionObserver(l => l.forEach(e => { if (e.isIntersecting) { near.unobserve(e.target); e.target.load(); } }));
  const places = new Set(s.cams.map(c => names(c).place)).size;
  for (const c of s.cams) { const t = thumb(c, s.cams, places > 1 ? c.name.replace(' — ', ' ') : undefined); el.lastChild.append(t); near.observe(t); }
  return el;
}
