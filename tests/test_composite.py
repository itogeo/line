"""A strip that misses part of the area must not blank it out in the filled-in map."""
import sys
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

pytest.importorskip("rasterio")
ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / "snowline" / "pipeline")]
import build_composite as bc  # noqa: E402

AREA = {"west": 0, "south": 0, "east": 2, "north": 1}


def put(root, day, classes, area=AREA):
    (root / day).mkdir()
    chunks = []
    for i, cls in classes.items():
        name = f"snow_r0c{i}.webp"
        Image.fromarray(bc.encode_rgba(np.full((32, 32), cls, np.uint8))).save(root / day / name, "WEBP", lossless=True)
        chunks.append({"chunk_id": f"r0c{i}", "snow_file": name, "bounds": {"west": i, "south": 0, "east": i + 1, "north": 1}})
    return {"scene_date": day, "bounds": area, "coverage_pct": 50, "chunks": chunks}


def test_missing_part_is_filled_from_an_earlier_pass(tmp_path, monkeypatch):
    monkeypatch.setattr(bc, "DATA_10M", tmp_path)
    maps = {"2026-12-22": put(tmp_path, "2026-12-22", {0: bc.GROUND, 1: bc.SNOW}), "2026-12-23": put(tmp_path, "2026-12-23", {0: bc.SNOW})}
    latest = bc.build("2026-12-23", maps)["latest"]
    assert [c["chunk_id"] for c in latest["chunks"]] == ["r0c0", "r0c1"]
    assert latest["coverage_pct"] == 100 and latest["snow_cover_pct"] == 100
    assert {s["date"]: s["pct_of_seen"] for s in latest["sources"]} == {"2026-12-23": 50, "2026-12-22": 50}


def test_an_old_grid_is_not_mixed_in(tmp_path, monkeypatch):
    monkeypatch.setattr(bc, "DATA_10M", tmp_path)
    maps = {"2026-12-22": put(tmp_path, "2026-12-22", {0: bc.GROUND, 1: bc.SNOW}, {**AREA, "north": 9}), "2026-12-23": put(tmp_path, "2026-12-23", {0: bc.SNOW})}
    assert [c["chunk_id"] for c in bc.build("2026-12-23", maps)["latest"]["chunks"]] == ["r0c0"]
