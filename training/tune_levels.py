"""Finds AI_LEVELS settings for a new network that play like the old levels did.

  python training/tune_levels.py --new NEW.pt --old runs/v4/weights/it009.json [--games 1000]

Each candidate (simulations, temperature) with the new network plays 2-player games against the
old network at the old level's settings; ~50% means the level feels the same as before.
"""

import argparse
import math
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gtrs  # noqa: E402
import nets  # noqa: E402
from runner import Runner  # noqa: E402

OLD_LEVELS = {"weak": (8, 1.0), "medium": (48, 0.25)}
CANDIDATES = {
    "weak": [(8, 1.0), (8, 2.0), (8, 3.0), (4, 2.0), (4, 4.0), (2, 1.0)],
    "medium": [(48, 0.25), (24, 0.5), (16, 0.5), (16, 1.0), (8, 0.5), (12, 1.0)],
}


def match(new, old, a, b, games, players=2):
    bots = [{"eval": "nn", "net": 0, "sims": a[0], "temperature": a[1]},
            {"eval": "nn", "net": 1, "sims": b[0], "temperature": b[1]}]
    size = min(2048, games)
    pool = gtrs.Pool(mode="arena", slots=1, slotSize=size, totalGames=games, players=players, bots=bots,
                     seedBase=900000, scoreLambda=0.0)
    Runner(pool, {0: new, 1: old}).start().join()
    rows = pool.take_summaries()
    pool.close()
    share = np.array([r["shares"][0] / max(1, r["seatBot"].count(0)) for r in rows])
    return share.mean(), 1.96 * share.std(ddof=1) / math.sqrt(len(share))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--new", required=True)
    ap.add_argument("--old", required=True)
    ap.add_argument("--games", type=int, default=1000)
    args = ap.parse_args()
    new, old = nets.load(args.new), nets.load(args.old)
    for level, cands in CANDIDATES.items():
        for c in cands:
            share, ci = match(new, old, c, OLD_LEVELS[level], args.games)
            print(f"{level}: new {c} vs old {OLD_LEVELS[level]}: {share:.1%} +- {ci:.1%}", flush=True)


if __name__ == "__main__":
    main()
