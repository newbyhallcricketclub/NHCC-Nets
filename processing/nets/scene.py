"""One pass over a clip: background, the bowler's box in each frame, and a mask of
people, used by the ball tracker and the player matcher.

To keep processing quick, a cheap low-resolution pass finds when the bowler appears;
the full-resolution work is only done from then until the ball has reached the batter."""
import cv2
import numpy as np

WINDOW_S = 3.0      # seconds after the bowler appears that need full detail


class Scene:
    def __init__(self, frames, fps=60.0, fg_thresh=30):
        self.frames = frames
        n = len(frames)
        self.H, self.W = frames[0].shape[:2]
        step = max(1, n // 25)
        self.bg = np.median(np.stack(frames[::step]), axis=0).astype(np.uint8)
        self.fg_thresh = fg_thresh
        self.bowler = [None] * n
        self.people = [None] * n
        self.fg = [None] * n
        self.gray = [None] * n

        # quick pass at quarter size: when does someone bowler-sized appear near the camera?
        q = 4
        bgq = cv2.resize(self.bg, (self.W // q, self.H // q), interpolation=cv2.INTER_AREA)
        self._entry = None
        for i in range(n):
            f = cv2.resize(frames[i], (self.W // q, self.H // q), interpolation=cv2.INTER_AREA)
            fg = (cv2.absdiff(f, bgq).max(axis=2) > fg_thresh).astype(np.uint8)
            nlab, lab, st, _ = cv2.connectedComponentsWithStats(fg)
            if nlab > 1:
                j = 1 + int(np.argmax(st[1:, 4]))
                x, y, w, h, a = st[j]
                if y + h > fg.shape[0] * 0.55 and h > fg.shape[0] * 0.12:
                    self._entry = i
                    break
        start = self._entry if self._entry is not None else 0
        stop = min(n, start + int(WINDOW_S * fps) + 2) if self._entry is not None else 0
        self.window = (start, stop)

        k3 = np.ones((3, 3), np.uint8)
        k5 = np.ones((5, 5), np.uint8)
        k7 = np.ones((7, 7), np.uint8)
        for i in range(max(0, start - 1), stop):
            f = frames[i]
            self.gray[i] = cv2.cvtColor(f, cv2.COLOR_BGR2GRAY)
            fg = (cv2.absdiff(f, self.bg).max(axis=2) > fg_thresh).astype(np.uint8)
            fg = cv2.morphologyEx(fg, cv2.MORPH_OPEN, k3)
            self.fg[i] = fg
            closed = cv2.morphologyEx(fg, cv2.MORPH_CLOSE, k7)
            nlab, lab, st, _ = cv2.connectedComponentsWithStats(closed)
            keep = np.zeros(nlab, np.uint8)
            best = None
            for j in range(1, nlab):
                x, y, w, h, a = st[j]
                if a > 900 or h > 70:
                    keep[j] = 1
                    if y + h > self.H * 0.55 and (best is None or a > best[4]):
                        best = (int(x), int(y), int(w), int(h), int(a))
            self.people[i] = cv2.dilate(keep[lab], k5)
            self.bowler[i] = best

    def entry_frame(self):
        """First frame with a bowler-sized blob near the camera."""
        for i in range(*self.window):
            b = self.bowler[i]
            if b and b[3] > self.H * 0.12:
                return i
        return None
