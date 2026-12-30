"""Runs on GitHub Actions: picks up uploaded sessions from the club's storage, processes
them, and learns players' looks from newly saved tags.

  NETS_API=https://... NETS_SECRET=... python -m nets.remote
"""
import hashlib
import hmac
import json
import os
import re
import sys
import tempfile
import time
import traceback
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

from .pipeline import process_session, learn


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


class Api:
    def __init__(self, base, secret):
        self.base = base.rstrip("/")
        d = hmac.new(secret.encode(), b"nhcc-nets:process", hashlib.sha256).digest()
        self.key = hmac.new(d, b"v1", hashlib.sha256).hexdigest()

    def _req(self, method, path, data=None, ctype=None, tries=4):
        for k in range(tries):
            req = urllib.request.Request(self.base + path, data=data, method=method)
            req.add_header("X-Nets-Key", self.key)
            req.add_header("User-Agent", "nhcc-nets-processing")
            if ctype:
                req.add_header("Content-Type", ctype)
            try:
                with urllib.request.urlopen(req, timeout=120) as r:
                    return r.read()
            except urllib.error.HTTPError as e:
                if e.code == 404:
                    return None
                if k == tries - 1 or e.code in (400, 401, 403):
                    raise
            except urllib.error.URLError:
                if k == tries - 1:
                    raise
            time.sleep(2 ** k)

    def get_json(self, path):
        b = self._req("GET", path)
        return json.loads(b) if b is not None else None

    def get_file(self, key):
        return self._req("GET", "/internal/file?key=" + urllib.parse.quote(key))

    def put_file(self, key, data, ctype):
        self._req("PUT", "/internal/file?key=" + urllib.parse.quote(key), data=data, ctype=ctype)

    def put_json(self, key, obj):
        self.put_file(key, json.dumps(obj).encode(), "application/json")

    def status(self, sid, patch):
        self._req("POST", f"/internal/status?id={urllib.parse.quote(sid)}", data=json.dumps(patch).encode(),
                  ctype="application/json")

    def list(self, prefix):
        return self.get_json("/internal/list?prefix=" + urllib.parse.quote(prefix)) or []


CTYPES = {".mp4": "video/mp4", ".webm": "video/webm", ".jpg": "image/jpeg", ".json": "application/json"}


def library(api):
    """Names of everyone signed up, with their learned looks."""
    players = (api.get_json("/internal/file?key=players.json") or {}).get("players", [])
    sigs = {p["id"]: p for p in (api.get_json("/internal/file?key=library.json") or {}).get("players", [])}
    out = []
    for p in players:
        s = sigs.get(p["id"], {})
        out.append({"id": p["id"], "name": p.get("name", ""), "bowler_sig": s.get("bowler_sig"),
                    "batter_sig": s.get("batter_sig"), "seen": s.get("seen", [])})
    return {"players": out}


def process_one(api, sid, lib):
    print(f"processing {sid}")
    api.status(sid, {"state": "processing", "started_at": now()})
    t0 = time.time()
    with tempfile.TemporaryDirectory() as td:
        sd = Path(td)
        pre = f"sessions/{sid}/"
        sess = api.get_json("/internal/file?key=" + urllib.parse.quote(pre + "session.json"))
        if not sess:
            raise RuntimeError("session.json missing")
        keys = [o["key"] for o in api.list(pre + "clips/")]
        (sd / "clips").mkdir()
        have = set()

        def fetch(k):
            name = k[len(pre):]
            (sd / name).write_bytes(api.get_file(k))
            return name
        with ThreadPoolExecutor(8) as ex:
            have = set(ex.map(fetch, keys))
        empty = api.get_file(pre + "empty.jpg")
        if empty:
            (sd / "empty.jpg").write_bytes(empty)
            sess["empty"] = "empty.jpg"
        else:
            sess["empty"] = None
        # stills taken after a Recalibrate partway through the session
        for name in sorted({c.get("empty") for c in sess.get("clips", []) if c.get("empty")} - {"empty.jpg"}):
            if not re.fullmatch(r"empty-\d{1,3}\.jpg", name):
                continue
            b = api.get_file(pre + name)
            if b:
                (sd / name).write_bytes(b)
        # only clips that actually arrived
        sess["clips"] = [c for c in sess.get("clips", []) if c["file"] in have]
        (sd / "session.json").write_text(json.dumps(sess))
        doc = process_session(sd, library=lib)
        out = sd / "out"
        files = [p for p in out.rglob("*") if p.is_file()]

        def push(p):
            rel = p.relative_to(out).as_posix()
            api.put_file(pre + "out/" + rel, p.read_bytes(), CTYPES.get(p.suffix, "application/octet-stream"))
        with ThreadPoolExecutor(8) as ex:
            list(ex.map(push, files))
        out_bytes = sum(p.stat().st_size for p in files)
    n = len(doc["clips"])
    balls = sum(1 for c in doc["clips"] if not c.get("hidden"))
    api.status(sid, {"state": "ready", "processed_at": now(), "clips": n, "balls": balls,
                     "seconds": round(time.time() - t0), "out_bytes": out_bytes})
    print(f"  {sid}: {n} clips, {balls} balls, {round(time.time() - t0)}s")


def learn_one(api, sid, lib):
    pre = f"sessions/{sid}/"
    tags = api.get_json("/internal/file?key=" + urllib.parse.quote(pre + "tags.json"))
    sigs = api.get_json("/internal/file?key=" + urllib.parse.quote(pre + "out/signatures.json"))
    sess = api.get_json("/internal/file?key=" + urllib.parse.quote(pre + "session.json")) or {}
    if not tags or not sigs:
        return
    with tempfile.TemporaryDirectory() as td:
        sd = Path(td)
        (sd / "out").mkdir()
        (sd / "out" / "signatures.json").write_text(json.dumps(sigs))
        (sd / "session.json").write_text(json.dumps(sess))
        learn(sd, lib, tags)
    api.put_json("library.json", {"players": [
        {k: p.get(k) for k in ("id", "bowler_sig", "batter_sig", "seen")} for p in lib["players"]]})
    api.status(sid, {"learned_at": now()})
    print(f"learned from {sid}")


def main():
    base, secret = os.environ.get("NETS_API"), os.environ.get("NETS_SECRET")
    if not base or not secret:
        print("NETS_API / NETS_SECRET not set: nothing to do")
        return 0
    api = Api(base, secret)
    pending = api.get_json("/internal/pending") or {}
    if not pending.get("process") and not pending.get("learn"):
        print("nothing waiting")
        return 0
    lib = library(api)
    failed = 0
    # learn first, so this run's suggestions use the latest tags
    for sid in pending.get("learn", []):
        try:
            learn_one(api, sid, lib)
        except Exception:
            traceback.print_exc()
            failed += 1
    for sid in pending.get("process", []):
        try:
            process_one(api, sid, lib)
        except Exception as e:
            traceback.print_exc()
            api.status(sid, {"state": "failed", "error": str(e)[:300], "failed_at": now()})
            failed += 1
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
