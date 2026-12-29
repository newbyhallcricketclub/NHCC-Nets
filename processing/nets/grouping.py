"""Grouping lookalike players within a session, and suggesting names from past weeks."""
import numpy as np
from .people import distance, merge

BOWLER_SAME = 0.50      # below this, two bowler signatures are treated as the same person.
                        # Kept tight on purpose: splitting one player into two groups only costs
                        # an extra confirmation, merging two players means fixing clips by hand.
BATTER_SAME = 0.35      # batters are small and far away, so their signatures sit closer together
# Name suggestions: (high below, medium below, never suggest above) per role
SUGGEST = {"bowler": (0.45, 0.55, 0.65), "batter": (0.25, 0.35, 0.45)}


def cluster(sigs, thresh):
    """Average-linkage clustering. Returns a list of groups (lists of indices)."""
    idx = [i for i, s in enumerate(sigs) if s]
    groups = [[i] for i in idx]
    if len(groups) < 2:
        return groups
    D = {}
    for a in idx:
        for b in idx:
            if a < b:
                D[(a, b)] = distance(sigs[a], sigs[b])

    def gd(g1, g2):
        return float(np.mean([D[(min(a, b), max(a, b))] for a in g1 for b in g2]))

    while len(groups) > 1:
        best = None
        for i in range(len(groups)):
            for j in range(i + 1, len(groups)):
                d = gd(groups[i], groups[j])
                if best is None or d < best[0]:
                    best = (d, i, j)
        if best[0] > thresh:
            break
        _, i, j = best
        groups[i] += groups[j]
        del groups[j]
    return [sorted(g) for g in groups]


def mean_sig(sigs):
    out = None
    for s in sigs:
        if s:
            out = merge(out, s) if out else s
    return out


def batter_stints(clips, sigs, gap_s=600):
    """Consecutive clips with the same-looking batter form a stint. clips are in time order;
    each has 'recorded_at' (seconds). Returns lists of clip indices."""
    stints = []
    cur, cur_sig, last_t = [], None, None
    for i, c in enumerate(clips):
        s = sigs[i]
        t = c.get("t", 0)
        new = (not cur) or (last_t is not None and t - last_t > gap_s)
        if not new and s and cur_sig and distance(cur_sig, s) > BATTER_SAME:
            new = True
        if new and cur:
            stints.append(cur)
            cur, cur_sig = [], None
        cur.append(i)
        if s:
            cur_sig = merge(cur_sig, s) if cur_sig else s
        last_t = t
    if cur:
        stints.append(cur)
    return stints


def suggest(sig, library, role, top=3):
    """library: list of players with '<role>_sig'. Returns best matches with a confidence."""
    key = f"{role}_sig"
    scored = sorted(((distance(sig, p.get(key)), p) for p in library if p.get(key)), key=lambda x: x[0])
    out = []
    hi, med, mx = SUGGEST[role]
    for k, (d, p) in enumerate(scored[:top]):
        if d > mx:
            break
        margin = (scored[k + 1][0] - d) if k + 1 < len(scored) else 1.0
        conf = "high" if (d < hi and margin > 0.08) else ("medium" if d < med else "low")
        out.append({"player": p["id"], "name": p.get("name", ""), "distance": round(d, 3), "confidence": conf})
    return out
