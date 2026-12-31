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


def _taps_from(cam, W=720, H=1280):
    from nets.camera import STUMP_HEIGHT
    t = {}
    for name, (Y, d) in {"near_base": (0, 0), "near_top": (STUMP_HEIGHT, 0), "far_base": (0, cam.pitch)}.items():
        u, v = cam.project(0.0, Y, d)
        t[name] = [float(u) / W, float(v) / H]
    return t


def test_camera_from_measured_distance():
    """Three taps plus the tape-measured distance to the tripod gives the camera back,
    including when the tripod is off to one side (the tape then runs diagonally)."""
    for Xoff in (0.0, -0.8):
        true = Camera(Z0=4.0, f=1050.0, h=1.6, yh=600.0, cx=380.0, Xoff=Xoff, pitch=22 * 0.9144)
        taps = _taps_from(true)
        taps["camera_distance_m"] = math.hypot(4.0, Xoff)
        cam = Camera.from_taps(taps, 720, 1280)
        assert abs(cam.Z0 - 4.0) < 0.03, cam
        assert abs(cam.h - 1.6) < 0.03, cam
        assert abs(cam.f - 1050) / 1050 < 0.01, cam
        assert abs(cam.Xoff - Xoff) < 0.05, cam


def test_measured_distance_shrugs_off_far_tap_slips():
    """A 5 px slip on the far stump base barely moves the camera once the distance is measured."""
    true = Camera(Z0=4.0, f=1050.0, h=1.6, yh=600.0, cx=380.0, Xoff=0.0, pitch=22 * 0.9144)
    taps = _taps_from(true)
    taps["far_base"][1] += 5 / 1280
    taps["camera_distance_m"] = 4.0
    cam = Camera.from_taps(taps, 720, 1280)
    assert abs(cam.Z0 - 4.0) < 0.03 and abs(cam.f - 1050) / 1050 < 0.01, cam



def test_flight_path_for_3d_view():
    """The stored path runs from the first sighting to the bounce on the pitch, then up off
    the pitch to the batter's stumps, using the sightings after the bounce."""
    from nets.flight import _state_at_ground, _advance
    cam = Camera.from_taps(TAPS, 720, 1280)
    fps = 60.0
    path, ts, p = make_path(cam, 75 / 2.23694, length_from_batter=6.0, fps=fps, noise=0.5)
    n = len(path) - 5
    path = path[:n]
    # a real bounce: off the pitch at half the downward speed, a little slower along it
    sb, tb = _state_at_ground(p)
    state = (sb[0], 0.0, sb[2], sb[3], 0.5 * abs(sb[4]), 0.88 * sb[5])
    t = tb
    k = n
    while k / fps <= tb:      # first sighting after the bounce
        k += 1
    while True:
        nt = k / fps
        state = _advance(state, nt - t); t = nt
        if state[2] > cam.pitch - 0.5 or state[1] < 0:
            break
        u, v = cam.project(state[0], state[1], state[2])
        path.append((k, float(u), float(v), 10)); k += 1
    ts = [i / fps for i in range(path[-1][0] + 1)]
    r = fit(cam, path[2:], ts)
    assert r and r["ok"], r
    f3 = r["path3d"]
    pts, b, seen = f3["pts"], f3["bounce"], f3["seen"]
    assert abs(pts[b][1]) < 0.02, f"bounce on the ground: {pts[b]}"
    assert abs(pts[b][2] - (cam.pitch - 6.0)) < 0.6, f"bounce where it pitched: {pts[b]}"
    assert all(q[1] >= -0.01 for q in pts), "never below the pitch"
    assert all(pts[i + 1][2] > pts[i][2] for i in range(len(pts) - 1)), "always heading down the pitch"
    assert seen > b, "sightings after the bounce were used"
    assert pts[0][2] < 1.4 + 0.2, f"starts at the hand, even if first seen later: {pts[0]}"
    assert f3["from"] >= 0 and pts[f3["from"]][2] >= pts[0][2]
    assert pts[-1][2] > cam.pitch - 0.6, f"carries on to the batter's stumps: {pts[-1]}"
    peak = max(q[1] for q in pts[b:])
    assert 0.15 < peak < 1.5, f"comes up off the pitch to a sensible height: {peak}"


def make_machine_path(cam, speed_ms, release_d=0.8, release_h=1.0, length_from_batter=4.0, fps=30.0, noise=0.8, seed=3):
    """A bowling machine: low release, real bounce (the ball keeps climbing in the picture)."""
    from nets.flight import _state_at_ground
    rnd = random.Random(seed)
    target_d = cam.pitch - length_from_batter
    lo, hi = -0.5, 0.3
    for _ in range(60):
        a = (lo + hi) / 2
        p = [0.05, release_h, release_d, 0.0, speed_ms * math.sin(a), speed_ms * math.cos(a)]
        _, bd, _, _ = _to_ground(p)
        if bd > target_d:
            hi = a
        else:
            lo = a
    _, bd, tb, _ = _to_ground(p)
    sb, _ = _state_at_ground(p)
    after = (sb[0], 0.0, sb[2], sb[3], 0.5 * abs(sb[4]), 0.88 * sb[5])
    times = [i / fps for i in range(int(tb * fps) + 1)]
    xyz = list(_fly(p, times))
    k = len(times)
    while True:
        t2 = k / fps - tb
        q = _fly(after, [t2])[0]
        if q[2] > cam.pitch or q[1] < 0:
            break
        xyz.append(q)
        k += 1
    u, v = zip(*[cam.project(a[0], a[1], a[2]) for a in xyz])
    path = [(i, float(u[i]) + rnd.gauss(0, noise), float(v[i]) + rnd.gauss(0, noise), 10) for i in range(len(xyz))]
    return path, [i / fps for i in range(len(path))], p, bd


def test_bowling_machine():
    """Released below the camera, so in the picture the ball climbs before and after it pitches."""
    cam = Camera.from_taps(TAPS, 720, 1280)
    mouth = tuple(float(x) for x in cam.project(0.05, 1.0, 0.8))
    for mph, length in ((50, 4.0), (70, 6.0), (60, 1.5)):
        path, ts, truth, bd = make_machine_path(cam, mph / 2.23694, length_from_batter=length)
        r = fit(cam, path[1:], ts, machine=mouth)
        assert r and r["ok"], r
        assert r["saw_bounce"], "bounce found from the upward turn"
        assert abs(r["speed_mph"] - mph) / mph < 0.08, f"speed {r['speed_mph']} vs {mph}"
        assert abs(r["bounce"]["from_batter_stumps"] - length) < 1.0, (r["bounce"], length)
        assert abs(r["release"]["height"] - 1.0) < 0.4, r["release"]
        assert r["path3d"]["pts"][0][2] < 1.6, "the 3D view starts at the machine, not the popping crease"
    # the climb before the bounce is not mistaken for one by the bowler rule
    path, ts, truth, bd = make_machine_path(cam, 60 / 2.23694, length_from_batter=5.0)
    from nets.flight import cut_at_bounce
    pre, saw = cut_at_bounce(path, machine=True)
    assert saw and abs(len(pre) - int(_to_ground(truth)[2] * 30)) <= 2


if __name__ == "__main__":
    for name, f in list(globals().items()):
        if name.startswith("test_"):
            f()
            print("ok", name)
