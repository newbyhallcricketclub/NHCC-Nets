"""Finding the ball in each frame and joining the sightings into one delivery."""
import numpy as np
import cv2


def candidates(scene, start=1, stop=None, diff_thresh=18, loose=False):
    """Small moving blobs that aren't part of a person, per frame: {i: [(x, y, area)]}.
    loose: also accept a blob that differs from only one neighbouring frame. A machine's ball
    can move just a pixel or two a frame where its path turns in the picture, so it overlaps
    itself and barely differs from both neighbours."""
    lo, hi = scene.window
    stop = min(stop or hi - 1, hi - 1, len(scene.frames) - 1)
    g = scene.gray
    out = {}
    for i in range(max(1, start, lo), stop):
        if g[i - 1] is None or g[i + 1] is None:
            continue
        d1 = cv2.absdiff(g[i], g[i - 1]) > diff_thresh
        d2 = cv2.absdiff(g[i + 1], g[i]) > diff_thresh
        m = (((d1 | d2) if loose else (d1 & d2)) & (scene.fg[i] > 0)).astype(np.uint8)
        m[scene.people[i] > 0] = 0
        n, lab, st, cen = cv2.connectedComponentsWithStats(m)
        c = []
        for j in range(1, n):
            x, y, w, h, a = st[j]
            if 3 <= a <= 300 and w <= 24 and h <= 24 and max(w, h) <= 3 * min(w, h) + 2:
                c.append((float(cen[j][0]), float(cen[j][1]), int(a)))
        out[i] = c
    return out


def tracklets(cands, maxgap=3, min_len=4):
    """Greedy linking of candidates with a constant-velocity prediction."""
    tr = []
    for i in sorted(cands):
        for (x, y, a) in cands[i]:
            best = None
            for t in tr:
                li, lx, ly = t[-1][:3]
                gap = i - li
                if not (1 <= gap <= maxgap):
                    continue
                if len(t) >= 2:
                    pi, px, py = t[-2][:3]
                    vx, vy = (lx - px) / (li - pi), (ly - py) / (li - pi)
                    dd = np.hypot(x - (lx + vx * gap), y - (ly + vy * gap))
                    ok = dd < 10 + 3 * gap
                else:
                    dd = np.hypot(x - lx, y - ly)
                    ok = dd < 45 * gap
                if ok and (best is None or dd < best[0]):
                    best = (dd, t)
            if best:
                best[1].append((i, x, y, a))
            else:
                tr.append([(i, x, y, a)])
    return [t for t in tr if len(t) >= min_len]


def heads_for(t, toward, min_move=12, max_angle=60):
    """Does tracklet t move towards image point `toward` (the far stumps)?"""
    dx, dy = t[-1][1] - t[0][1], t[-1][2] - t[0][2]
    gx, gy = toward[0] - t[0][1], toward[1] - t[0][2]
    mv, g = np.hypot(dx, dy), np.hypot(gx, gy)
    return mv > min_move and g > 1 and (dx * gx + dy * gy) / (mv * g) > np.cos(np.radians(max_angle))


def assemble(tracks, min_drop=25, toward=None):
    """Chain tracklets into one delivery. Starts from the earliest long tracklet that
    moves down the image (ball coming down from the hand), then follows on.
    toward: for a bowling machine, the far stumps in the picture. The ball leaves the
    machine below the camera, so it can climb the picture; it starts from the earliest
    long tracklet heading for the far stumps instead."""
    tr = sorted([t for t in tracks if len(t) >= 6], key=lambda t: t[0][0])
    seed = None
    for t in tr:
        if (heads_for(t, toward) if toward is not None else t[-1][2] - t[0][2] > min_drop):
            seed = t
            break
    if seed is None:
        return []
    path = list(seed)
    while True:
        li, lx, ly = path[-1][:3]
        pi, px, py = (path[-4] if len(path) >= 4 else path[0])[:3]
        vx = (lx - px) / max(li - pi, 1)
        vy = (ly - py) / max(li - pi, 1)
        nxt = None
        for t in tr:
            if t[-1][0] <= li or t[0][0] - li > 12 or t[0][0] - li < -6:
                continue
            q = [p for p in t if p[0] > li]
            if not q:
                continue
            g2 = q[0][0] - li
            if np.hypot(q[0][1] - (lx + vx * g2), q[0][2] - (ly + vy * g2)) < 12 + 6 * g2:
                if nxt is None or q[0][0] < nxt[0][0]:
                    nxt = q
        if not nxt:
            break
        path += nxt
    return path


def track_ball(scene, start=1, toward=None):
    c = candidates(scene, start=start, loose=toward is not None)
    return assemble(tracklets(c), toward=toward)
