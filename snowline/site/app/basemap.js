// The base map every page shares: pale paper, soft relief, thin roads.
// Open sources, no token: OpenFreeMap (OpenStreetMap) and AWS Terrain Tiles.

export const AREA = { west: -112.6, south: 44.55, east: -109.0, north: 46.35 };   // lib/aoi.py
const FONT = ['Noto Sans Regular'], BOLD = ['Noto Sans Bold'];
const zoom = (...stops) => ['interpolate', ['linear'], ['zoom'], ...stops];
/** Lidar shading: full from afar, lighter up close where it is already detailed. */
export const SHADE = zoom(8.5, 1, 12, 0.6);
const halo = { 'text-halo-color': 'rgba(255,255,255,.92)', 'text-halo-width': 1.6 };
const cls = (...c) => ['in', ['get', 'class'], ['literal', c]];
const name = ['coalesce', ['get', 'name:en'], ['get', 'name']];

function style() {
  return {
    version: 8,
    glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources: {
      osm: { type: 'vector', url: 'https://tiles.openfreemap.org/planet' },
      dem: { type: 'raster-dem', tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'], encoding: 'terrarium', tileSize: 256, maxzoom: 13,
        attribution: '<a href="https://registry.opendata.aws/terrain-tiles/" target="_blank" rel="noopener">Terrain Tiles</a>' },
      // Shading from 1 m lidar (build_lidar_terrain.py), only over the mapped area.
      shade: { type: 'raster', tiles: [location.origin + '/snow/api/terrain/shade/{z}/{x}/{y}.webp'], tileSize: 512, minzoom: 8, maxzoom: 13,
        bounds: [AREA.west, AREA.south, AREA.east, AREA.north], attribution: 'USGS 3DEP lidar' },
    },
    layers: [
      { id: 'paper', type: 'background', paint: { 'background-color': '#f3f1ea' } },
      { id: 'park', type: 'fill', source: 'osm', 'source-layer': 'park', paint: { 'fill-color': '#e7eadc', 'fill-opacity': 0.6 } },
      { id: 'relief', type: 'hillshade', source: 'dem', paint: { 'hillshade-exaggeration': 0.35, 'hillshade-shadow-color': '#7d8289', 'hillshade-highlight-color': '#ffffff', 'hillshade-accent-color': '#a9adb2' } },
      { id: 'water', type: 'fill', source: 'osm', 'source-layer': 'water', paint: { 'fill-color': '#c4d6e0' } },
      // Pages put imagery below this layer; the shading then falls on the snow too.
      { id: 'shade', type: 'raster', source: 'shade', paint: { 'raster-opacity': SHADE, 'raster-fade-duration': 0 } },
      { id: 'river', type: 'line', source: 'osm', 'source-layer': 'waterway', filter: cls('river'), paint: { 'line-color': '#8fb2c6', 'line-width': zoom(7, 0.7, 12, 2) } },
      { id: 'border', type: 'line', source: 'osm', 'source-layer': 'boundary', filter: ['<=', ['get', 'admin_level'], 4], paint: { 'line-color': '#6d7278', 'line-width': 1, 'line-dasharray': [4, 3] } },
      { id: 'road-small', type: 'line', source: 'osm', 'source-layer': 'transportation', minzoom: 11, filter: cls('minor', 'tertiary', 'track', 'service'), paint: { 'line-color': '#77736a', 'line-opacity': 0.55, 'line-width': zoom(11, 0.5, 15, 2) } },
      { id: 'road-case', type: 'line', source: 'osm', 'source-layer': 'transportation', filter: cls('motorway', 'trunk', 'primary', 'secondary'), paint: { 'line-color': '#6f6a60', 'line-width': zoom(6, 1, 9, 2.4, 13, 6) } },
      { id: 'road', type: 'line', source: 'osm', 'source-layer': 'transportation', filter: cls('motorway', 'trunk', 'primary', 'secondary'), paint: { 'line-color': '#fffdf8', 'line-width': zoom(6, 0.4, 9, 1.2, 13, 4.2) } },
      { id: 'peak', type: 'symbol', source: 'osm', 'source-layer': 'mountain_peak', minzoom: 9.5, filter: ['has', 'name'],
        layout: { 'text-field': ['concat', '▲\n', name, ['case', ['has', 'ele_ft'], ['concat', '\n', ['to-string', ['get', 'ele_ft']], ' ft'], '']], 'text-font': FONT, 'text-size': 12, 'text-line-height': 1.05, 'text-padding': 12 }, paint: { 'text-color': '#4a4136', ...halo } },
      { id: 'lake-name', type: 'symbol', source: 'osm', 'source-layer': 'water_name', minzoom: 9, layout: { 'text-field': name, 'text-font': FONT, 'text-size': 12 }, paint: { 'text-color': '#2d6482', ...halo } },
      { id: 'road-name', type: 'symbol', source: 'osm', 'source-layer': 'transportation_name', minzoom: 11.5, layout: { 'symbol-placement': 'line', 'text-field': name, 'text-font': FONT, 'text-size': 12 }, paint: { 'text-color': '#4c4943', ...halo } },
      { id: 'village', type: 'symbol', source: 'osm', 'source-layer': 'place', minzoom: 9, filter: cls('village', 'hamlet'), layout: { 'text-field': name, 'text-font': FONT, 'text-size': 12.5 }, paint: { 'text-color': '#2b333b', ...halo } },
      { id: 'town', type: 'symbol', source: 'osm', 'source-layer': 'place', filter: cls('city', 'town'), layout: { 'text-field': name, 'text-font': BOLD, 'text-size': zoom(6, 12.5, 11, 17), 'text-padding': 6 }, paint: { 'text-color': '#1b2530', ...halo } },
    ],
  };
}

/** A map on the shared base. opts are MapLibre's; `area` fits the mapped area when no center is given. */
export function createMap(container, opts = {}) {
  const map = new maplibregl.Map({
    container, style: style(), attributionControl: false, maxPitch: 70, minZoom: 5, maxZoom: 15.5,
    // Phones: two device pixels per point is as sharp as anyone sees, at 44% of the memory of three.
    pixelRatio: Math.min(devicePixelRatio || 1, 2), maxTileCacheSize: 40, fadeDuration: 100,
    ...(opts.center ? {} : { bounds: [[AREA.west, AREA.south], [AREA.east, AREA.north]] }),
    ...opts,
  });
  map.styled = new Promise(ok => map.once('style.load', ok));
  map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
  // The credit line keeps opening itself. On small maps it stays folded behind its (i) until tapped.
  let tapped = false;
  const credit = map.getContainer().querySelector('.maplibregl-ctrl-attrib');
  credit?.addEventListener('pointerdown', () => tapped = true);
  const fold = () => { if (!tapped && map.getContainer().clientWidth < 700) credit?.classList.remove('maplibregl-compact-show'); };
  map.on('sourcedata', fold); map.on('idle', fold);
  if (location.hostname === 'localhost') window.__map = map;
  return map;
}
/** Resolves once layers can be added. */
export const ready = map => map.styled;
