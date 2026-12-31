"""Batter body position, with made-up body landmarks in place of the pose model, so it runs
without the model: who counts as the batter, head against the line of the ball, movement
as the ball came down, and head inside or outside the feet."""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from nets import pose                     # noqa: E402
from nets.camera import Camera            # noqa: E402

L = 20.12
CAM = Camera(Z0=4.0, f=1500.0, h=2.0, yh=300.0, cx=540.0, Xoff=0.3, pitch=L)


def person(head_x, feet=(-0.15, 0.15), d=L - 1.22, cam=CAM, vis=0.95, tall=1.6, box=(0, 0)):
    """33 landmarks (crop pixels, visibility) for someone standing at depth d, head at head_x
    metres across, ankles at feet metres across."""
    u = lambda x: cam.cx + cam.f * (x + cam.Xoff) / (cam.Z0 + d)
    v = lambda y: cam.yh + cam.f * (cam.h - y) / (cam.Z0 + d)
    p = np.zeros((33, 3))
    p[:, 2] = vis
    mid = (feet[0] + feet[1]) / 2
    for i in range(33):
        p[i, :2] = (u(mid), v(tall * 0.6))
    for i in (pose.NOSE, 1, 2, 3, 4, 5, 6, pose.L_EAR, pose.R_EAR, 9, 10):
        p[i, :2] = (u(head_x), v(tall - 0.1))
    p[pose.L_SH, :2], p[pose.R_SH, :2] = (u(mid - 0.2), v(tall * 0.8)), (u(mid + 0.2), v(tall * 0.8))
    p[pose.L_HIP, :2], p[pose.R_HIP, :2] = (u(mid - 0.12), v(tall * 0.5)), (u(mid + 0.12), v(tall * 0.5))
    p[pose.L_ANK, :2], p[pose.R_ANK, :2] = (u(feet[0]), v(0.05)), (u(feet[1]), v(0.05))
    p[:, 0] -= box[0]
    p[:, 1] -= box[1]
    return p


def flight(x_end):
    pts = [[0.3 + (x_end - 0.3) * i / 50, 2.0 - 1.6 * i / 50, L * i / 50] for i in range(60)]
    return {"dt": 0.01, "pts": pts, "from": 0, "bounce": 30, "seen": 45}


def test_across_undoes_the_camera():
    d = L - 1.22
    u = CAM.cx + CAM.f * (0.37 + CAM.Xoff) / (CAM.Z0 + d)
    assert abs(pose.across(CAM, u, d) - 0.37) < 1e-9


def test_picks_the_batter_not_the_bowler_or_someone_behind():
    s = CAM.stump_px(L)
    feet_v = CAM.project(0, 0, L - 1.22)[1]
    box = (300, 200, 800, 700)
    batter = person(0.0, box=box)
    bowler_arm = person(0.0, d=3.0, box=box)                  # close to the camera: far too big, feet off the bottom
    behind = person(1.5, d=L + 4, box=box)                    # walking behind the net
    hidden = person(0.0, vis=0.2, box=box)                    # half-seen
    got = pose.pick_batter([bowler_arm, behind, hidden, batter], feet_v, s, box)
    assert got is not None and abs(pose.across(CAM, pose._head_u(got), L - 1.22)) < 1e-6
    assert pose.pick_batter([bowler_arm, behind, hidden], feet_v, s, box) is None


def test_contact_frame_from_the_flight():
    ts = [i / 60 for i in range(200)]
    fc = pose.contact_frame(ts, 40, flight(0.0), L)
    # the crease is reached at index 47 of the flight, 0.47 s after the first sighting
    assert abs(ts[fc] - (ts[40] + 0.47)) < 1 / 60
    assert pose.contact_frame(ts[:60], 40, flight(0.0), L) is None   # clip ends before then


def run_measure(monkeypatch, head_now, head_before, feet, ball_end):
    ts = [i / 60 for i in range(200)]
    ball = {"ok": True, "first_frame": 40, "path3d": flight(ball_end)}
    fc = pose.contact_frame(ts, 40, ball["path3d"], L)
    box = (300, 200, 800, 700)
    frames = []
    for i in range(len(ts)):                                 # each frame carries its number in the
        a = np.zeros((800, 900, 3), np.uint8)                # corner of the crop, so the stand-in
        a[box[1], box[0], 0] = i                             # model knows which frame it's given
        frames.append(a)
    monkeypatch.setattr(pose, "_detector", lambda: object())
    monkeypatch.setattr(pose, "_poses", lambda det, crop: [
        person(head_now if crop[0, 0, 0] >= fc - 3 else head_before, feet=feet, box=box)])
    return pose.measure(CAM, frames, ts, ball, box), fc


def test_head_over_the_ball_and_still(monkeypatch):
    m, fc = run_measure(monkeypatch, head_now=-0.05, head_before=-0.06, feet=(-0.2, 0.1), ball_end=-0.08)
    bx = pose.ball_x_at(flight(-0.08), L - 1.22)[0]
    assert m["frame"] == fc
    assert abs(m["head_x"] + 0.05) < 0.005 and abs(m["gap"] - (-0.05 - bx)) < 0.005
    assert abs(m["moved"] - 0.01) < 0.005
    assert m["outside"] == 0.0                                # head between the feet


def test_head_moving_across_and_outside_the_feet(monkeypatch):
    m, _ = run_measure(monkeypatch, head_now=-0.5, head_before=-0.2, feet=(-0.3, 0.0), ball_end=-0.7)
    assert abs(m["moved"] + 0.3) < 0.005                      # 30 cm across, towards the ball
    assert abs(m["gap_before"]) > abs(m["gap"])
    assert abs(m["outside"] + 0.2) < 0.005                    # 20 cm beyond the left foot


def test_nothing_without_the_model_or_a_tracked_ball(monkeypatch):
    monkeypatch.setattr(pose, "_detector", lambda: None)
    assert pose.measure(CAM, [], [0, 1], {"ok": True}, (0, 0, 1, 1)) is None
    monkeypatch.setattr(pose, "_detector", lambda: object())
    assert pose.measure(CAM, [], [0, 1], {"ok": False}, (0, 0, 1, 1)) is None
