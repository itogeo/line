"""A re-fetch never loses readings that are already saved."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "snowline" / "pipeline"))
import build_snotel_season as b  # noqa: E402


def test_saved_readings_are_kept():
    st = lambda i, h: {"id": i, "name": i, "history": h}
    got = b.keep_saved([st("a", [2]), st("b", []), st("c", [])], [st("a", [1]), st("b", [1]), st("closed", [1]), st("c", [])])
    assert [(s["id"], s["history"]) for s in got] == [("a", [2]), ("b", [1]), ("c", []), ("closed", [1])]
