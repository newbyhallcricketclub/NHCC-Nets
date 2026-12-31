"""A bowling machine clip, made up from scratch: a plain hall, a machine to one side of the
stumps letting the ball go below the camera, and the ball fired at the far stumps. Processing
should find it climbing the picture, fit the flight, and never hold the clip back.

Run: python processing/tests/test_machine.py  (or python -m pytest processing/tests)"""
import math
import sys
import tempfile
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nets.camera import Camera                                      # noqa: E402
from nets.flight import _fly, _to_ground, _state_at_ground          # noqa: E402
from nets.pipeline import process_clip                              # noqa: E402

TAPS = {"near_base": [0.4583, 0.8094], "near_top": [0.4583, 0.6547], "far_base": [0.5514, 0.5313],
        "camera_distance_m": 3.8}
W, H, FPS = 720, 1280, 30
MOUTH = (0.7, 0.95, 0.8)        # X, height, distance down the pitch (m)


def make_clip(path, mph, short, launch=1.5, seconds=6.0, seed=2, ball=True):
    cam = Camera.from_taps(TAPS, W, H)
    sp = mph / 2.23694
    lo, hi = -0.5, 0.3
    for _ in range(50):
        a = (lo + hi) / 2
        p = [MOUTH[0], MOUTH[1], MOUTH[2], -0.04, sp * math.sin(a), sp * math.cos(a)]
        if _to_ground(p)[1] > cam.pitch - short:
            hi = a
        else:
            lo = a
    _, bd, tb, _ = _to_ground(p)
    sb, _ = _state_at_ground(p)
    after = (sb[0], 0.0, sb[2], sb[3], 0.5 * abs(sb[4]), 0.88 * sb[5])
    # a plain hall: floor, back wall, the pitch, stumps at both ends and the machine
    bg = np.full((H, W, 3), (150, 120, 90), np.uint8)
    bg[: int(cam.yh) + 40] = (190, 200, 200)
    P = lambda X, Y, d: tuple(int(round(float(c))) for c in cam.project(X, Y, d))
    cv2.fillConvexPoly(bg, np.array([P(-1.4, 0, 0), P(1.4, 0, 0), P(1.4, 0, cam.pitch + 1), P(-1.4, 0, cam.pitch + 1)]), (60, 120, 50))
    for d in (0.0, cam.pitch):
        for x in (-0.11, 0.0, 0.11):
            cv2.line(bg, P(x, 0, d), P(x, 0.71, d), (40, 200, 230), max(2, int(6 * 4 / (4 + d))))
    cv2.fillConvexPoly(bg, np.array([P(0.45, 0, 0.3), P(0.95, 0, 0.3), P(0.95, 1.0, 0.3), P(0.45, 1.0, 0.3)]), (40, 40, 45))
    rng = np.random.default_rng(seed)
    vw = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), FPS, (W, H))
    for i in range(int(seconds * FPS)):
        f = bg.copy()
        dt = i / FPS - launch
        q = None
        if 0 <= dt < tb:
            q = _fly(p, [dt])[0]
        elif tb <= dt < tb + 0.4:
            q = _fly(after, [dt - tb])[0]
        if ball and q is not None and q[1] >= 0:
            r = max(1.6, 0.036 * cam.f / (cam.Z0 + q[2]))
            cv2.circle(f, P(*q), int(round(r)), (235, 238, 240), -1, cv2.LINE_AA)
        f = np.clip(f.astype(np.int16) + rng.integers(-3, 4, f.shape, dtype=np.int16), 0, 255).astype(np.uint8)
        vw.write(f)
    vw.release()
    mouth = cam.project(*[MOUTH[0], MOUTH[1], MOUTH[2]])
    return [float(mouth[0]) / W, float(mouth[1]) / H]


def check(mph, short, tapped=True, trigger="mouth", launch_at=1.5):
    with tempfile.TemporaryDirectory() as td:
        clip = Path(td) / "c001.mp4"
        mouth = make_clip(clip, mph, short)
        if not tapped:
            mouth = None
        res, sig = process_clip({"path": str(clip), "out": td, "id": "c001", "taps": {**TAPS, "machine": mouth},
                                 "pitch_yards": 22.0, "empty": None, "bowling": "machine", "machine": mouth,
                                 "launch_at": launch_at, "trigger": trigger})
        assert res["status"] == "delivery", res
        assert res["hidden"] is False and res["bowler"] == "machine"
        assert sig["bowler"] is None, "no bowler's look to learn from a machine"
        assert res.get("trimmed_from") and res["duration"] < 5, "viewing copy starts just before the ball"
        b = res["ball"]
        assert abs(b["speed_mph"] - mph) / mph < 0.08, f"speed {b['speed_mph']} vs {mph}"
        assert abs(b["bounce"]["from_batter_stumps"] - short) < 1.2, (b["bounce"], short)
        assert abs(b["release"]["height"] - MOUTH[1]) < (0.4 if tapped else 0.6), b["release"]
        assert (Path(td) / "view" / "c001.mp4").exists()
        return res


def test_machine_good_length():
    check(60, 5.0)


def test_machine_quick_full():
    check(72, 2.5)


def test_machine_out_of_sight_heard():
    """The machine's mouth couldn't be tapped and the ball was kept from a sound (here the bat,
    so the noted moment is later than the ball left)."""
    check(60, 4.0, tapped=False, trigger="sound", launch_at=1.9)


def test_sound_with_no_ball_is_held_back():
    with tempfile.TemporaryDirectory() as td:
        clip = Path(td) / "c001.mp4"
        make_clip(clip, 60, 4.0, ball=False)
        res, _ = process_clip({"path": str(clip), "out": td, "id": "c001", "taps": dict(TAPS), "pitch_yards": 22.0,
                               "empty": None, "bowling": "machine", "machine": None, "launch_at": 1.5, "trigger": "sound"})
        assert res["status"] == "ball_not_tracked" and res["hidden"] is True, res


if __name__ == "__main__":
    for name, f in list(globals().items()):
        if name.startswith("test_"):
            f()
            print("ok", name)
