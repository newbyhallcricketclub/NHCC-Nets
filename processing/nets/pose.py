"""Batter body position: where the head is against the line of the ball when it reaches them,
how far the head moved across in the last moments as the ball came down, and whether the
head stayed inside the feet (balance).

The camera is behind the bowler, so the batter is seen from the front. Sideways positions
(across the pitch) are reliable; forward and back movement at that distance is not, so stride
length is not measured.

Uses Google's MediaPipe pose model (pose_landmarker_full.task). Without mediapipe or the model
file, body position is simply left out. Positions are metres across the pitch, + to the right
as the bowler sees it, like everything else.
"""
import atexit
import os
from pathlib import Path

import numpy as np

NOSE, L_EAR, R_EAR, L_SH, R_SH, L_HIP, R_HIP, L_ANK, R_ANK = 0, 7, 8, 11, 12, 23, 24, 27, 28
BONES = [(11, 12), (11, 13), (13, 15), (12, 14), (14, 16), (11, 23), (12, 24), (23, 24),
         (23, 25), (25, 27), (24, 26), (26, 28), (27, 31), (28, 32)]
CREASE = 1.22
MODEL_ENV = "NETS_POSE_MODEL"
_DEFAULT = Path(__file__).resolve().parents[1] / "models" / "pose_landmarker_full.task"
_det = None


def model_path():
    p = Path(os.environ.get(MODEL_ENV, _DEFAULT))
    return p if p.exists() else None


def _detector():
    """One pose detector per worker process, made the first time it's needed."""
    global _det
    if _det is None:
        mp_path = model_path()
        if mp_path is None:
            _det = False
        else:
            try:
                from mediapipe.tasks.python import vision, BaseOptions
                _det = vision.PoseLandmarker.create_from_options(vision.PoseLandmarkerOptions(
                    base_options=BaseOptions(model_asset_path=str(mp_path)),
                    running_mode=vision.RunningMode.IMAGE, num_poses=3,
                    min_pose_detection_confidence=0.3, min_pose_presence_confidence=0.3))
            except Exception:
                _det = False
            if _det:
                # close it before Python stops the threads mediapipe uses, or it complains at exit
                try:
                    import threading
                    threading._register_atexit(_close)
                except Exception:
                    atexit.register(_close)
    return _det or None


def _close():
    global _det
    if _det:
        try:
            _det.close()
        except Exception:
            pass
    _det = False


def available():
    return _detector() is not None


def _poses(det, crop_bgr):
    import mediapipe as mp
    img = mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(crop_bgr[:, :, ::-1]))
    r = det.detect(img)
    h, w = crop_bgr.shape[:2]
    out = []
    for lm in r.pose_landmarks or []:
        out.append(np.array([[q.x * w, q.y * h, q.visibility if q.visibility is not None else 1.0] for q in lm]))
    return out


def pick_batter(poses, feet_v, s, box):
    """The batter is the person standing at the far crease: feet near the ground there, and the
    right size. Anyone else (the bowler's arm in the corner, someone behind the net) is skipped.
    poses are landmarks in the crop; feet_v is where the crease is in the full picture; s is the
    height of the far stumps in pixels."""
    x0, y0 = box[0], box[1]
    best, score = None, None
    for p in poses:
        # clearly seen: head, shoulders and hips, and a foot (a half-hidden person is skipped,
        # as when the bowler runs through in front of the batter)
        if np.mean([p[i][2] for i in (NOSE, L_SH, R_SH, L_HIP, R_HIP)]) < 0.6:
            continue
        ank = [p[i] for i in (L_ANK, R_ANK) if p[i][2] > 0.5]
        head = [p[i] for i in (NOSE, L_EAR, R_EAR) if p[i][2] > 0.3]
        if not ank or not head:
            continue
        av = float(np.mean([a[1] for a in ank])) + y0
        hv = float(np.mean([q[1] for q in head])) + y0
        tall = (av - hv) / max(1e-6, s)            # body height in far-stump heights (0.71 m)
        if abs(av - feet_v) > 0.45 * s or not 1.1 < tall < 3.4:
            continue
        sc = abs(av - feet_v) / s + abs(tall - 2.2) * 0.3
        if score is None or sc < score:
            best, score = p, sc
    if best is None:
        return None
    q = best.copy()
    q[:, 0] += x0
    q[:, 1] += y0
    return q


def _head_u(p):
    pts = [p[i] for i in (NOSE, L_EAR, R_EAR) if p[i][2] > 0.3]
    return float(np.mean([q[0] for q in pts])) if pts else None


def _feet_u(p):
    """Both ankles' columns, or None unless both are clearly seen."""
    if p[L_ANK][2] > 0.5 and p[R_ANK][2] > 0.5:
        return sorted((float(p[L_ANK][0]), float(p[R_ANK][0])))
    return None


def across(cam, u, d):
    """Picture column at depth d (metres from the bowler's stumps) -> metres across the pitch."""
    return (u - cam.cx) * (cam.Z0 + d) / cam.f - cam.Xoff


def ball_x_at(path3d, d):
    pts = path3d["pts"]
    for i in range(1, len(pts)):
        if pts[i][2] >= d:
            a, b = pts[i - 1], pts[i]
            k = (d - a[2]) / max(1e-9, b[2] - a[2])
            return a[0] + (b[0] - a[0]) * k, i
    return None, None


def contact_frame(ts, first_frame, path3d, L):
    """The frame when the ball reaches the batter's crease, from the fitted flight."""
    if not path3d:
        return None
    _, i = ball_x_at(path3d, L - CREASE)
    if i is None:
        return None
    t = ts[first_frame] + (i - path3d.get("from", 0)) * path3d.get("dt", 0.01)
    if t > ts[-1] + 0.05:
        return None
    return int(np.argmin(np.abs(np.asarray(ts) - t)))


def _median_pose(frames, idx, box, det, feet_v, s):
    found = []
    x0, y0, x1, y1 = box
    for i in idx:
        p = pick_batter(_poses(det, frames[i][y0:y1, x0:x1]), feet_v, s, box)
        if p is not None:
            found.append((i, p))
    return found


def measure(cam, frames, ts, ball, box):
    """Body position for one ball, or None. box is the batter close-up window (full picture)."""
    det = _detector()
    if det is None or not ball or not ball.get("ok") or not ball.get("path3d"):
        return None
    L = cam.pitch
    fc = contact_frame(ts, ball["first_frame"], ball["path3d"], L)
    if fc is None:
        return None
    s = cam.stump_px(L)
    feet_v = cam.project(0.0, 0.0, L - CREASE)[1]
    n = len(frames)
    at_contact = _median_pose(frames, [i for i in range(fc - 2, fc + 3) if 0 <= i < n], box, det, feet_v, s)
    # a moment earlier, as the ball came down (at release the bowler is usually in the way)
    fps = (len(ts) - 1) / max(1e-6, ts[-1] - ts[0])
    e0, e1 = fc - int(round(0.32 * fps)), fc - int(round(0.2 * fps))
    earlier = _median_pose(frames, [i for i in range(max(e0, ball["first_frame"]), e1 + 1, max(1, int(fps // 30))) if 0 <= i < n],
                           box, det, feet_v, s)
    if len(at_contact) < 2:
        return None
    d_head = L - CREASE
    bx, _ = ball_x_at(ball["path3d"], L - CREASE)
    heads = [h for h in (_head_u(p) for _, p in at_contact) if h is not None]
    feet = [f for f in (_feet_u(p) for _, p in at_contact) if f is not None]
    if not heads:
        return None
    hx = across(cam, float(np.median(heads)), d_head)
    out = {"frame": fc, "head_x": round(hx, 3), "ball_x": round(bx, 3), "gap": round(hx - bx, 3)}
    if feet:
        # balance: how far the head is outside the feet, sideways (0 when between them)
        fa = across(cam, float(np.median([f[0] for f in feet])), d_head)
        fb = across(cam, float(np.median([f[1] for f in feet])), d_head)
        out["outside"] = round(hx - fb if hx > fb else (hx - fa if hx < fa else 0.0), 3)
    eh = [h for h in (_head_u(p) for _, p in earlier) if h is not None]
    if len(eh) >= 2:
        hx0 = across(cam, float(np.median(eh)), d_head)
        out["moved"] = round(hx - hx0, 3)
        out["gap_before"] = round(hx0 - bx, 3)
    # the frame to draw: the one nearest contact with the batter found
    out["_draw"] = min(at_contact, key=lambda q: abs(q[0] - fc))
    return out


def draw(img_bgr, p, cam, pose, box, width=480):
    """The contact frame, cropped to the batter, with the body drawn on, the line of the ball as
    a dashed line and the head marked."""
    import cv2
    x0, y0, x1, y1 = box
    sc = width / max(1, x1 - x0)
    g = cv2.resize(img_bgr[y0:y1, x0:x1], (width, int(round((y1 - y0) * sc / 2)) * 2), interpolation=cv2.INTER_CUBIC)
    P = [(int(round((q[0] - x0) * sc)), int(round((q[1] - y0) * sc))) for q in p]
    vis = [q[2] > 0.3 for q in p]
    for a, b in BONES:
        if vis[a] and vis[b]:
            cv2.line(g, P[a], P[b], (21, 201, 255), 3, cv2.LINE_AA)
    # line of the ball at the crease, as a column in this crop
    L = cam.pitch
    u_ball = cam.cx + cam.f * (pose["ball_x"] + cam.Xoff) / (cam.Z0 + L - CREASE)
    ub = int(round((u_ball - x0) * sc))
    if 0 <= ub < g.shape[1]:
        for yy in range(0, g.shape[0], 14):
            cv2.line(g, (ub, yy), (ub, min(g.shape[0] - 1, yy + 7)), (80, 80, 255), 2, cv2.LINE_AA)
    hu = _head_u(p)
    hv = np.mean([q[1] for q in (p[NOSE], p[L_EAR], p[R_EAR]) if q[2] > 0.3])
    c = (int(round((hu - x0) * sc)), int(round((hv - y0) * sc)))
    cv2.circle(g, c, max(8, int(0.16 * cam.stump_px(L) * sc)), (255, 255, 255), 3, cv2.LINE_AA)
    return g
