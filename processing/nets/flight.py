"""Fitting the ball's 3D flight to its sightings, to get speed, release and bounce.

The fit models gravity and air drag and projects the flight through the camera
model, so speed comes from the real distance the ball covers after it leaves the
hand, wherever the bowler lets go."""
import math
import numpy as np
from scipy.optimize import least_squares

G = 9.81
KD = 0.5 * 1.225 * 0.47 * math.pi * 0.036 ** 2 / 0.156   # drag factor of a cricket ball (1/m)
DT = 0.004


def _fly(p, times):
    """Integrate from state p at t=0 to each time in `times` (sorted). Pure Python for speed."""
    X, Y, D, vx, vy, vd = p
    out = []
    t = 0.0
    for tt in times:
        while t < tt - 1e-9:
            h = min(DT, tt - t)
            sp = math.sqrt(vx * vx + vy * vy + vd * vd)
            ax, ay, ad = -KD * sp * vx, -KD * sp * vy - G, -KD * sp * vd
            X += vx * h + 0.5 * ax * h * h
            Y += vy * h + 0.5 * ay * h * h
            D += vd * h + 0.5 * ad * h * h
            vx += ax * h; vy += ay * h; vd += ad * h
            t += h
        out.append((X, Y, D))
    return np.array(out)


def _to_ground(p, max_t=3.0):
    X, Y, D, vx, vy, vd = p
    t = 0.0
    h = 0.001
    while Y > 0 and t < max_t:
        sp = math.sqrt(vx * vx + vy * vy + vd * vd)
        ax, ay, ad = -KD * sp * vx, -KD * sp * vy - G, -KD * sp * vd
        X += vx * h; Y += vy * h; D += vd * h
        vx += ax * h; vy += ay * h; vd += ad * h
        t += h
    return X, D, t, math.sqrt(vx * vx + vy * vy + vd * vd)


def _state_at_ground(p, max_t=3.0):
    """The full state (position and velocity) where the flight first meets the ground."""
    X, Y, D, vx, vy, vd = p
    t = 0.0
    h = 0.001
    while Y > 0 and t < max_t:
        sp = math.sqrt(vx * vx + vy * vy + vd * vd)
        ax, ay, ad = -KD * sp * vx, -KD * sp * vy - G, -KD * sp * vd
        X += vx * h; Y += vy * h; D += vd * h
        vx += ax * h; vy += ay * h; vd += ad * h
        t += h
    return (X, 0.0, D, vx, vy, vd), t


def _advance(state, dt):
    """Move a full state (position and velocity) on by dt under gravity and drag
    (dt can be negative, to run the flight backwards)."""
    X, Y, D, vx, vy, vd = state
    sgn = 1.0 if dt >= 0 else -1.0
    left = abs(dt)
    while left > 1e-9:
        h = sgn * min(DT, left)
        left -= abs(h)
        sp = math.sqrt(vx * vx + vy * vy + vd * vd)
        ax, ay, ad = -KD * sp * vx, -KD * sp * vy - G, -KD * sp * vd
        X += vx * h + 0.5 * ax * h * h
        Y += vy * h + 0.5 * ay * h * h
        D += vd * h + 0.5 * ad * h * h
        vx += ax * h; vy += ay * h; vd += ad * h
    return (X, Y, D, vx, vy, vd)


def flight_path(cam, p, tb, post, post_t, step=0.01, start_d=1.3):
    """Points along the flight for the 3D view: the fitted flight from the first sighting to
    the bounce, then off the pitch to the batter's stumps. The bit after the bounce is fitted
    to the first sightings after it (before the batter can get bat on it), with sensible
    bounce physics to fall back on; beyond the last of those it's an estimate.
    Returns {"dt", "pts": [[x, height, d], ...], "from": first seen, "bounce": index, "seen": last seen}.
    Points before "from" and after "seen" are estimates."""
    # before the first sighting (the bowler's body often hides the ball): run the same flight
    # backwards to the hand, which is about at the popping crease (or to the machine)
    back = []
    state = tuple(float(v) for v in p)
    t = 0.0
    while state[2] > start_d and t > -0.4:
        state = _advance(state, -step); t -= step
        if state[1] > 3.2:
            break
        back.append(state[:3])
    back.reverse()
    pre_t = list(np.arange(0.0, tb, step)) + [tb]
    pts = back + [tuple(q) for q in _fly(p, pre_t)]
    sb, _ = _state_at_ground(p)
    bx, _, bd, vxb, vyb, vdb = sb
    # off the pitch: horizontal speed drops a little, the ball comes up at about half the speed it went down
    prior = np.array([vxb, 0.5 * abs(vyb), 0.88 * vdb])
    q = prior
    use = [(t - tb, uv) for t, uv in zip(post_t, post) if 0 < t - tb < 0.12]
    if len(use) >= 3:
        tt = np.array([u[0] for u in use]); obs = np.array([u[1] for u in use])
        def res(v):
            xyz = _fly((bx, 0.0, bd, v[0], v[1], v[2]), tt)
            u, w = cam.project(xyz[:, 0], xyz[:, 1], xyz[:, 2])
            r = np.concatenate([u - obs[:, 0], w - obs[:, 1]]) / 2.0
            pr = (v - prior) / np.array([1.5, max(0.25 * abs(vyb), 0.5), max(0.15 * abs(vdb), 1.0)])
            return np.concatenate([r, pr])
        q = least_squares(res, prior, loss="soft_l1", f_scale=2.0, max_nfev=200).x
    seen_t = max([u[0] for u in use], default=0.0)
    bounce_i = len(pts) - 1
    state = (bx, 0.0, bd, float(q[0]), float(q[1]), float(q[2]))
    t = 0.0
    seen_i = bounce_i
    while t < 0.8:
        state = _advance(state, step)
        t += step
        if state[1] < 0 or state[2] > cam.pitch + 0.3:
            break
        pts.append(state[:3])
        if t <= seen_t + 1e-9:
            seen_i = len(pts) - 1
    return {"dt": step, "pts": [[round(float(a), 3) for a in q3] for q3 in pts],
            "from": len(back), "bounce": bounce_i, "seen": seen_i}


WICKET_HALF = 0.1143     # the wicket is 9 inches wide
BAILS_TOP = 0.723        # 28-inch stumps plus the bails
BALL_R = 0.036


def stumps_verdict(path3d, L):
    """Where the ball reaches the batter's stumps: line (x, metres from middle stump as the
    bowler sees it, + to the right), height, and whether it would have hit them. After the
    batter has played it this is a prediction from the flight up to then."""
    if not path3d:
        return None
    pts = path3d["pts"]
    for i in range(1, len(pts)):
        if pts[i][2] >= L:
            a, b = pts[i - 1], pts[i]
            k = (L - a[2]) / max(1e-9, b[2] - a[2])
            x, y = a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k
            return {"x": round(x, 3), "height": round(y, 3),
                    "hitting": bool(abs(x) <= WICKET_HALF + BALL_R and -0.01 <= y <= BAILS_TOP + BALL_R),
                    "predicted": i > path3d.get("seen", 0),
                    "time": round(i * path3d.get("dt", 0.01), 3)}
    return None


def cut_at_bounce(path, machine=False):
    """Keep sightings up to the bounce: the image y peaks, then turns back up.

    A bowling machine lets the ball go below the camera, so in the picture the ball is often
    already climbing towards the far stumps before it pitches; there the bounce shows as the
    first sharp upward turn instead."""
    ys = [p[2] for p in path]
    if not machine:
        for i in range(3, len(ys) - 3):
            if ys[i] >= max(ys[:i]) and ys[i] - ys[i + 3] > 6:
                return path[:i + 1], True
        return path, False
    turn = [None] * len(ys)
    for i in range(3, len(ys) - 3):
        turn[i] = (ys[i] - ys[i - 3]) - (ys[i + 3] - ys[i])     # how much sharper it climbs after i
    for i in range(3, len(ys) - 3):
        if turn[i] > 8:
            j = max(range(i, min(i + 4, len(ys) - 3)), key=lambda k: turn[k])
            return path[:j + 1], True
    return path, False


def machine_release(cam, mouth, height=1.0):
    """How far down the pitch the machine lets the ball go (m), from where it was tapped on
    the picture, taking the mouth to be about a metre up. Falls back to the bowling crease."""
    if not mouth:
        return 1.2
    u, v = mouth
    if abs(v - cam.yh) < 2 or (cam.h - height) * (v - cam.yh) <= 0:
        return 1.2
    d = cam.f * (cam.h - height) / (v - cam.yh) - cam.Z0
    return float(min(max(d, -2.0), cam.pitch - 4.0))


def fit(cam, path, ts, machine=None, machine_mode=False):
    """Returns a dict of results, or None if there isn't enough of the flight.
    machine: the machine's mouth in the picture (pixels), if it was tapped; machine_mode:
    a bowling machine session (the mouth may not have been visible to tap)."""
    md = machine_release(cam, machine) if (machine is not None or machine_mode) else None
    pre, saw_bounce = cut_at_bounce(path, machine=md is not None)
    if len(pre) < 8:
        return None
    pts = np.array([[p[1], p[2]] for p in pre])
    fr = [p[0] for p in pre]
    t = np.array([ts[i] for i in fr])
    t = t - t[0]
    dts = np.diff(np.asarray(ts, float))
    frame_dt = float(np.median(dts[dts > 0])) if np.any(dts > 0) else 1 / 60

    def res(p):
        xyz = _fly(p, t)
        u, v = cam.project(xyz[:, 0], xyz[:, 1], xyz[:, 2])
        r = np.concatenate([u - pts[:, 0], v - pts[:, 1]]) / 2.0
        # Priors: the front foot lands at the popping crease, so the ball leaves the hand
        # about 1.4 m past the stumps and is usually first picked up a couple of frames later;
        # and it leaves the hand roughly at head-and-arm height.
        # A machine lets go from its mouth, about a metre up; where that is down the pitch is
        # only roughly known from the tap, so that prior is loose.
        if md is None:
            prior = [(p[2] - (1.4 + p[5] * 2 * frame_dt)) / 0.8, (p[1] - 1.9) / 0.5]
        else:
            # with no tap, the machine could be anywhere near the bowler's end, and the ball
            # first seen well down the pitch: a very loose prior on where
            prior = [(p[2] - (md + p[5] * 2 * frame_dt)) / (2.0 if machine is not None else 5.0), (p[1] - 1.1) / 0.7]
        return np.concatenate([r, prior])

    best = None
    inits = ([(d0, sp, 1.9) for d0 in (1.5, 3.0) for sp in (17.0, 28.0)] if md is None else
             [(md + dd, sp, 1.1) for dd in (0.3, 1.8) for sp in (18.0, 30.0)])
    for d0, sp, y0 in inits:
            r = least_squares(res, [0.0, y0, d0, 0.0, 0.0, sp], loss="soft_l1", f_scale=2.0,
                              max_nfev=300)
            if best is None or r.cost < best.cost:
                best = r
    p = best.x
    speed = float(np.linalg.norm(p[3:]))
    bx, bd, tb, sp_bounce = _to_ground(p)
    rms = float(np.sqrt(np.mean((res(p)[:-2] * 2.0) ** 2)))
    # average speed from first sighting to the bounce, over the real distance
    xyz0 = (p[0], p[1], p[2])
    dist = math.sqrt((bx - xyz0[0]) ** 2 + xyz0[1] ** 2 + (bd - xyz0[2]) ** 2)
    avg = dist / tb if tb > 0 else None
    ok = (15 / 2.237 < speed < 100 / 2.237 and 2.0 < bd < cam.pitch + 1.5
          and 0.6 < p[1] < 3.2 and rms < 6.0)
    bu, bv = cam.project(bx, 0.0, bd)
    # the flight as points, for the 3D view
    post = path[len(pre):] if saw_bounce else []
    t0 = ts[fr[0]]
    try:
        path3d = flight_path(cam, p, tb, [(q[1], q[2]) for q in post], [ts[q[0]] - t0 for q in post],
                             start_d=md if md is not None else 1.3)
    except Exception:
        path3d = None
    at_stumps = stumps_verdict(path3d, cam.pitch)
    return {
        "ok": bool(ok),
        "speed_mph": round(speed * 2.23694, 1),
        "speed_kmh": round(speed * 3.6, 1),
        "avg_speed_mph": round(avg * 2.23694, 1) if avg else None,
        "release": {"d": round(float(p[2]), 2), "height": round(float(p[1]), 2), "x": round(float(p[0]), 2)},
        "bounce": {"d": round(bd, 2), "x": round(bx, 2),
                   "from_batter_stumps": round(cam.pitch - bd, 2),
                   "image": [round(float(bu), 1), round(float(bv), 1)]},
        "full_toss": bool(bd > cam.pitch - 1.22),
        "saw_bounce": saw_bounce,
        "fit_rms_px": round(rms, 2),
        "points": len(pre),
        "first_frame": fr[0],
        "path3d": path3d,
        "at_stumps": at_stumps,
        **({"machine_d": round(md, 2)} if md is not None else {}),
    }
