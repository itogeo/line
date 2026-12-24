// Satellite images without the memory.
//
// One day is 6 images of 4000 x 3000 per layer: 288 MB decoded, 576 MB with the
// photo, and phones killed the page. Here images are decoded ONE at a time and
// painted into a single canvas sized for the screen; zoomed in, a second canvas
// holds just the part on screen at full detail.
//
// The images are plain lon/lat grids and the map is Web Mercator, so rows are
// re-spaced while painting. (Stretching an image between its corners put the
// middle of each one about 200 m off, north to south.)

const RAD = Math.PI / 180;
export const mercY = lat => Math.log(Math.tan(Math.PI / 4 + lat * RAD / 2));
export const mercLat = y => (2 * Math.atan(Math.exp(y)) - Math.PI / 2) / RAD;
export const heightFor = (b, width) => Math.max(1, Math.round(width * (mercY(b.north) - mercY(b.south)) / ((b.east - b.west) * RAD)));
export const corners = b => [[b.west, b.north], [b.east, b.north], [b.east, b.south], [b.west, b.south]];
export function overlap(a, b) {
  const r = { west: Math.max(a.west, b.west), east: Math.min(a.east, b.east), south: Math.max(a.south, b.south), north: Math.min(a.north, b.north) };
  return r.east > r.west && r.north > r.south ? r : null;
}
export const union = list => list.reduce((a, b) => ({ west: Math.min(a.west, b.west), south: Math.min(a.south, b.south), east: Math.max(a.east, b.east), north: Math.max(a.north, b.north) }));

/** Where to copy pixels: strips of the target (whole pixels) and the source rows that belong in each. */
export function strips(img, imgBounds, target, W, H, stripPx = 8) {
  const part = overlap(imgBounds, target);
  if (!part) return null;
  const yN = mercY(target.north), yS = mercY(target.south);
  const X = lon => (lon - target.west) / (target.east - target.west) * W;
  const Y = lat => (yN - mercY(lat)) / (yN - yS) * H;
  const x0 = Math.round(X(part.west)), x1 = Math.round(X(part.east)), y0 = Math.round(Y(part.north)), y1 = Math.round(Y(part.south));
  if (x1 <= x0 || y1 <= y0) return null;
  const clamp = (v, hi) => Math.max(0, Math.min(hi, v));
  const lonAt = x => target.west + x / W * (target.east - target.west);
  const latAt = y => mercLat(yN - y / H * (yN - yS));
  const col = x => clamp((lonAt(x) - imgBounds.west) / (imgBounds.east - imgBounds.west) * img.width, img.width);
  const row = y => clamp((imgBounds.north - latAt(y)) / (imgBounds.north - imgBounds.south) * img.height, img.height);
  const out = [];
  for (let y = y0; y < y1; y += stripPx) { const e = Math.min(y1, y + stripPx); out.push({ y, h: e - y, sy: row(y), sh: row(e) - row(y) }); }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0, sx: col(x0), sw: col(x1) - col(x0), rows: out };
}

/** Width and height from a WebP header, so a part can be decoded without decoding it all. */
export function webpSize(buf) {
  const v = new DataView(buf), tag = o => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (v.byteLength < 30 || tag(0) !== 'RIFF' || tag(8) !== 'WEBP') return null;
  const u24 = o => v.getUint16(o, true) | v.getUint8(o + 2) << 16;
  const kind = tag(12);
  if (kind === 'VP8X') return { width: u24(24) + 1, height: u24(27) + 1 };
  if (kind === 'VP8L') { const b = v.getUint32(21, true); return { width: (b & 0x3fff) + 1, height: (b >>> 14 & 0x3fff) + 1 }; }
  if (kind === 'VP8 ') return { width: v.getUint16(26, true) & 0x3fff, height: v.getUint16(28, true) & 0x3fff };
  return null;
}

// Everything that decodes an image waits its turn here.
let turn = Promise.resolve();
function oneAtATime(job) {
  const p = turn.then(job);
  turn = p.catch(() => {});
  return p;
}

async function bytes(url, signal) {
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.blob();
}

/** Paint images into a canvas showing `bounds`. onStep runs after each image, so the map fills in as it goes.
 *  `recolor(pixels, x, y, width)` can change what was just painted. Returns the number of images that failed. */
export async function paint(canvas, images, bounds, { smooth = true, recolor, onStep, signal } = {}) {
  // willReadFrequently keeps the canvas off the GPU. Painted on the GPU, Chrome held on to
  // every decoded photo: +50 MB for each day viewed (measured 2026-12-24).
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const wanted = images.filter(i => overlap(i.bounds, bounds));
  let failed = 0;
  for (const im of wanted) {
    if (signal?.aborted) return failed;
    try {
      const blob = await bytes(im.url, signal);
      await oneAtATime(async () => {
        if (signal?.aborted) return;
        const size = webpSize(await blob.slice(0, 40).arrayBuffer());
        const s = size && strips(size, im.bounds, bounds, canvas.width, canvas.height);
        if (size && !s) return;
        // Only the part we need, when it is a small part.
        const crop = s && s.sw * (s.rows.at(-1).sy + s.rows.at(-1).sh - s.rows[0].sy) < size.width * size.height * 0.6;
        const cx = crop ? Math.floor(s.sx) : 0, cy = crop ? Math.floor(s.rows[0].sy) : 0;
        const cw = crop ? Math.min(size.width, Math.ceil(s.sx + s.sw) + 1) - cx : 0;
        const ch = crop ? Math.min(size.height, Math.ceil(s.rows.at(-1).sy + s.rows.at(-1).sh) + 1) - cy : 0;
        const bmp = crop ? await createImageBitmap(blob, cx, cy, cw, ch) : await createImageBitmap(blob);
        try {
          const p = s || strips(bmp, im.bounds, bounds, canvas.width, canvas.height);
          if (!p || signal?.aborted) return;
          ctx.imageSmoothingEnabled = smooth;
          ctx.imageSmoothingQuality = 'medium';
          if (!im.over) ctx.clearRect(p.x, p.y, p.w, p.h);
          // To the right width once, every row kept, then the rows to their places. Cutting each strip from the
          // full image made Safari pay for all 12 megapixels every time: 22 s for a day with its photo, against 6 this way (2026-12-24).
          const top = Math.floor(p.rows[0].sy), tall = Math.ceil(p.rows.at(-1).sy + p.rows.at(-1).sh) - top;
          const mid = document.createElement('canvas');
          mid.width = p.w; mid.height = tall;
          const m = mid.getContext('2d', { willReadFrequently: true });
          m.imageSmoothingEnabled = smooth; m.imageSmoothingQuality = 'medium';
          m.drawImage(bmp, p.sx - cx, top - cy, p.sw, tall, 0, 0, p.w, tall);
          for (const r of p.rows) ctx.drawImage(mid, 0, r.sy - top, p.w, r.sh, p.x, r.y, p.w, r.h);
          mid.width = mid.height = 0;
          if (recolor) {
            const px = ctx.getImageData(p.x, p.y, p.w, p.h);
            recolor(px.data, p.x, p.y, p.w);
            ctx.putImageData(px, p.x, p.y);
          }
        } finally { bmp.close(); }
      });
      onStep?.();
    } catch (e) {
      if (signal?.aborted) return failed;
      failed++;
      // Never leave another day's picture where this one should be.
      const p = strips({ width: 1, height: 1 }, im.bounds, bounds, canvas.width, canvas.height);
      if (p && !im.over) { ctx.clearRect(p.x, p.y, p.w, p.h); onStep?.(); }
    }
  }
  return failed;
}

/** Snow classes to map colours: ice blue snow, grey cloud, hatching where nothing was seen, clear ground. */
export function snowColors(d, x0, y0, w) {
  for (let i = 0, n = 0; i < d.length; i += 4, n++) {
    const a = d[i + 3];
    if (a === 0) continue;
    if (a > 180) { d[i] = 48; d[i + 1] = 170; d[i + 2] = 250; d[i + 3] = 215; }                       // snow
    else if (a > 140 || (a > 80 && a < 110)) { d[i] = 128; d[i + 1] = 130; d[i + 2] = 140; d[i + 3] = 200; }  // cloud
    else {                                                                                             // not seen
      const on = (x0 + n % w + y0 + (n / w | 0)) % 12 < 2;
      d[i] = 45; d[i + 1] = 55; d[i + 2] = 72; d[i + 3] = on ? 150 : 70;
    }
  }
}

/** Hatch the parts of the canvas no image covers, so a gap never looks like bare ground. */
export function hatchGaps(canvas, images, bounds) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const gaps = new Path2D();
  gaps.rect(0, 0, canvas.width, canvas.height);
  for (const im of images) {
    const p = strips({ width: 1, height: 1 }, im.bounds, bounds, canvas.width, canvas.height);
    if (p) gaps.rect(p.x, p.y, p.w, p.h);
  }
  const tile = document.createElement('canvas');
  tile.width = tile.height = 12;
  const t = tile.getContext('2d'), px = t.createImageData(12, 12);
  for (let i = 3; i < px.data.length; i += 4) px.data[i] = 60;   // "not seen"
  snowColors(px.data, 0, 0, 12);
  t.putImageData(px, 0, 0);
  ctx.save();
  ctx.clip(gaps, 'evenodd');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = ctx.createPattern(tile, 'repeat');
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.restore();
}

/** The class of one spot on one image, by its alpha. null if the image can't be read. */
export async function alphaAt(image, lon, lat) {
  try {
    const blob = await bytes(image.url), b = image.bounds;
    return await oneAtATime(async () => {
      const size = webpSize(await blob.slice(0, 40).arrayBuffer());
      const x = Math.min(size.width - 1, Math.floor((lon - b.west) / (b.east - b.west) * size.width));
      const y = Math.min(size.height - 1, Math.floor((b.north - lat) / (b.north - b.south) * size.height));
      const bmp = await createImageBitmap(blob, x, y, 1, 1);
      const c = document.createElement('canvas');
      c.width = c.height = 1;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0);
      bmp.close();
      return ctx.getImageData(0, 0, 1, 1).data[3];
    });
  } catch (e) { return null; }
}

const small = () => Math.min(screen.width, screen.height) < 700;
const NATIVE = 1 / 0.0003;                       // image pixels per degree
const baseWidth = () => small() ? 1536 : 3072;   // whole area
const detailMax = () => small() ? 1536 : 2560;   // longest side of the zoomed-in part

/** One image layer on a map: a canvas for the whole area, and one for the view when zoomed in. */
export class ImageLayer {
  constructor(map, id, { smooth = true, recolor, opacity = 1, before } = {}) {
    Object.assign(this, { map, id, smooth, recolor, opacity, before, images: null, on: false, failed: 0 });
    this.base = { canvas: null, bounds: null, key: '' };
    this.detail = { canvas: null, bounds: null, key: '' };
    map.on('move', () => { if (this.detail.bounds) this.swap(); });
    map.on('moveend', () => { clearTimeout(this.timer); this.timer = setTimeout(() => this.refine(), 150); });
  }

  /** Show these images (from layersFor), or nothing. Resolves when they are painted.
   *  With an area, the parts of it that no image covers are hatched. */
  async show(images, area) {
    this.stop?.abort();
    this.stopDetail?.abort();
    const stop = this.stop = new AbortController();
    this.on = !!images?.length;
    if (!this.on) { this.drop(this.detail, '-d'); this.drop(this.base, ''); this.images = null; return; }
    this.images = images;
    this.area = area;
    this.drop(this.detail, '-d');
    const bounds = area || union(images.map(i => i.bounds)), key = images.map(i => i.url).join();
    if (this.base.key !== key) {
      const w = Math.min(baseWidth(), Math.round((bounds.east - bounds.west) * NATIVE));
      this.fit(this.base, '', bounds, w);
      this.base.key = '';
      if (area) { hatchGaps(this.base.canvas, images, bounds); this.refresh(''); }
      this.failed = await paint(this.base.canvas, images, bounds, { smooth: this.smooth, recolor: this.recolor, signal: stop.signal, onStep: () => this.refresh('') });
      if (stop.signal.aborted) return;
      if (!this.failed) this.base.key = key;
    }
    await this.refine();
  }

  /** Zoomed in past what the whole-area canvas can show: paint just this view, sharper. */
  async refine() {
    if (!this.on || !this.base.canvas) return;
    const v = this.map.getBounds(), c = this.map.getContainer(), all = this.base.bounds;
    const pxPerDeg = c.clientWidth * Math.min(devicePixelRatio || 1, 2) / (v.getEast() - v.getWest());
    if (pxPerDeg < this.base.canvas.width / (all.east - all.west) * 1.3 || this.map.getPitch() > 30) { this.drop(this.detail, '-d'); return; }
    const view = overlap({ west: v.getWest(), east: v.getEast(), south: v.getSouth(), north: v.getNorth() }, all);
    if (!view) return;
    const d = this.detail.bounds;
    if (d && this.detail.zoom === Math.round(this.map.getZoom() * 2) && d.west <= view.west && d.east >= view.east && d.south <= view.south && d.north >= view.north) return;
    const mx = (view.east - view.west) * 0.2, my = (view.north - view.south) * 0.2;
    const b = overlap({ west: view.west - mx, east: view.east + mx, south: view.south - my, north: view.north + my }, all);
    let w = Math.round((b.east - b.west) * Math.min(NATIVE, pxPerDeg));
    const h = heightFor(b, w), max = detailMax();
    if (Math.max(w, h) > max) w = Math.round(w * max / Math.max(w, h));
    this.stopDetail?.abort();
    const stop = this.stopDetail = new AbortController();
    const next = { canvas: null };
    next.canvas = document.createElement('canvas');
    next.canvas.width = w; next.canvas.height = heightFor(b, w);
    if (this.area) hatchGaps(next.canvas, this.images, b);
    await paint(next.canvas, this.images, b, { smooth: this.smooth, recolor: this.recolor, signal: stop.signal });
    if (stop.signal.aborted || !this.on) { next.canvas.width = 0; return; }
    this.drop(this.detail, '-d');
    this.detail = { canvas: next.canvas, bounds: b, zoom: Math.round(this.map.getZoom() * 2) };
    this.mount(this.detail, '-d');
    this.swap();
  }

  // Sharp or coarse, never both: stacked, they would double the colour. The
  // sharp one shows while it covers the whole view.
  swap() {
    const d = this.detail.bounds, v = this.map.getBounds(), a = this.base.bounds;
    if (!a) return;
    const sharp = !!d && [['west', v.getWest(), 1], ['south', v.getSouth(), 1], ['east', v.getEast(), -1], ['north', v.getNorth(), -1]]
      .every(([k, x, sign]) => (x - d[k]) * sign >= -1e-9 || Math.abs(d[k] - a[k]) < 1e-9);
    for (const [s, on] of [['', !sharp], ['-d', sharp]]) {
      if (this.map.getLayer(this.id + s)) this.map.setPaintProperty(this.id + s, 'raster-opacity', on ? this.opacity : 0);
    }
  }
  setOpacity(o) { this.opacity = o; this.swap(); }

  fit(slot, suffix, bounds, w) {
    const h = heightFor(bounds, w), b = slot.bounds;
    const same = slot.canvas && slot.canvas.width === w && slot.canvas.height === h && JSON.stringify(b) === JSON.stringify(bounds);
    if (!same) {
      this.drop(slot, suffix);
      slot.canvas = document.createElement('canvas');
      slot.canvas.width = w; slot.canvas.height = h;
      slot.bounds = bounds;
    }
    this.mount(slot, suffix);
  }
  mount(slot, suffix) {
    const id = this.id + suffix, m = this.map;
    if (!m.getSource(id)) m.addSource(id, { type: 'canvas', canvas: slot.canvas, coordinates: corners(slot.bounds), animate: false });
    if (!m.getLayer(id)) m.addLayer({ id, type: 'raster', source: id, paint: { 'raster-opacity': this.opacity, 'raster-fade-duration': 0, 'raster-resampling': 'linear' } }, [this.before].flat().find(l => l && m.getLayer(l)));
  }
  refresh(suffix) { const s = this.map.getSource(this.id + suffix); if (s) { s.play(); s.pause(); } }
  drop(slot, suffix) {
    const id = this.id + suffix, m = this.map;
    if (m.getLayer(id)) m.removeLayer(id);
    if (m.getSource(id)) m.removeSource(id);
    if (slot.canvas) slot.canvas.width = slot.canvas.height = 0;   // iOS frees canvas memory on resize, not on garbage collection
    slot.canvas = slot.bounds = null; slot.key = '';
    if (suffix === '-d') this.swap();
  }
}
