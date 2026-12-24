# Snowline plan

The current state of Snowline and the open work. Read this first; update it when
something here changes. Older history is in `git log` and `docs/release-log.md`.

**Last checked against the code:** 2026-12-24 (site and workflows; the rest 2026-11-21).

## What it is

A free, open-source daily snow-cover map of SW Montana, live at
[line.itogeospatial.com/snow](https://line.itogeospatial.com/snow). Sentinel-2
imagery in, a snow / ground / cloud map out, checked against SNOTEL every pass.

Direction (Ian): free and not for sale; no trip-planning features; use a free
hosted source before building or hosting a layer ourselves; not an avalanche
forecast.

## State on 2026-11-21

- All four workflows ran green for the previous four days. `tools/release_check.py`
  passed 17 of 17 against production.
- 90 maps listed (2025-10-03 to 2026-11-20), 33 of them this season.
- This season the map agrees with SNOTEL on 264 of 314 station checks (84%):
  40 missed snow, 10 false snow (summed from `site/data/snotel_agreement.json`).
- Wind: 73 stations in `stations_7d.json`.

## How it runs

| Workflow | Schedule (UTC) | Does | Writes |
|---|---|---|---|
| `snowline-daily.yml` | 11:00 | Pass list, SNOTEL season, Mesonet snow depth, snow timeline (Mondays), then triggers imagery, files site feedback as issues, runs `release_check.py` | Commits `snowline/site/data/` to `main` |
| `snowline-process-imagery.yml` | 13:00, and when the daily job triggers it | Every unprocessed pass over 10% of the area in the last 10 days: `update_date.sh` (fetch, classify, COGs, R2 upload), SNOTEL agreement, composites, terrain and range stats, STAC, R2 prune | Tiles to R2. Commits `data_10m/dates.json`, `data_10m/*/snowline.json`, `data/snotel_agreement.json`, `data/terrain_stats.json`, `data/range_stats.json`, `stac/` to `main` |
| `snowline-wind.yml` | hourly at :25 | `fetch_wind.py --upload`: RTMA wind grid and station wind | R2 `wind/` only, nothing in git |

GitHub starts scheduled jobs late. The daily commit usually lands 17:00 to 19:30
UTC, and the hourly wind job has been firing about every 5 hours.

Cloudflare Pages deploys `main` on every push, bot commits included. Tiles and
wind are read from R2 by `_worker.js` at the repository root and are not part
of the deploy.

- Season: Oct 1 to May 31 (`lib/aoi.py`). Off-season passes are not processed,
  listed or stored.
- Area: bbox `(-112.6, 44.55, -109.0, 46.35)`, 12 MGRS tiles (`lib/aoi.py`).
- Classifier: v2 in `process_tiles.py`. NDSI >= 0.4 or SCL 11, then a second
  pass adds forest pixels above the day's snow line with NDFSI >= 0.39. Bench
  and reasoning: `docs/snow-classifier.md`.
- R2 pruning: every snow map is kept; true colour is kept for this season
  (`prune_r2.py` flags in the imagery workflow).

## Site (`snowline/site/`)

Rebuilt 2026-12-24 (Ian: "simple easy to use", works on every phone). Plain HTML,
CSS and ES modules in `app/`, no build step. The map is MapLibre on OpenFreeMap and
AWS Terrain Tiles, so there is no Mapbox token or bill. Four menu items: Map, Ranges
(with "By elevation", `terrain.html`), Webcams, About (`methods.html`, with "Data",
`metadata.html`). Old addresses and `#date=`, `#map=`, `#view=latest` links still work.

| Page | What |
|---|---|
| `index.html` | The map and one panel (a bottom sheet on phones). Opens on the newest pass, filled from the last 10 days when that pass saw under half the area. Tapping a station, webcam, wind arrow or any spot opens it in the panel. |
| `range.html` | One range (GNFAC forecast zone) at a time, with an overview of all of them |
| `terrain.html` | Snow by elevation band and slope direction |
| `webcam.html` | Webcams by area (`app/cams.js`) |
| `methods.html` | What the map shows, what it can't see, how it is made |
| `metadata.html` | Stations, passes, history, downloads |

**Memory.** Tiles are 4000 x 3000, 48 MB each decoded. `app/imagery.js` decodes one at
a time into one canvas. Measured 2026-12-24, headless Chrome at phone size, all page
and graphics processes: old map 1,822 MB at peak, new map 306 MB (blank tab about
100). Stepping through 16 days of photos stays at 350 to 373 MB. Not yet measured on
a real phone.

**Alignment.** The old map stretched each lon/lat image between its corners, which put
the middle of each image about 200 m off north to south. `imagery.js` re-spaces the
rows; `tests/site.test.mjs` checks it. The data and the SNOTEL check were never affected.

**Removed in the rebuild:** the satellite-orbit animation, "draw an area to request",
the "most recent composite" view that keeps newer cloud (the clear one stays as "See
past the clouds"), the usual-snow and forest layers (both cover only the old, smaller
area), and the dark and satellite base maps. The data files and scripts are still here.

## Open work

- **Try it on real phones**: the crash fix is measured in a desktop browser at phone size
  (above), in Chrome and Safari's engine. Mark had the crash fix; tell him it's done here.
- **Rebuild older composites.** Until 2026-12-24 `build_composite.py` dropped any part of the
  area the day's own pass missed (16 days, usually the eastern third). Fixed; the imagery job
  rebuilds the last 12 days by itself. Older days need the job run by hand with
  `--recent`. Until then the site hatches the gap and counts it as not seen.
- **Wind cadence**: the hourly cron runs about every 5 hours. Undecided whether
  to move the trigger off GitHub.
- **Ridge wind stations** (Bridger, Lone Peak) are only on Synoptic, which needs
  a token. Not set up.
- **Mesonet snow depth is slow.** In Nov-Dec 2026 it used 846-878 s of the daily job's
  900 s on most days, so nothing was saved. Since 2026-12-24 it stops at 150 s and keeps
  old readings for stations it didn't reach; `release_check.py` fails if the file is 4 days old.
- **Forced reprocess since 2026-10-01** was requested on 2026-10-16 after the
  area and classifier changed. Not confirmed done.
- Failure-mode example images for `methods.html`: not done.
- Lighthouse on a real phone: not measured.
- HLS (Landsat + Sentinel-2) for more frequent coverage: deferred, not planned.

## Not in git

Tiles (`*.webp`, `*.tif`) live in R2 bucket `snowline-tiles`. The imagery cache
is `snowline/cache/`. Both are git-ignored. A fresh clone has metadata for every
map but no pixels; see CONTRIBUTING.md for the local preview.
