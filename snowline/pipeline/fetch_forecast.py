#!/usr/bin/env python3
"""
NOAA's snow and temperature forecast for every snow station (SNOTEL) on the map, about 7 days ahead.

Source: the National Weather Service forecast grid (api.weather.gov, free, no
key, public domain), squares about 2.5 km wide. For each station's square:
new snow and water (6-hour amounts), wind gusts, high and low, by Montana day
from this hour on. A square is an average of its ground, so its height is kept too: where
it is far below the station, the forecast is likely low.

Writes snowline/site/data/wind/snow_7d.json and, with --upload, R2
wind/snow_7d.json, served by the same route as the wind files at
/snow/api/wind/snow_7d.json. Run hourly by snowline-wind.yml.

Usage:
    python snowline/pipeline/fetch_forecast.py            # build locally
    python snowline/pipeline/fetch_forecast.py --upload   # and put in R2 (CI)
    python snowline/pipeline/fetch_forecast.py --test     # check the day sums, no network
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import requests

SITE = Path(__file__).resolve().parents[1] / "site"
OUT = SITE / "data" / "wind" / "snow_7d.json"
LIVE = "https://line.itogeospatial.com/snow/api/wind/snow_7d.json"
NWS = "https://api.weather.gov"
HEADERS = {"User-Agent": "snowline-map/1.0"}
TZ = ZoneInfo("America/Denver")
HOUR = timedelta(hours=1)
MIN_SHARE = 0.8          # fewer stations than this is a failed run: keep the last file


def log(msg):
    print(f"[forecast] {msg}", flush=True)


def get(url):
    """JSON from the NWS, with retries: it answers 500 now and then."""
    for wait in (1, 4, None):
        try:
            r = requests.get(url, headers=HEADERS, timeout=20)
            if r.status_code == 200:
                return r.json()
            why = f"HTTP {r.status_code}"
        except (requests.RequestException, ValueError) as e:
            why = type(e).__name__
        if wait:
            time.sleep(wait)
    raise RuntimeError(why)


def hours(valid_time):
    """The hours of "2026-12-24T16:00:00+00:00/P1DT6H"."""
    start, dur = valid_time.split("/")
    d, h = re.fullmatch(r"P(?:(\d+)D)?(?:T(?:(\d+)H)?)?", dur).groups()
    t = datetime.fromisoformat(start)
    return [t + HOUR * i for i in range(int(d or 0) * 24 + int(h or 0))]


def by_day(snow, gust, now, water=(), temp=()):
    """[{date, snow_in, gust_mph, water_in, hi_f, lo_f}] by Montana day, from this hour to the end of the snow forecast."""
    days = {}
    this_hour = now.replace(minute=0, second=0, microsecond=0)
    for v in snow:
        hs = hours(v["validTime"])
        for t in hs:
            if v["value"] is not None and t >= this_hour:
                d = days.setdefault(t.astimezone(TZ).date().isoformat(), {"snow_in": 0.0, "gust_mph": None})
                d["snow_in"] += v["value"] / len(hs) / 25.4
    for v in gust:
        for t in hours(v["validTime"]):
            d = days.get(t.astimezone(TZ).date().isoformat())
            if d and v["value"] is not None and t >= this_hour:
                d["gust_mph"] = max(d["gust_mph"] or 0, round(v["value"] * 0.621371))
    for v in water:
        hs = hours(v["validTime"])
        for t in hs:
            d = days.get(t.astimezone(TZ).date().isoformat())
            if d and v["value"] is not None and t >= this_hour:
                d["water_in"] = d.get("water_in", 0) + v["value"] / len(hs) / 25.4
    temps = {}
    for v in temp:
        for t in hours(v["validTime"]):
            if v["value"] is not None:
                temps.setdefault(t.astimezone(TZ).date().isoformat(), []).append(v["value"] * 1.8 + 32)
    out = []
    for k, d in sorted(days.items()):
        day = {"date": k, "snow_in": round(d["snow_in"], 2), "gust_mph": d["gust_mph"]}
        if "water_in" in d:
            day["water_in"] = round(d["water_in"], 2)
        if len(temps.get(k, [])) >= 20:      # part of a day has no true high or low
            day |= {"hi_f": round(max(temps[k])), "lo_f": round(min(temps[k]))}
        out.append(day)
    return out


def station(s, square, now):
    if not square:
        square = get(f"{NWS}/points/{s['lat']:.4f},{s['lon']:.4f}")["properties"]["forecastGridData"]
    p = get(square)["properties"]
    days = by_day(p["snowfallAmount"]["values"], p.get("windGust", {}).get("values", []), now,
                  *(p.get(k, {}).get("values", []) for k in ("quantitativePrecipitation", "temperature")))
    if not days:
        raise RuntimeError("no snow amounts")
    e = p["elevation"]
    ft = e["value"] * (3.28084 if e["unitCode"].endswith(":m") else 1)
    return {"grid": square, "grid_ft": round(ft), "updated": p["updateTime"], "days": days}


def build():
    stations = [s for s in json.loads((SITE / "data" / "snotel_season.json").read_text())["stations"] if s["id"].endswith(":SNTL")]
    try:     # a station's square doesn't move: reuse the ones already looked up
        known = {k: v["grid"] for k, v in requests.get(LIVE, headers=HEADERS, timeout=20).json()["stations"].items()}
    except (requests.RequestException, ValueError, KeyError):
        known = {}
    now, out = datetime.now(timezone.utc), {}

    def one(s):
        try:
            return s["id"], station(s, known.get(s["id"]), now)
        except (RuntimeError, KeyError, AttributeError) as e:
            log(f"  {s['name']}: {e!r}")
            return s["id"], None
    with ThreadPoolExecutor(6) as pool:
        out = {k: v for k, v in pool.map(one, stations) if v}
    log(f"{len(out)} of {len(stations)} stations have a forecast")
    return {"generated": now.isoformat(timespec="seconds"), "source": "NOAA National Weather Service forecast grid", "stations": out}, len(stations)


def test():
    now = datetime(2026, 12, 25, 1, 20, tzinfo=timezone.utc)          # 6:20 PM on the 24th in Montana
    snow = [{"validTime": "2026-12-24T18:00:00+00:00/PT6H", "value": 99.0},     # over
            {"validTime": "2026-12-25T00:00:00+00:00/PT6H", "value": 60.96},    # 1 of 6 hours over: 2.0 in left, all on the 24th
            {"validTime": "2026-12-25T06:00:00+00:00/PT6H", "value": 152.4},    # 1 hour on the 24th, 5 on the 25th
            {"validTime": "2026-12-25T12:00:00+00:00/P1D", "value": None}]
    got = by_day(snow, [{"validTime": "2026-12-25T06:00:00+00:00/PT2H", "value": 100}], now)
    assert got == [{"date": "2026-12-24", "snow_in": 3.0, "gust_mph": 62}, {"date": "2026-12-25", "snow_in": 5.0, "gust_mph": 62}], got
    wet = by_day(snow, [], now, [{"validTime": "2026-12-25T06:00:00+00:00/PT6H", "value": 15.24}],
                 [{"validTime": "2026-12-25T07:00:00+00:00/PT12H", "value": -10}, {"validTime": "2026-12-25T19:00:00+00:00/PT12H", "value": 1},
                  {"validTime": "2026-12-25T01:00:00+00:00/PT6H", "value": 5}])
    assert [(d["water_in"], d.get("hi_f"), d.get("lo_f")) for d in wet] == [(0.1, None, None), (0.5, 34, 14)], wet
    assert len(hours("2026-12-24T16:00:00+00:00/P1DT6H")) == 30
    log("day sums ok")


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--upload", action="store_true")
    ap.add_argument("--test", action="store_true")
    args = ap.parse_args()
    if args.test:
        test()
        return 0
    data, wanted = build()
    if len(data["stations"]) < MIN_SHARE * wanted:
        log("ERROR: too few stations; keeping the last forecast")
        return 1
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(data, separators=(",", ":")))
    log(f"{OUT.name}: {OUT.stat().st_size // 1024} KB")
    if args.upload:
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        import sync_r2
        acct, token = os.environ.get("CF_ACCOUNT_ID"), os.environ.get("CF_API_TOKEN")
        if not acct or not token:
            log("CF_ACCOUNT_ID / CF_API_TOKEN not set")
            return 1
        sync_r2.put(acct, token, f"wind/{OUT.name}", OUT)
        log("uploaded to R2")
    return 0


if __name__ == "__main__":
    sys.exit(main())
