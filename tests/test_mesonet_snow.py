"""The daily job must never wait on a slow Mesonet. No network: requests is stubbed."""
import json
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "snowline" / "pipeline")]
import fetch_mesonet_snow as m  # noqa: E402

STATIONS = [{"station": s, "name": s, "latitude": 45.5, "longitude": -111.0, "elevation": 1400} for s in ("a", "b", "c")]


class Reply:
    def __init__(self, body, status=200):
        self.body, self.status_code = body, status

    def json(self):
        return self.body

    def raise_for_status(self):
        pass


@pytest.fixture
def world(monkeypatch, tmp_path):
    clock = {"t": 0.0}
    out = tmp_path / "mesonet_snow.json"
    yesterday = (date.today() - timedelta(days=1)).isoformat()
    out.write_text(json.dumps({"stations": [{"id": "b", "name": "b", "history": [{"date": yesterday, "depth_in": 7.0}]}]}))
    monkeypatch.setattr(m, "OUT", out)
    monkeypatch.setattr(m.time, "monotonic", lambda: clock["t"])

    def run(seconds_each, answer):
        def get(url, params=None, **kw):
            assert kw["timeout"] <= 20
            if url.endswith("/stations/"):
                return Reply(STATIONS)
            clock["t"] += seconds_each
            return answer(params["stations"])
        monkeypatch.setattr(m.requests, "get", get)
        code = m.main()
        return code, clock["t"], {s["id"]: s["history"] for s in json.loads(out.read_text())["stations"]}
    return run


def reading(station):
    now = datetime.now(timezone.utc).timestamp() * 1000
    return Reply([{"station": station, "datetime": now, "Snow Depth [in]": 9.04}])


def test_all_stations_answer(world):
    code, _, st = world(1, reading)
    assert code == 0 and set(st) == {"a", "b", "c"} and st["a"][0]["depth_in"] == 9.0


def test_slow_service_stops_at_the_budget(world):
    code, took, st = world(100, reading)
    assert code == 0 and took <= m.BUDGET_S + 100
    assert "b" in st          # the station known to report snow was asked first


def test_unreached_station_keeps_its_readings(world):
    def answer(s):
        if s == "b":
            raise m.requests.Timeout()
        return reading(s)
    code, _, st = world(1, answer)
    assert code == 0 and st["b"][0]["depth_in"] == 7.0 and "a" in st


def test_nobody_answers_keeps_the_file(world):
    def answer(s):
        raise m.requests.Timeout()
    code, _, st = world(1, answer)
    assert code == 1 and list(st) == ["b"]
