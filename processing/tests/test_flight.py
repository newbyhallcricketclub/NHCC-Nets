"""Synthetic checks: fly a ball with a known speed through a known camera, add pixel
noise, and make sure the fit gets the speed and bounce back. No footage needed.

Run: python -m pytest processing/tests  (or python processing/tests/test_flight.py)"""
import math
import random
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nets.camera import Camera                     # noqa: E402
from nets.flight import fit, _fly, _to_ground      # noqa: E402

TAPS = {"near_base": [0.4583, 0.8094], "near_top": [0.4583, 0.6547],
        "far_base": [0.5514, 0.5313], "far_top": [0.5514, 0.5067]}


def make_path(cam, speed_ms, release_d=1.6, release_h=2.1, length_from_batter=6.0, fps=60.0, noise=0.8, seed=1):
    """Choose launch angles so the ball pitches at the wanted length, then sample its image track."""
    rnd = random.Random(seed)
    target_d = cam.pitch - length_from_batter
    lo, hi = -0.6, 0.3          # downward angle search (radians)
    for _ in range(60):
        a = (lo + hi) / 2
        p = [0.1, release_h, release_d, 0.0, speed_ms * math.sin(a), speed_ms * math.cos(a)]
        _, bd, _, _ = _to_ground(p)
        if bd > target_d:
            hi = a
        else:
            lo = a
    _, bd, tb, _ = _to_ground(p)
    n = int(tb * fps)
    times = [i / fps for i in range(n)]
    xyz = _fly(p, times)
    u, v = cam.project(xyz[:, 0], xyz[:, 1], xyz[:, 2])
    path = [(i, float(u[i]) + rnd.gauss(0, noise), float(v[i]) + rnd.gauss(0, noise), 10) for i in range(n)]
    # after the bounce the ball rises in the image again: add a few points so the cut is exercised
    for k in range(1, 6):
        path.append((n + k, path[-1][1] + 1, path[n - 1][2] - 4 * k, 10))
    ts = [i / fps for i in range(len(path))]
    return path, ts, p


def check(speed_mph, length, fps=60.0):
    cam = Camera.from_taps(TAPS, 720, 1280)
    path, ts, truth = make_path(cam, speed_mph / 2.23694, length_from_batter=length, fps=fps)
    r = fit(cam, path[2:], ts)          # the first couple of frames after release are usually missed
    assert r and r["ok"], r
    err = abs(r["speed_mph"] - speed_mph) / speed_mph
    assert err < 0.06, f"speed {r['speed_mph']} vs {speed_mph}"
    assert abs(r["bounce"]["from_batter_stumps"] - length) < 0.8, r["bounce"]
    return r


def test_slow_full():
    check(40, 3.0)


def test_medium_good_length():
    check(60, 6.5)


def test_quick_short():
    check(78, 9.0)


def test_thirty_fps():
    check(60, 6.0, fps=30.0)


def test_camera_from_stumps():
    cam = Camera.from_taps(TAPS, 720, 1280)
    assert 3.0 < cam.Z0 < 5.0 and 1.2 < cam.h < 1.8
    for d in (0.0, cam.pitch):
        x, dd = cam.ground(*cam.project(0.0, 0.0, d))
        assert abs(dd - d) < 1e-6 and abs(x) < 1e-6


if __name__ == "__main__":
    for name, f in list(globals().items()):
        if name.startswith("test_"):
            f()
            print("ok", name)
