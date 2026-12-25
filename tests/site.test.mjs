// The site's rules: node --test tests/*.test.mjs   (no install, no network)
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const A = '../snowline/site/app/';
const D = await import(A + 'dates.js'), S = await import(A + 'snow.js'), I = await import(A + 'imagery.js'), W = await import(A + 'wind.js');
const site = new URL('../snowline/site/', import.meta.url);
const json = p => JSON.parse(readFileSync(new URL(p, site)));

test('seasons run October to May', () => {
  assert.deepEqual(D.seasonOf('2026-10-01'), { year: 2026, label: '2026–27', start: '2026-10-01', end: '2027-05-31' });
  assert.equal(D.seasonOf('2027-05-31').year, 2026);
  assert.equal(D.seasonOf('2026-09-30').year, 2025);
  assert.equal(D.seasonMonths(D.seasonOf('2026-12-01')).join().slice(0, 32), '2026-10-01,2026-11-01,2026-12-01');
  assert.equal(D.seasonMonths(D.seasonOf('2026-12-01')).at(-1), '2027-05-01');
});
test('today is the day in Montana', () => assert.equal(D.today(new Date('2026-12-25T05:00:00Z')), '2026-12-24'));
test('ages in plain words', () => {
  assert.equal(D.ago('2026-12-24', '2026-12-24'), 'today');
  assert.equal(D.ago('2026-12-23', '2026-12-24'), 'yesterday');
  assert.equal(D.ago('2026-12-22', '2026-12-24'), '2 days ago');
});

const hist = (...v) => v.map(([date, depth_in]) => ({ date, depth_in }));
test('a reading is never from the future, never empty, never too old', () => {
  const h = hist(['2026-12-10', 5], ['2026-12-12', null], ['2026-12-20', 9]);
  assert.equal(S.readingAt(h, '2026-12-13').depth_in, 5);
  assert.equal(S.readingAt(h, '2026-12-19'), null);
  assert.equal(S.readingAt(h, '2026-12-20').depth_in, 9);
  assert.equal(S.readingAt([], '2026-12-20'), null);
});
test('weekly change compares the same stations on both days', () => {
  const st = [{ id: 'a', history: hist(['2026-12-13', 10], ['2026-12-20', 14]) }, { id: 'b', history: hist(['2026-12-20', 50]) }];
  const r = S.regionDepth(st, '2026-12-20');
  assert.equal(r.depth, 32); assert.equal(r.change7, 4); assert.equal(r.pctUsual, null);
});
test('when today has no reading yet, yesterday is compared with its own week', () => {
  const st = [{ id: 'a', history: hist(['2026-12-16', 24], ['2026-12-17', 25], ['2026-12-23', 36]) }];
  const n = { normals: { a: { '12-23': { median: 30 }, '12-24': { median: 40 } } } };
  const r = S.regionDepth(st, '2026-12-24', n);
  assert.equal(r.change7, 12); assert.equal(r.pctUsual, 120);
});
test('percent of usual is hidden while the median is near zero', () => {
  const st = [{ id: 'a', history: hist(['2026-12-20', 10]) }], n = m => ({ normals: { a: { '12-20': { median: m } } } });
  assert.equal(S.regionDepth(st, '2026-12-20', n(20)).pctUsual, 50);
  assert.equal(S.regionDepth(st, '2026-12-20', n(1)).pctUsual, null);
});
test('passes repeat every 10 days', () => {
  const rows = [{ dt: '2026-12-15', aoi_cover_pct: 80 }, { dt: '2026-12-22', aoi_cover_pct: 100 }, { dt: '2026-12-16', aoi_cover_pct: 2 }];
  assert.deepEqual(S.nextPasses(rows, '2026-12-24').map(p => [p.date, p.pct]), [['2026-12-25', 80], ['2027-01-01', 100], ['2027-01-04', 80]]);
});
test('every published map can be drawn', () => {
  for (const d of json('data_10m/dates.json').dates) {
    const m = json(`data_10m/${d}/snowline.json`), l = S.layersFor(m);
    assert.ok(l.snow.length, d);
    for (const f of [...l.snow, ...l.photo]) assert.ok(f.url.endsWith('.webp') && f.bounds.east > f.bounds.west, d);
    if (S.canFill(m)) assert.ok(S.layersFor(m, true).snow.every(f => /latest_/.test(f.url)), d);
  }
});
test('a pass that saw little opens filled in, when it can be', () => {
  const latest = { chunks: [{}] };
  assert.equal(S.fillByDefault({ coverage_pct: 11, latest }), true);
  assert.equal(S.fillByDefault({ coverage_pct: 60, latest }), false);
  assert.equal(S.fillByDefault({ coverage_pct: 11 }), false);
});
test('a composite missing a third of the area does not claim to cover it', () => {
  const b = (w, e) => ({ west: w, east: e, south: 0, north: 1 });
  const meta = { bounds: b(0, 3), coverage_pct: 11, latest: { coverage_pct: 90, snow_cover_pct: 50, chunks: [{ bounds: b(0, 1) }, { bounds: b(1, 2) }] } };
  assert.equal(Math.round(S.cover(meta, true).seen), 60);
  assert.equal(S.cover(meta).seen, 11);
});
test('photos older than the last full pass are not fetched', () => {
  const src = ['2026-12-22', '2026-12-20', '2026-12-17'].map(date => ({ date, pct_of_seen: 5 }));
  assert.deepEqual(S.photoDays('2026-12-23', src, { '2026-12-23': [11, 11], '2026-12-22': [100, 60] }), ['2026-12-22', '2026-12-23']);
  assert.deepEqual(S.photoDays('2026-12-23', src, {}), ['2026-12-17', '2026-12-20', '2026-12-22', '2026-12-23']);
});
test('only snow is painted blue', () => {
  const px = new Uint8ClampedArray([100, 210, 255, 200, 0, 0, 0, 0, 100, 100, 110, 160, 0, 0, 0, 60]);
  I.snowColors(px, 0, 0, 4);
  assert.ok(px[2] > px[0] * 3);                          // snow is blue
  assert.equal(px[7], 0);                                // ground stays clear
  assert.ok(Math.abs(px[8] - px[10]) < 20);              // cloud is grey
  assert.ok(px[15] > 0);                                 // unseen is marked, never left looking like bare ground
});

test('the page and the pipeline agree on the mapped area', async () => {
  const src = readFileSync(new URL('app/basemap.js', site), 'utf8').match(/AREA = \{ west: (.+?), south: (.+?), east: (.+?), north: (.+?) \}/).slice(1).map(Number);
  assert.deepEqual(src, json('data/sat_availability.json').aoi.bbox);
});
const area = { west: -112.6, south: 44.55, east: -109, north: 46.35 };
test('image rows land on their true latitude', () => {
  const img = { width: 4000, height: 3000 }, b = { west: -112.6, south: 44.55, east: -111.4, north: 45.45 };
  const W0 = 3072, H = I.heightFor(area, W0), s = I.strips(img, b, area, W0, H);
  const yN = I.mercY(area.north), yS = I.mercY(area.south);
  for (const r of s.rows) {
    const lat = I.mercLat(yN - r.y / H * (yN - yS)), lonLatRow = (b.north - lat) / 0.9 * 3000;
    assert.ok(Math.abs(r.sy - Math.max(0, lonLatRow)) < 0.01);
  }
  // The old way, straight between the corners, was this far off in the middle:
  const mid = I.mercLat((I.mercY(b.north) + I.mercY(b.south)) / 2) - 45;
  assert.ok(Math.abs(mid) * 111000 > 150 && Math.abs(mid) * 111000 < 250);
});
test('images meet without a gap or an overlap', () => {
  const img = { width: 4000, height: 3000 }, H = I.heightFor(area, 1536);
  const at = (c, r) => I.strips(img, { west: -112.6 + 1.2 * c, east: -111.4 + 1.2 * c, north: 46.35 - 0.9 * r, south: 45.45 - 0.9 * r }, area, 1536, H);
  assert.equal(at(0, 0).x + at(0, 0).w, at(1, 0).x);
  assert.equal(at(0, 0).y + at(0, 0).h, at(0, 1).y);
  assert.equal(at(2, 1).x + at(2, 1).w, 1536); assert.equal(at(2, 1).y + at(2, 1).h, H);
  assert.equal(I.strips(img, { west: -100, east: -99, north: 46, south: 45 }, area, 1536, H), null);
});
test('image size is read from the file header', () => {
  const b = readFileSync(new URL('data/terrain_classes.webp', site)), m = json('data/terrain_classes.json');
  assert.deepEqual(I.webpSize(b.buffer.slice(b.byteOffset, b.byteOffset + 40)), { width: m.width, height: m.height });
});
test('wind summary finds the strongest gust and where it blew from', () => {
  const now = Date.parse('2026-12-24T12:00Z');
  const s = { obs: [['2026-12-20T00:00Z', 60, 90, 90], ['2026-12-24T10:00Z', 10, 30, 270], ['2026-12-24T11:00Z', 12, null, 270]] };
  const r = W.summary(s, 48, now);
  assert.equal(r.gust.mph, 30); assert.equal(r.from, 'west'); assert.equal(r.rows.length, 2);
  assert.equal(W.summary({ obs: [] }, 48, now), null);
});

const T = await import(A + 'timeline.js'), C = await import(A + 'cam-ui.js'), R = await import(A + 'ranges.js');
const strip = extra => T.timelineDays({ season: D.seasonOf('2026-12-24'), dates: ['2026-12-18', '2026-12-22', '2026-12-23'], stats: { '2026-12-22': [100, 60] },
  passes: [{ dt: '2026-12-21' }, { dt: '2026-12-22' }], next: [{ date: '2026-12-25', pct: 81 }], today: '2026-12-24', ...extra });
test('the timeline marks maps, cloudy passes, today and passes to come', () => {
  const days = strip(), kind = d => days.find(x => x.date === d)?.kind;
  assert.equal(days[0].date, '2026-10-01'); assert.equal(days.at(-1).date, '2027-01-03');           // ten days past today
  assert.deepEqual(['2026-12-21', '2026-12-22', '2026-12-24', '2026-12-25'].map(kind), ['cloudy', 'map', '', 'next']);
  assert.ok(days.find(x => x.date === '2026-12-24').today);
  assert.equal(strip({ season: D.seasonOf('2026-01-01') }).at(-1).date, '2026-05-31');               // a past season is shown whole
});
test('a tap anywhere on the timeline picks the closest day with a map', () => {
  const days = strip(), i = days.find(d => d.date === '2026-12-18').i;
  assert.equal(T.nearestMap(days, i + 1.2).date, '2026-12-18');
  assert.equal(T.nearestMap(days, i + 60).date, '2026-12-23');
  assert.equal(T.nearestMap([], 3), null);
});
test('day numbers never touch, and the chosen day always has one', () => {
  const days = strip(), got = T.dayLabels(days, 10, '2026-12-22').map(d => d.date);
  assert.ok(got.includes('2026-12-22') && !got.includes('2026-12-23'));
  for (const a of got) for (const b of got) assert.ok(a === b || Math.abs(D.daysBetween(a, b)) * 10 >= 21);
});
test('a webcam picture says when it was taken, and old ones say so', () => {
  const now = Date.parse('2026-12-24T20:00:00Z'), t = s => C.taken(s, now);
  assert.deepEqual(t('2026-12-24T19:52:00Z'), { text: '12:52 PM, 8 min ago', old: false });
  assert.deepEqual(t('2026-12-24T15:00:00Z'), { text: '8:00 AM, 5 hours ago', old: true });
  assert.deepEqual(t('2026-10-21T19:11:00Z'), { text: 'Oct 21, 1:11 PM', old: true });
  assert.deepEqual(t(null), { text: '', old: false });
});
test('every camera is on the map once', () => {
  assert.equal(C.SPOTS.reduce((n, s) => n + s.cams.length, 0), (new Set(C.SPOTS.flatMap(s => s.cams))).size);
  assert.ok(C.SPOTS.every(s => s.title && Number.isFinite(s.lat) && Number.isFinite(s.lon)));
});
test('every snow station is in one range', () => {
  const st = json('data/snotel_season.json').stations.filter(S.isSnotel), groups = R.byRange(st);
  assert.equal(groups.reduce((n, [, l]) => n + l.length, 0), st.length);
});
test('the snow forecast adds up from today on, and an old one is not shown', async () => {
  const F = await import(A + 'forecast.js'), now = Date.parse('2026-12-25T18:00:00Z');
  const d = { generated: '2026-12-25T17:00:00Z', stations: { x: { grid_ft: 7000, days: [{ date: '2026-12-24', snow_in: 9 }, { date: '2026-12-25', snow_in: 1.5 }, { date: '2026-12-26', snow_in: 2 }] } } };
  assert.equal(F.read(d, now).x.total, 3.5);
  assert.equal(F.read(d, now).x.end, '2026-12-26');
  assert.equal(F.read(d, now + 12 * 3600e3), null);
  assert.equal(F.read(null, now), null);
});
const X = await import(A + 'weather.js');
const wx = (...rows) => rows.map(([date, depth_in, swe_in, precip_in, hi_f, lo_f]) => ({ date, depth_in, swe_in, precip_in, hi_f, lo_f }));
test('new snow is the rise in depth, and a rise with no new water is not snow', () => {
  const h = wx(['2026-12-18', 10, 2, 3], ['2026-12-19', 14, 2.4, 3.4, 30, 12], ['2026-12-20', 12, 2.4, 3.4], ['2026-12-21', 14, 2.4, 3.4], ['2026-12-22', 15, 2.4, 3.5], ['2026-12-23', null, null, null, 5, -9]);
  const m = X.measured(h);
  assert.deepEqual(['19', '20', '21', '22', '23'].map(d => m[`2026-12-${d}`].snow), [4, 0, 0, 1, null]);   // rise, settling, sensor noise, gauge only, no reading
  assert.equal(m['2026-12-18'].snow, null);                                                                 // no day before it
  assert.equal(X.past(h, '2026-12-24', 3).snow, 1); assert.equal(X.past(h, '2026-12-24', 3).end, '2026-12-22');   // ends at the newest reading
  assert.equal(X.past(h, '2026-12-22', 7), null);                                                           // too few days to add up
  assert.equal(X.past(h, '2026-12-28', 1), null);
});
test('a station shows measured days, then forecast days, and never a forecast on an old map', () => {
  const h = Array.from({ length: 20 }, (_, i) => ({ date: D.addDays('2026-12-04', i), depth_in: 10 + i, swe_in: 1 + i / 10, hi_f: 40, lo_f: 5 }));   // to Dec 23
  const s = { elevation_ft: 8000, history: h }, f = { grid_ft: 7000, end: '2026-12-26', days: ['2026-12-24', '2026-12-25', '2026-12-26'].map(date => ({ date, snow_in: 2, water_in: 0.1 })) };
  const now = X.strip(s, '2026-12-24', f), old = X.strip(s, '2026-12-15', null), n = (t, r) => (t.match(r) || []).length;
  assert.equal(n(now, /class="ahead( on)?" title/g), 3); assert.equal(n(now, /title="/g), 9);
  assert.match(now, /Forecast to Sat, Dec 26<\/th><td>6″<\/td><td>0\.3″/); assert.match(now, /1,000 ft lower/);
  assert.ok(!/forecast/i.test(old)); assert.match(old, /Next 7 days<\/th><td>7″/);
  assert.equal(X.strip({ elevation_ft: 1, history: [] }, '2026-12-15', null), '');
});
test('the timeline carries the average new snow, measured or forecast', () => {
  const st = Array.from({ length: 5 }, (_, i) => ({ id: `${i}`, history: wx(['2026-12-22', 10, 1], ['2026-12-23', 10 + i, 1.5]) }));
  const by = X.byDate(st, Object.fromEntries(st.map(s => [s.id, { days: [{ date: '2026-12-24', snow_in: 3 }] }])));
  assert.deepEqual(by['2026-12-23'], { snow: 2, ahead: false }); assert.deepEqual(by['2026-12-24'], { snow: 3, ahead: true });
  const d = strip({ snow: by }).find(x => x.date === '2026-12-24');
  assert.equal(d.snow, 3); assert.ok(d.ahead);
});
