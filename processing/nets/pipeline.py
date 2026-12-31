"""Processing a session: every clip, then grouping and name suggestions.

Session folder layout (what the recorder produces):
  session.json   {id, date, net, pitch_yards, calibration{taps, camera_distance_m}, empty?,
                  clips:[{id, file, recorded_at, calibration?, empty?}]}   (per-clip after a Recalibrate)
  clips/...      one short video per delivery
  empty.jpg      optional still of the empty net taken at setup

Output goes to <session>/out/:
  results.json     everything the tagging and viewing pages need
  signatures.json  appearance signatures (only used for grouping and learning)
  view/<id>.mp4    viewing copy with the ball's path drawn on
  img/<id>.jpg, img/<id>_bowler.jpg, img/<id>_batter.jpg
"""
import json
import os
import subprocess
import time
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime
from pathlib import Path

import cv2
import numpy as np

from .camera import Camera
from .video import read_clip, fps_of
from .scene import Scene
from .ball import track_ball
from .flight import fit
from . import pose
from .people import bowler_signature, batter_signature, batter_box
from . import grouping

WALKING = 1.6             # m/s: slower than this with no ball delivered = someone walking through
# Clips without a ball in flight are held back from players. The tagging page lists them
# separately so a coach can keep any that really were deliveries.
HIDDEN = ("no_bowler", "walk_through", "ball_not_tracked")
NAVY = (77, 36, 13)       # BGR
YELLOW = (0, 204, 255)
RED = (40, 40, 230)


def _render(out_path, frames, fps, path, res):
    """Viewing copy: the ball's trail appears as it flies; the bounce spot and speed afterwards."""
    h, w = frames[0].shape[:2]
    cmd = ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{w}x{h}",
           "-r", f"{fps:.3f}", "-i", "-", "-c:v", "libx264", "-preset", "veryfast", "-crf", "27",
           "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an", str(out_path)]
    p = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    seen = {q[0]: (int(q[1]), int(q[2])) for q in path} if path else {}
    last = max(seen) if seen else None
    ok = bool(res and res.get("ok"))
    for i, f in enumerate(frames):
        g = f.copy()
        if seen:
            pts = [seen[k] for k in sorted(seen) if k <= i]
            for a, b in zip(pts, pts[1:]):
                cv2.line(g, a, b, RED, 4, cv2.LINE_AA)
            if ok and last is not None and i > last:
                bu, bv = res["bounce"]["image"]
                cv2.circle(g, (int(bu), int(bv)), 14, YELLOW, 4, cv2.LINE_AA)
        if ok and last is not None and i > last:
            label = f"{res['speed_mph']:.0f} mph"
            cv2.rectangle(g, (16, 16), (16 + 190, 16 + 62), NAVY, -1)
            cv2.putText(g, label, (30, 60), cv2.FONT_HERSHEY_SIMPLEX, 1.1, YELLOW, 3, cv2.LINE_AA)
        p.stdin.write(g.tobytes())
    p.stdin.close()
    p.wait()


def closeup_box(cam, W, H, frames, empty, upto):
    """A close-up of the batter: a fixed window around them (no jitter), centred on where the
    picture differs from the empty net near the far stumps, wide enough for the backswing.
    Also a guess at which way they stand: a right-hander's body is on the leg side of the
    stumps, which is the right of the picture from behind the bowler."""
    s = cam.stump_px(cam.pitch)
    u, v = cam.project(0.0, 0.0, cam.pitch)
    centre = u
    stance = None
    if empty is not None and s > 4:
        x0, x1 = int(max(0, u - 5 * s)), int(min(W, u + 5 * s))
        y0, y1 = int(max(0, v - 3.2 * s)), int(min(H, v + 0.3 * s))
        if x1 - x0 > 10 and y1 - y0 > 10:
            acc = np.zeros(x1 - x0)
            for i in range(0, max(1, upto), 3):
                acc += (cv2.absdiff(frames[i][y0:y1, x0:x1], empty[y0:y1, x0:x1]).max(axis=2) > 35).sum(axis=0)
            if acc.sum() > 50:
                c = np.cumsum(acc)
                centre = x0 + int(np.searchsorted(c, c[-1] / 2))
                if abs(centre - u) > 0.35 * s:
                    stance = "right" if centre > u else "left"
                centre = min(max(centre, u - 2 * s), u + 2 * s)
    bw, bh = 5.6 * s, 4.6 * s
    x0 = int(round(min(max(0, centre - bw / 2), W - bw)))
    y0 = int(round(min(max(0, v - 4.1 * s), H - bh)))
    return (x0, y0, int(round(min(W, x0 + bw))), int(round(min(H, y0 + bh)))), stance


def _render_closeup(out_path, frames, fps, box, path, res, width=480):
    """The batter close-up: the same clip cropped to the batter and enlarged, with the trail."""
    x0, y0, x1, y1 = box
    sc = width / max(1, x1 - x0)
    w, h = width, int(round((y1 - y0) * sc / 2)) * 2
    cmd = ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{w}x{h}",
           "-r", f"{fps:.3f}", "-i", "-", "-c:v", "libx264", "-preset", "veryfast", "-crf", "26",
           "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an", str(out_path)]
    p = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    seen = {q[0]: ((q[1] - x0) * sc, (q[2] - y0) * sc) for q in path} if path else {}
    last = max(seen) if seen else None
    ok = bool(res and res.get("ok"))
    first = None
    for i, f in enumerate(frames):
        g = cv2.resize(f[y0:y1, x0:x1], (w, h), interpolation=cv2.INTER_CUBIC)
        pts = [tuple(int(round(c)) for c in seen[k]) for k in sorted(seen) if k <= i]
        for a, b in zip(pts, pts[1:]):
            cv2.line(g, a, b, RED, 3, cv2.LINE_AA)
        if ok and last is not None and i > last:
            bu, bv = res["bounce"]["image"]
            bx, by = (bu - x0) * sc, (bv - y0) * sc
            if 0 <= bx < w and 0 <= by < h:
                cv2.circle(g, (int(bx), int(by)), 12, YELLOW, 3, cv2.LINE_AA)
        if first is None:
            first = g
        p.stdin.write(g.tobytes())
    p.stdin.close()
    p.wait()
    return first


def _save_jpg(path, img, max_w=None):
    if max_w and img.shape[1] > max_w:
        s = max_w / img.shape[1]
        img = cv2.resize(img, None, fx=s, fy=s, interpolation=cv2.INTER_AREA)
    cv2.imwrite(str(path), img, [cv2.IMWRITE_JPEG_QUALITY, 82])


def process_clip(args):
    """Runs in a worker process. args: dict with clip path, taps, pitch, ids and output folder."""
    t0 = time.time()
    clip_path, out, cid = Path(args["path"]), Path(args["out"]), args["id"]
    frames, ts, (W, H) = read_clip(clip_path, max_frames=args.get("max_frames"))
    machine = args.get("machine")          # where the ball comes out of the machine (0-1 of the picture), if tapped
    machine_mode = args.get("bowling") == "machine" or bool(machine)
    la = args.get("launch_at")             # roughly when it came out, seconds into the clip
    # how early the ball may have left before the noted moment: seeing it leave the mouth is
    # close; a sound (machine or bat), or a first sighting further down the pitch, can be up
    # to a second late
    early = 0.3 if args.get("trigger") in (None, "mouth") else 1.0
    trimmed = 0.0
    if machine_mode and la is not None and len(frames) > 10:
        # the phone records overlapping clips of a fixed length; keep from a little before the ball
        # leaves the machine and a few after, so the viewing copy starts just before the ball
        s0 = int(np.searchsorted(ts, la - 0.5 - early))
        s1 = max(s0 + 10, int(np.searchsorted(ts, la + 3.5)))
        trimmed = float(ts[min(s0, len(ts) - 1)])
        frames, ts = frames[s0:s1], ts[s0:s1] - trimmed
        la -= trimmed
    cam = Camera.from_taps(args["taps"], W, H, args.get("pitch_yards", 22.0))
    empty = None
    if args.get("empty"):
        e = cv2.imread(args["empty"])
        if e is not None:
            empty = cv2.resize(e, (W, H), interpolation=cv2.INTER_AREA)
    result = {"id": cid, "frames": len(frames), "fps": round(fps_of(ts), 2), "duration": round(float(ts[-1]), 2)}
    if machine_mode:
        # no bowler to find: the phone kept this clip because a ball left the machine, and noted when
        mouth = (machine[0] * W, machine[1] * H) if machine else None
        if trimmed:
            result["trimmed_from"] = round(trimmed, 2)
        if la is not None:
            s0 = int(np.searchsorted(ts, la - early))
            s1 = int(np.searchsorted(ts, la + 2.7)) + 2
        else:
            s0, s1 = 0, len(frames)
        sc = Scene(frames, fps=fps_of(ts), cam=cam, window=(s0, s1))
        entry = sc.window[0]
        far = cam.project(0.0, 0.0, cam.pitch)
        path = track_ball(sc, start=max(entry, 1), toward=(float(far[0]), float(far[1])))
        res = fit(cam, path, ts, machine=mouth, machine_mode=True) if path else None
        result["bowler"] = "machine"
        result["trigger"] = args.get("trigger")
        result["status"] = "delivery" if (res and res["ok"]) else "ball_not_tracked"
        # a sound or a flicker can keep a clip with no ball in it: hold those back, as with bowlers
        result["hidden"] = result["status"] != "delivery"
    else:
        sc = Scene(frames, fps=fps_of(ts), cam=cam)
        entry = sc.entry_frame()
    if machine_mode:
        pass
    elif entry is None:
        result["status"] = "no_bowler"
        path, res = [], None
    else:
        path = track_ball(sc, start=entry)
        res = fit(cam, path, ts) if path else None
        sp = sc.approach_speed()
        result["approach_speed"] = round(sp, 2) if sp is not None else None
        if res and res["ok"]:
            result["status"] = "delivery"
        elif sp is not None and sp < WALKING:
            result["status"] = "walk_through"     # e.g. a batter walking down to the crease
        else:
            result["status"] = "ball_not_tracked"
    if not machine_mode:
        result["hidden"] = result["status"] in HIDDEN
    if res:
        result["ball"] = res
    bsig = bowler_signature(sc) if entry is not None and not machine_mode else None
    upto = res["first_frame"] if res else len(frames) // 3
    tsig = batter_signature(sc, cam, empty=empty, upto=upto)

    (out / "view").mkdir(parents=True, exist_ok=True)
    (out / "img").mkdir(parents=True, exist_ok=True)
    _render(out / "view" / f"{cid}.mp4", frames, fps_of(ts), path if (res and res["ok"]) else [], res)
    poster_i = res["first_frame"] if res else (entry or 0)
    _save_jpg(out / "img" / f"{cid}.jpg", frames[min(poster_i, len(frames) - 1)], max_w=720)
    # bowler thumbnail: the frame where the bowler is a good size
    best = None
    for i, b in enumerate(sc.bowler if not machine_mode else ()):
        if b and b[2] > 20 and (best is None or abs(b[3] - 0.32 * H) < abs(best[1][3] - 0.32 * H)):
            best = (i, b)
    if best:
        i, (x, y, w, h, _) = best
        pad = int(0.08 * h)
        _save_jpg(out / "img" / f"{cid}_bowler.jpg",
                  frames[i][max(0, y - pad):y + h + pad, max(0, x - pad):x + w + pad], max_w=400)
    # batter close-up
    box, stance = closeup_box(cam, W, H, frames, empty, upto)
    result["stance"] = stance
    if box[2] - box[0] > 20 and box[3] - box[1] > 20:
        _render_closeup(out / "view" / f"{cid}_bat.mp4", frames, fps_of(ts), box, path if (res and res["ok"]) else [], res)
        x0, y0, x1, y1 = box
        _save_jpg(out / "img" / f"{cid}_bat.jpg", cv2.resize(frames[min(poster_i, len(frames) - 1)][y0:y1, x0:x1],
                                                            (480, int(480 * (y1 - y0) / (x1 - x0)) // 2 * 2), interpolation=cv2.INTER_CUBIC))
        result["closeup"] = f"view/{cid}_bat.mp4"
        result["closeup_poster"] = f"img/{cid}_bat.jpg"
        # body position, from the pose model, when the ball was tracked to the batter
        try:
            body = pose.measure(cam, frames, ts, res, box) if (res and res["ok"]) else None
        except Exception:
            body = None
        if body:
            i, pts = body.pop("_draw")
            _save_jpg(out / "img" / f"{cid}_pose.jpg", pose.draw(frames[i], pts, cam, body, box))
            result["pose"] = body
            result["pose_img"] = f"img/{cid}_pose.jpg"
    x0, y0, x1, y1 = batter_box(cam, W, H)
    if x1 - x0 > 10 and y1 - y0 > 10:
        crop = frames[min(upto, len(frames) - 1)][y0:y1, x0:x1]
        crop = cv2.resize(crop, None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC)
        _save_jpg(out / "img" / f"{cid}_batter.jpg", crop, max_w=480)
    result["seconds"] = round(time.time() - t0, 2)
    return result, {"bowler": bsig, "batter": tsig}


def _t(iso):
    try:
        return datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp()
    except Exception:
        return 0.0


def process_session(session_dir, library=None, workers=None, max_frames=None, log=print):
    sd = Path(session_dir)
    sess = json.loads((sd / "session.json").read_text())
    out = sd / "out"
    out.mkdir(exist_ok=True)
    empty = str(sd / sess["empty"]) if sess.get("empty") and (sd / sess["empty"]).exists() else None
    clips = sorted(sess["clips"], key=lambda c: c.get("recorded_at", ""))
    def still(c):   # clips after a Recalibrate have their own still of the empty net
        e = c.get("empty")
        return str(sd / e) if e and (sd / e).exists() else (None if c.get("calibration") else empty)
    machine = sess.get("bowling") == "machine"
    def taps(c):
        return c.get("calibration") or sess["calibration"]
    jobs = [{"path": str(sd / c["file"]), "out": str(out), "id": c["id"], "taps": taps(c),
             "pitch_yards": sess.get("pitch_yards", 22.0), "empty": still(c), "max_frames": max_frames,
             "bowling": "machine" if machine else "bowlers",
             "machine": taps(c).get("machine") if machine else None,
             "launch_at": c.get("launch_at") if machine else None,
             "trigger": c.get("trigger") if machine else None} for c in clips]
    workers = workers or max(1, os.cpu_count() or 1)
    t0 = time.time()
    results, sigs = [], []
    if workers == 1:
        done = map(process_clip, jobs)
    else:
        ex = ProcessPoolExecutor(max_workers=workers)
        done = ex.map(process_clip, jobs)
    for c, (r, s) in zip(clips, done):
        r.update({"file": c["file"], "recorded_at": c.get("recorded_at"), "t": _t(c.get("recorded_at", "")),
                  "view": f"view/{c['id']}.mp4", "poster": f"img/{c['id']}.jpg",
                  "thumb_bowler": f"img/{c['id']}_bowler.jpg", "thumb_batter": f"img/{c['id']}_batter.jpg"})
        results.append(r)
        sigs.append(s)
        log(f"  {c['id']}: {r['status']}" + (f", {r['ball']['speed_mph']:.0f} mph" if r.get("ball", {}).get("ok") else "")
            + f" ({r['seconds']}s)")
    if workers != 1:
        ex.shutdown()

    lib = (library or {}).get("players", [])
    shown = [not r.get("hidden") for r in results]
    # bowlers: group lookalikes within the session, then suggest names
    bsigs = [s["bowler"] if ok else None for s, ok in zip(sigs, shown)]
    bgroups = []
    for k, g in enumerate(grouping.cluster(bsigs, grouping.BOWLER_SAME)):
        gid = f"B{k + 1}"
        msig = grouping.mean_sig([bsigs[i] for i in g])
        for i in g:
            results[i]["bowler_group"] = gid
        bgroups.append({"id": gid, "clips": [results[i]["id"] for i in g],
                        "suggest": grouping.suggest(msig, lib, "bowler")})
    # batters: stints of consecutive clips, then group stints that look alike
    tsigs = [s["batter"] if ok else None for s, ok in zip(sigs, shown)]
    vis = [i for i, ok in enumerate(shown) if ok]
    stints = [[vis[k] for k in st] for st in grouping.batter_stints([results[i] for i in vis], [tsigs[i] for i in vis])]
    ssigs = [grouping.mean_sig([tsigs[i] for i in st]) for st in stints]
    tgroups = []
    stint_rows = []
    for k, st in enumerate(stints):
        sid = f"S{k + 1}"
        for i in st:
            results[i]["batter_stint"] = sid
        stint_rows.append({"id": sid, "clips": [results[i]["id"] for i in st]})
    for k, g in enumerate(grouping.cluster(ssigs, grouping.BATTER_SAME)):
        gid = f"T{k + 1}"
        msig = grouping.mean_sig([ssigs[i] for i in g])
        for i in g:
            stint_rows[i]["group"] = gid
            for cid in stint_rows[i]["clips"]:
                next(r for r in results if r["id"] == cid)["batter_group"] = gid
        tgroups.append({"id": gid, "stints": [stint_rows[i]["id"] for i in g],
                        "suggest": grouping.suggest(msig, lib, "batter")})

    cam = Camera.from_taps(sess["calibration"], 720, 1280, sess.get("pitch_yards", 22.0))
    doc = {"session": {**{k: sess.get(k) for k in ("id", "date", "net", "pitch_yards", "venue")},
                       "bowling": sess.get("bowling") or "bowlers", "solo": bool(sess.get("solo"))},
           "processed_at": datetime.utcnow().isoformat(timespec="seconds") + "Z",
           "processing_seconds": round(time.time() - t0, 1),
           "pitch_m": round(cam.pitch, 2),
           "clips": results, "bowler_groups": bgroups, "batter_stints": stint_rows, "batter_groups": tgroups}
    (out / "results.json").write_text(json.dumps(doc, indent=1))
    (out / "signatures.json").write_text(json.dumps({r["id"]: s for r, s in zip(results, sigs)}))
    log(f"{len(results)} clips in {doc['processing_seconds']}s -> {out / 'results.json'}")
    return doc


def learn(session_dir, library, tags):
    """After tagging: fold each tagged player's look from this session into the library."""
    from .people import merge
    sd = Path(session_dir)
    sigs = json.loads((sd / "out" / "signatures.json").read_text())
    players = {p["id"]: p for p in library.setdefault("players", [])}
    date = json.loads((sd / "session.json").read_text()).get("date")
    for cid, t in tags.get("clips", {}).items():
        if t.get("hide"):
            continue
        s = sigs.get(cid) or {}
        for role in ("bowler", "batter"):
            pid = t.get(role)
            if pid and pid in players and s.get(role):
                p = players[pid]
                p[f"{role}_sig"] = merge(p.get(f"{role}_sig"), s[role])
                if date and date not in p.setdefault("seen", []):
                    p["seen"].append(date)
    return library
