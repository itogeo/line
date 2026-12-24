// Webcams page: a map of the cameras, and every picture with the time it was taken.
// Pictures load only near the screen and refresh every 2 minutes while on it.
import { WEBCAMS } from './cams.js';
import { createMap, ready } from './basemap.js';
import { thumb, addCams, spotCams, SPOTS, CAM_LAYERS, REFRESH } from './cam-ui.js';

const $ = id => document.getElementById(id);
const groups = [...new Set(WEBCAMS.map(c => c.group))].map(name => ({ name, cams: WEBCAMS.filter(c => c.group === name) }));

// ── Pictures ──
const seen = new Set();
const watch = new IntersectionObserver(list => list.forEach(({ target: t, isIntersecting: on }) => {
  on ? seen.add(t) : seen.delete(t);
  if (on && !t.loaded) { t.loaded = true; t.load(); }
}), { rootMargin: '300px 0px' });
for (const g of groups) {
  g.el = document.createElement('section');
  g.el.className = 'cams-group';
  g.el.innerHTML = '<h2></h2><div></div>';
  g.el.firstChild.textContent = g.name;
  for (const c of g.cams) { const t = thumb(c, g.cams, c.name.replace(/^(MDT|FAA|KBZK) — /, '').replace(' — ', ', ')); g.el.lastChild.append(t); watch.observe(t); }
  $('cams').append(g.el);
}
setInterval(() => { if (!document.hidden) seen.forEach(t => t.load()); }, REFRESH);

// ── Map ──
const map = createMap('map', { cooperativeGestures: matchMedia('(pointer: coarse)').matches });
map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
$('area').innerHTML = ['All areas', ...groups.map(g => g.name)].map(n => `<option>${n}</option>`).join('');
$('area').onchange = () => {
  const name = $('area').value, on = groups.filter(g => g.name === name || name === 'All areas'), cams = on.flatMap(g => g.cams);
  groups.forEach(g => g.el.hidden = !on.includes(g));
  $('count').textContent = `${cams.length} cameras, roads, airports, ski areas and parks. Open one for the big picture.`;
  const b = new maplibregl.LngLatBounds();
  cams.forEach(c => b.extend([c.lon, c.lat]));
  map.fitBounds(b, { padding: 50, maxZoom: 11, duration: 500 });
};
$('area').onchange();
await ready(map);
addCams(map);
map.on('click', e => {
  const hit = map.queryRenderedFeatures([[e.point.x - 10, e.point.y - 10], [e.point.x + 10, e.point.y + 10]], { layers: CAM_LAYERS })[0];
  if (!hit) return;
  const s = SPOTS[hit.properties.i], n = s.cams.length;
  new maplibregl.Popup({ maxWidth: `${Math.min(innerWidth - 24, n === 1 ? 300 : n === 2 ? 420 : 540)}px`, offset: 10 }).setLngLat([s.lon, s.lat]).setDOMContent(spotCams(hit.properties.i)).addTo(map);
});
CAM_LAYERS.forEach(id => { map.on('mouseenter', id, () => map.getCanvas().style.cursor = 'pointer'); map.on('mouseleave', id, () => map.getCanvas().style.cursor = ''); });
