"""Appearance signatures for bowlers and batters.

A signature is a set of colour histograms (head and hair, shirt, trousers) built from
the person's own pixels over several frames. Kit and build only; nothing face based."""
import cv2
import numpy as np

BINS = [10, 5, 5]
RANGES = [0, 180, 0, 256, 0, 256]
PARTS = (("head", 0.0, 0.15, 0.3), ("shirt", 0.15, 0.5, 0.4), ("legs", 0.5, 0.92, 0.3))


def _hist(hsv, mask):
    h = cv2.calcHist([hsv], [0, 1, 2], mask, BINS, RANGES).flatten()
    return h


def _add(acc, crop, mask):
    hsv = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)
    H = crop.shape[0]
    for name, a, b, _ in PARTS:
        y0, y1 = int(a * H), max(int(b * H), int(a * H) + 1)
        m = mask[y0:y1] if mask is not None else None
        acc[name] = acc.get(name, 0) + _hist(hsv[y0:y1], m)


def _finish(acc, n):
    if not n:
        return None
    out = {}
    for name, *_ in PARTS:
        v = acc[name]
        s = v.sum()
        out[name] = [round(float(x), 4) for x in (v / s if s > 0 else v)]
    out["frames"] = n
    return out


def bowler_signature(scene):
    acc, n = {}, 0
    H, W = scene.H, scene.W
    for i, b in enumerate(scene.bowler):
        if not b or scene.fg[i] is None:
            continue
        x, y, w, h, a = b
        if not (0.12 * H <= h <= 0.42 * H) or w < 30 or x <= 1 or x + w >= W - 1:
            continue
        crop = scene.frames[i][y:y + h, x:x + w]
        mask = (scene.fg[i][y:y + h, x:x + w] * 255).astype(np.uint8)
        if mask.mean() < 40:
            continue
        _add(acc, crop, mask)
        n += 1
    return _finish(acc, n)


def batter_box(cam, W, H):
    s = cam.stump_px(cam.pitch)
    u, v = cam.project(0.0, 0.0, cam.pitch)
    x0, x1 = int(max(0, u - 3.5 * s)), int(min(W, u + 3.5 * s))
    y0, y1 = int(max(0, v - 3.4 * s)), int(min(H, v + 0.4 * s))
    return x0, y0, x1, y1


def batter_signature(scene, cam, empty=None, upto=None):
    """empty: a frame of the empty net from setup (same size), used to cut out the batter."""
    x0, y0, x1, y1 = batter_box(cam, scene.W, scene.H)
    if x1 - x0 < 10 or y1 - y0 < 10:
        return None
    upto = upto or len(scene.frames) // 3
    acc, n = {}, 0
    ell = np.zeros((y1 - y0, x1 - x0), np.uint8)
    cv2.ellipse(ell, ((x1 - x0) // 2, (y1 - y0) // 2), ((x1 - x0) // 3, (y1 - y0) // 2), 0, 0, 360, 255, -1)
    for i in range(0, max(1, upto), 4):
        crop = scene.frames[i][y0:y1, x0:x1]
        if empty is not None:
            m = (cv2.absdiff(crop, empty[y0:y1, x0:x1]).max(axis=2) > 35).astype(np.uint8) * 255
            m = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
            if m.mean() < 8:
                continue
        else:
            m = ell
        # keep the batter's rows only: trim to the mask's vertical extent
        rows = np.where(m.max(axis=1) > 0)[0]
        if len(rows) < 10:
            continue
        c, mm = crop[rows[0]:rows[-1] + 1], m[rows[0]:rows[-1] + 1]
        _add(acc, c, mm)
        n += 1
    return _finish(acc, n)


def distance(a, b):
    """0 = identical, 1 = nothing alike."""
    if not a or not b:
        return 1.0
    d = 0.0
    for name, _, _, w in PARTS:
        ha = np.asarray(a[name], np.float32)
        hb = np.asarray(b[name], np.float32)
        d += w * float(cv2.compareHist(ha, hb, cv2.HISTCMP_BHATTACHARYYA))
    return d


def merge(a, b, weight_b=1.0):
    """Blend signature b into a (used to learn a player's look over the weeks)."""
    if not a:
        return b
    if not b:
        return a
    out = {}
    na = a.get("frames", 1)
    nb = b.get("frames", 1) * weight_b
    for name, *_ in PARTS:
        v = (np.asarray(a[name]) * na + np.asarray(b[name]) * nb) / (na + nb)
        out[name] = [round(float(x), 4) for x in v / v.sum()]
    out["frames"] = int(min(na + nb, 400))   # cap so new weeks still count
    return out
