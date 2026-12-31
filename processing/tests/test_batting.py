"""Batter features: whether the ball would have hit the stumps, and the batter close-up."""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nets.flight import stumps_verdict          # noqa: E402
from nets.pipeline import closeup_box           # noqa: E402

L = 20.12


def path(x_end, y_end, seen=40):
    """A straight-line flight from the bowler's hand to just past the batter's stumps."""
    pts = []
    for i in range(60):
        k = i / 50
        pts.append([round(0.3 + (x_end - 0.3) * k, 3), round(2.0 + (y_end - 2.0) * k, 3), round(L * k, 3)])
    return {"dt": 0.01, "pts": pts, "from": 0, "bounce": 30, "seen": seen}


def test_straight_ball_hits():
    v = stumps_verdict(path(0.02, 0.4), L)
    assert v["hitting"] and abs(v["x"] - 0.02) < 0.01 and abs(v["height"] - 0.4) < 0.01
    assert v["predicted"] and abs(v["time"] - 0.5) < 0.011


def test_wide_and_high_balls_miss():
    assert not stumps_verdict(path(0.35, 0.4), L)["hitting"]       # outside off
    assert not stumps_verdict(path(-0.3, 0.4), L)["hitting"]       # down the other side
    assert not stumps_verdict(path(0.0, 0.95), L)["hitting"]       # over the top


def test_edge_of_the_wicket_counts():
    # the ball clips the outside of off stump: 9-inch wicket, half of it plus the ball's radius
    assert stumps_verdict(path(0.14, 0.3), L)["hitting"]
    assert not stumps_verdict(path(0.16, 0.3), L)["hitting"]


def test_seen_all_the_way_is_not_a_prediction():
    assert not stumps_verdict(path(0.0, 0.4, seen=59), L)["predicted"]


def test_no_flight_no_verdict():
    assert stumps_verdict(None, L) is None
    short = path(0.0, 0.4)
    short["pts"] = short["pts"][:20]                               # never reaches the stumps
    assert stumps_verdict(short, L) is None


class FakeCam:
    pitch = L

    def stump_px(self, d):
        return 60.0

    def project(self, x, y, d):
        return 320.0, 300.0


def frames_with_batter(dx):
    empty = np.full((360, 640, 3), 120, np.uint8)
    frames = []
    for i in range(30):
        f = empty.copy()
        f[180:300, 320 + dx - 20:320 + dx + 20] = (30, 200, 230)     # the batter, beside the stumps
        frames.append(f)
    return frames, empty


def test_closeup_follows_the_batter_and_guesses_stance():
    for dx, stance in ((60, "right"), (-60, "left"), (0, None)):
        frames, empty = frames_with_batter(dx)
        (x0, y0, x1, y1), st = closeup_box(FakeCam(), 640, 360, frames, empty, 30)
        assert st == stance
        assert x0 <= 320 + dx - 20 and x1 >= 320 + dx + 20                # batter inside the window
        assert y0 <= 180 and y1 >= 300
        assert abs((x0 + x1) / 2 - (320 + dx)) < 12


def test_closeup_without_empty_net_centres_on_stumps():
    frames, _ = frames_with_batter(60)
    (x0, y0, x1, y1), st = closeup_box(FakeCam(), 640, 360, frames, None, 30)
    assert st is None and abs((x0 + x1) / 2 - 320) < 2


if __name__ == "__main__":
    for k, f in list(globals().items()):
        if k.startswith("test_"):
            f()
            print("ok", k)
