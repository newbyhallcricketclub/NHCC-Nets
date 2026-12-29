"""Reading clips. Everything is processed at a standard size (long side 1280 px)
so the detection thresholds behave the same whatever phone recorded the clip."""
import cv2
import numpy as np

LONG_SIDE = 1280


def read_clip(path, max_frames=None):
    """Returns (frames as BGR uint8 arrays, timestamps in seconds, (width, height))."""
    cap = cv2.VideoCapture(str(path))
    if not cap.isOpened():
        raise IOError(f"can't open {path}")
    frames, ts = [], []
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    while True:
        ok, f = cap.read()
        if not ok:
            break
        h, w = f.shape[:2]
        s = LONG_SIDE / max(h, w)
        if abs(s - 1) > 0.01:
            f = cv2.resize(f, (round(w * s), round(h * s)), interpolation=cv2.INTER_AREA)
        frames.append(f)
        t = cap.get(cv2.CAP_PROP_POS_MSEC) / 1000.0
        ts.append(t)
        if max_frames and len(frames) >= max_frames:
            break
    cap.release()
    if not frames:
        raise IOError(f"no frames in {path}")
    ts = np.array(ts, float)
    # Some recorders (webm from browsers) report broken timestamps: fall back to the frame rate.
    if len(ts) > 2 and (np.any(np.diff(ts) <= 0) or ts[-1] - ts[0] <= 0):
        if not (0 < fps < 400):
            fps = 30.0
        ts = np.arange(len(frames)) / fps
    ts = ts - ts[0]
    h, w = frames[0].shape[:2]
    return frames, ts, (w, h)


def fps_of(ts):
    d = np.diff(ts)
    d = d[d > 0]
    return float(1.0 / np.median(d)) if len(d) else 30.0
