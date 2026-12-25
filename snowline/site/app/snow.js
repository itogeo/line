// What the snow data means. No page, no map: just rules, tested in tests/site.test.mjs.
import { addDays, daysBetween } from './dates.js';

/** The class of a pixel is stored in the alpha of the snow images (process_tiles.py, build_composite.py). */
export const CLASS_OF_ALPHA = { 0: 'ground', 200: 'snow', 160: 'cloud', 100: 'cloud', 120: 'unseen', 60: 'unseen' };

/** The files to draw for one map.
 *  fill = false: this satellite pass alone. fill = true: clouds and gaps filled from the last 10 days of passes. */
export function layersFor(meta, fill = false) {
  const base = `/snow/api/tile/${meta.scene_date}/`;
  const comp = fill ? meta.latest : null;
  const parts = meta.chunks || meta.tiles || [];
  const photo = parts.flatMap(c => (c.truecolor_files || (c.truecolor_file ? [{ file: c.truecolor_file, bounds: c.bounds }] : []))
    .map(f => ({ url: base + f.file, bounds: f.bounds || c.bounds })));
  const snow = (comp?.chunks || parts).map(c => ({ url: base + (c.snow_file || c.file), bounds: c.bounds }));
  return { snow, photo, area: meta.chunks ? meta.bounds : undefined };   // parts of the area with no image were not seen
}
export const canFill = meta => !!meta?.latest?.chunks?.length;

/** A pass that saw less than half the area is mostly blank: open it filled in. */
export const fillByDefault = meta => canFill(meta) && (meta.coverage_pct ?? 100) < 50;

/** The days whose photos show in the filled-in photo, oldest first. A pass that imaged the whole
 *  area hides everything older, so stop there. stats: {date: [imaged %, clear %]} from dates.json. */
export function photoDays(day, sources, stats) {
  const out = [];
  for (const d of [...new Set([day, ...sources.filter(s => s.pct_of_seen > 0).map(s => s.date)])].sort().reverse()) {
    out.unshift(d);
    if ((stats[d]?.[0] ?? 0) >= 99) break;
  }
  return out;
}

/** How much the map saw, and how much of that was snow. */
export function cover(meta, fill = false) {
  if (!fill || !canFill(meta)) return { seen: meta.coverage_pct ?? null, snow: meta.snow_cover_pct ?? null };
  // Composites made before 2026-12-25 can lack parts of the area and count only the parts they have.
  const size = b => (b.east - b.west) * (b.north - b.south);
  const share = Math.min(1, meta.latest.chunks.reduce((a, c) => a + size(c.bounds), 0) / size(meta.bounds));
  return { seen: meta.latest.coverage_pct * share, snow: meta.latest.snow_cover_pct ?? null };
}

export const isSnotel = s => s.id.endsWith(':SNTL');

/** Newest reading with a depth on or before a day, no more than maxAge days old. */
export function readingAt(history, day, maxAge = 7) {
  for (let i = (history?.length || 0) - 1; i >= 0; i--) {
    const h = history[i];
    if (h.date > day || h.depth_in == null) continue;
    return daysBetween(h.date, day) <= maxAge ? h : null;
  }
  return null;
}

/** Average depth over stations, its change in 7 days (the same stations both days), and percent of the 20-year median. */
export function regionDepth(stations, day, normals) {
  const now = [], change = [];
  let have = 0, usual = 0, withUsual = 0;
  for (const s of stations) {
    const a = readingAt(s.history, day, 2);
    if (!a) continue;
    now.push(a.depth_in);
    const b = readingAt(s.history, addDays(a.date, -7), 2);   // from the reading's own day: today's often isn't in yet
    if (b) change.push(a.depth_in - b.depth_in);
    const med = normals?.normals?.[s.id]?.[a.date.slice(5)]?.median;
    if (med != null) { have += a.depth_in; usual += med; withUsual++; }
  }
  const mean = v => v.reduce((a, b) => a + b, 0) / v.length;
  return {
    n: now.length,
    depth: now.length ? mean(now) : null,
    change7: change.length ? mean(change) : null,
    // Early in the season the median is near zero and the percentage means nothing.
    pctUsual: withUsual && usual / withUsual >= 3 ? Math.round(have / usual * 100) : null,
  };
}

/** Upcoming passes: Sentinel-2 flies the same path every 10 days. */
export function nextPasses(rows, today, count = 3) {
  const due = new Map();
  for (const r of rows) {
    if (r.dt > today || daysBetween(r.dt, today) >= 20) continue;
    for (const k of [10, 20]) {
      const d = addDays(r.dt, k);
      const pct = r.aoi_cover_pct ?? r.s2aoi ?? 0;
      if (d > today && pct >= 5 && !(due.has(d) && k === 20)) due.set(d, { date: d, pct: Math.round(pct), footprint: r.footprint });
    }
  }
  return [...due.values()].sort((a, b) => a.date < b.date ? -1 : 1).slice(0, count);
}

/** Is [lon, lat] inside a Polygon or MultiPolygon? */
export function inside([x, y], g) {
  if (!g) return false;
  const ring = r => {
    let c = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      if ((r[i][1] > y) !== (r[j][1] > y) && x < (r[j][0] - r[i][0]) * (y - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) c = !c;
    }
    return c;
  };
  return (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).some(p => ring(p[0]) && !p.slice(1).some(ring));
}

export function miles(a, b) {
  const R = Math.PI / 180;
  const h = Math.sin((b.lat - a.lat) * R / 2) ** 2 + Math.cos(a.lat * R) * Math.cos(b.lat * R) * Math.sin((b.lon - a.lon) * R / 2) ** 2;
  return 7917.6 * Math.asin(Math.sqrt(h));
}
export const feet = m => (Math.round(m * 3.28084 / 10) * 10).toLocaleString('en-US') + ' ft';

/** One JSON file, fetched once. null if it can't be had; asking again after a failure tries again. */
const files = new Map();
export function data(path) {
  if (!files.has(path)) {
    files.set(path, fetch(path).then(r => r.ok ? r.json() : null).catch(() => null).then(d => { if (d == null) files.delete(path); return d; }));
  }
  return files.get(path);
}
export const mapMeta = date => data(`/snow/data_10m/${date}/snowline.json`);
export async function snotelSeason(year, currentYear) {
  return (await data(`/snow/data/snotel_season_${year}.json`)) || (year === currentYear ? data('/snow/data/snotel_season.json') : null);
}
