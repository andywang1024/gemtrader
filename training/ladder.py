"""Elo ladder of AI settings: round robin of 2-player games on the Rust engine, Bradley-Terry fit.

  python training/ladder.py --new NEW.pt --old runs/v4/weights/it009.json [--games 400] [--out ladder.json]

Candidates only use the two networks the game bundles (new = strong level, old = legacy), so any
level picked from the ladder costs no download size.
"""

import argparse
import itertools
import json
import math
import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gtrs  # noqa: E402
import nets  # noqa: E402
from runner import Runner  # noqa: E402

# name: (net, simulations, temperature, c_puct); net 0 = new, 1 = old
CANDIDATES = {
    "old-1-t1": (1, 2, 1.0, 1.4),
    "old-8-t2": (1, 8, 2.0, 1.4),
    "old-8-t1 (weak)": (1, 8, 1.0, 1.4),
    "old-48-t0.25 (medium)": (1, 48, 0.25, 1.4),
    "old-400 (old strong)": (1, 400, 0.0, 1.4),
    "new-1": (0, 1, 0.0, 0.4),
    "new-2": (0, 2, 0.0, 0.4),
    "new-4": (0, 4, 0.0, 0.4),
    "new-8-t1": (0, 8, 1.0, 0.4),
    "new-8": (0, 8, 0.0, 0.4),
    "new-16": (0, 16, 0.0, 0.4),
    "new-32": (0, 32, 0.0, 0.4),
    "new-64": (0, 64, 0.0, 0.4),
    "new-128": (0, 128, 0.0, 0.4),
    "new-400 (strong)": (0, 400, 0.0, 0.4),
}


def bot(spec):
    net, sims, temp, c = spec
    return {"eval": "nn", "net": net, "sims": sims, "temperature": temp, "cPuct": c, "scoreLambda": 0.0}


def match(models, a, b, games, seed):
    pool = gtrs.Pool(mode="arena", slots=1, slotSize=min(1024, games), totalGames=games, players=2,
                     bots=[bot(a), bot(b)], seedBase=seed, scoreLambda=0.0)
    Runner(pool, models).start().join()
    rows = pool.take_summaries()
    pool.close()
    return float(np.mean([r["shares"][0] for r in rows])), len(rows)


def fit(names, results, iters=2000):
    """Bradley-Terry by gradient ascent on Elo; results: list of (i, j, score_i, games)."""
    elo = np.zeros(len(names))
    for _ in range(iters):
        grad = np.zeros(len(names))
        for i, j, s, n in results:
            p = 1 / (1 + 10 ** ((elo[j] - elo[i]) / 400))
            grad[i] += n * (s - p)
            grad[j] -= n * (s - p)
        elo += 0.5 * grad / max(1, len(results))
        elo -= elo.mean()
    return elo


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--new", required=True)
    ap.add_argument("--old", required=True)
    ap.add_argument("--games", type=int, default=400)
    ap.add_argument("--out", default="ladder.json")
    args = ap.parse_args()
    models = {0: nets.load(args.new), 1: nets.load(args.old)}
    names = list(CANDIDATES)
    results = []
    t0 = time.time()
    for k, (i, j) in enumerate(itertools.combinations(range(len(names)), 2)):
        s, n = match(models, CANDIDATES[names[i]], CANDIDATES[names[j]], args.games, 3_000_000 + k * 10_000)
        results.append((i, j, s, n))
        print(f"{names[i]:>22} vs {names[j]:<22} {s:6.1%}  ({time.time() - t0:.0f}s)", flush=True)
    elo = fit(names, results)
    elo -= elo[names.index("old-8-t1 (weak)")]
    order = np.argsort(elo)
    print("\nElo (weak = 0):")
    for i in order:
        print(f"  {names[i]:<24} {elo[i]:7.0f}")
    Path(args.out).write_text(json.dumps({"elo": {names[i]: float(elo[i]) for i in order},
                                          "results": [[names[i], names[j], s, n] for i, j, s, n in results]},
                                         ensure_ascii=False, indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
