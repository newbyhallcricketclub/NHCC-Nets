"""Camera model built from taps on the stumps.

The phone sits on a tripod behind the bowler's stumps, looking down the pitch.
We model it as a pinhole camera whose axis runs along the pitch. From the image
positions of the stumps (and optionally the popping creases) we recover:

  Z0   distance from the camera to the bowler's stumps (m)
  f    focal length (px)
  h    camera height (m)
  yh   image row of the horizon (px)
  cx   image column the pitch runs towards (px)
  Xoff sideways offset of the camera from the middle stump line (m)

Pitch coordinates used everywhere else:
  d  distance along the pitch from the bowler's stumps towards the batter (m)
  X  sideways distance from the middle-stump line (m), positive = right of image
  Y  height above the ground (m)
"""
from dataclasses import dataclass
import numpy as np
from scipy.optimize import least_squares

STUMP_HEIGHT = 0.711     # 28 inches
POPPING = 1.22           # popping crease is 4 ft in front of the stumps
YARD = 0.9144


@dataclass
class Camera:
    Z0: float
    f: float
    h: float
    yh: float
    cx: float
    Xoff: float
    pitch: float          # stumps to stumps (m)

    @classmethod
    def from_taps(cls, taps, width, height, pitch_yards=22.0):
        """taps: dict of name -> [x, y] in 0..1 of the frame.
        Needs near_base, near_top, far_base, plus far_top and/or near_pop / far_pop."""
        L = pitch_yards * YARD
        P = {k: (v[0] * width, v[1] * height) for k, v in taps.items() if v}
        for k in ("near_base", "near_top", "far_base"):
            if k not in P:
                raise ValueError(f"missing calibration tap: {k}")
        rows = []   # (observed y, distance d, height above ground)
        rows.append((P["near_base"][1], 0.0, 0.0))
        rows.append((P["near_top"][1], 0.0, STUMP_HEIGHT))
        rows.append((P["far_base"][1], L, 0.0))
        if "far_top" in P:
            rows.append((P["far_top"][1], L, STUMP_HEIGHT))
        if "near_pop" in P:
            rows.append((P["near_pop"][1], POPPING, 0.0))
        if "far_pop" in P:
            rows.append((P["far_pop"][1], L - POPPING, 0.0))
        if len(rows) < 4:
            raise ValueError("need far_top or a popping crease tap as well")
        rows = np.array(rows)

        def resid(p):
            Z0, f, h, yh = p
            return rows[:, 0] - (yh + f * (h - rows[:, 2]) / (Z0 + rows[:, 1]))

        # sensible start from the near stumps alone
        dn = P["near_base"][1] - P["near_top"][1]
        start = []
        for Z0 in (2.5, 4.0, 6.0, 9.0):
            f = dn * Z0 / STUMP_HEIGHT
            h = 1.4
            yh = P["near_base"][1] - f * h / Z0
            start.append([Z0, f, h, yh])
        best = None
        for s in start:
            r = least_squares(resid, s, bounds=([0.3, 50, 0.2, -5 * height], [40, 20 * height, 4.0, 5 * height]))
            if best is None or r.cost < best.cost:
                best = r
        Z0, f, h, yh = best.x
        # sideways: u = cx + f*(X + Xoff)/(Z0 + d), middle stump line is X = 0
        xn, xf = P["near_base"][0], P["far_base"][0]
        a, b = 1.0 / Z0, 1.0 / (Z0 + L)
        fX = (xn - xf) / (a - b)
        cx = xn - fX * a
        return cls(Z0=float(Z0), f=float(f), h=float(h), yh=float(yh), cx=float(cx),
                   Xoff=float(fX / f), pitch=float(L))

    def project(self, X, Y, d):
        Zc = self.Z0 + np.asarray(d, float)
        return (self.cx + self.f * (np.asarray(X, float) + self.Xoff) / Zc,
                self.yh + self.f * (self.h - np.asarray(Y, float)) / Zc)

    def ground(self, u, v):
        """Image point on the ground -> (X, d)."""
        Zc = self.f * self.h / (v - self.yh)
        return (u - self.cx) * Zc / self.f - self.Xoff, Zc - self.Z0

    def stump_px(self, d):
        """Pixel height of a stump at distance d (for sizing search regions)."""
        return self.f * STUMP_HEIGHT / (self.Z0 + d)

    def to_dict(self):
        return {k: round(getattr(self, k), 4) for k in ("Z0", "f", "h", "yh", "cx", "Xoff", "pitch")}
