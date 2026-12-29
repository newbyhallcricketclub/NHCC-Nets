"""Command line:

  python -m nets process <session_dir> [--library players.json] [--workers N]
  python -m nets learn <session_dir> --library players.json --tags tags.json
"""
import argparse
import json
from pathlib import Path

from .pipeline import process_session, learn


def main():
    ap = argparse.ArgumentParser(prog="nets")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("process", help="process every clip in a session folder")
    p.add_argument("session")
    p.add_argument("--library", help="players.json with names and learned looks")
    p.add_argument("--workers", type=int)
    p.add_argument("--max-frames", type=int, help="only read this many frames per clip (testing)")
    l = sub.add_parser("learn", help="update the players library from confirmed tags")
    l.add_argument("session")
    l.add_argument("--library", required=True)
    l.add_argument("--tags", required=True)
    a = ap.parse_args()
    if a.cmd == "process":
        lib = json.loads(Path(a.library).read_text()) if a.library and Path(a.library).exists() else None
        process_session(a.session, library=lib, workers=a.workers, max_frames=a.max_frames)
    else:
        lp = Path(a.library)
        lib = json.loads(lp.read_text()) if lp.exists() else {"players": []}
        lib = learn(a.session, lib, json.loads(Path(a.tags).read_text()))
        lp.write_text(json.dumps(lib, indent=1))
        print(f"library updated: {len(lib['players'])} players")


if __name__ == "__main__":
    main()
