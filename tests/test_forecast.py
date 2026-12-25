"""NOAA's 6-hour snow amounts add up to the right Montana days."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "snowline" / "pipeline"))
import fetch_forecast  # noqa: E402


def test_day_sums():
    fetch_forecast.test()
