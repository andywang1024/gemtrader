"""Parity test: Rust engine (engine-rs) vs TS self-play (tools/selfplay.js), record for record.

Both sides play the same seeded games with an evaluator that needs no network (uniform or
heuristic), so every random draw, legal-move list, search visit count and feature byte must agree.
Usage (from gemtrader/): python training/parity_rs.py [--games 300] [--evaluator uniform|heuristic]
"""

import argparse
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import gtrs  # noqa: E402

TOOLS = HERE.parent / "packages" / "engine" / "dist-tools" / "tools"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--games", type=int, default=300)
    ap.add_argument("--evaluator", default="uniform")
    ap.add_argument("--full", type=int, default=40)
    ap.add_argument("--fast", type=int, default=10)
    ap.add_argument("--seed-base", type=int, default=5_000_000)
    args = ap.parse_args()
    mix = "0.4,0.3,0.3"

    out = Path(tempfile.mkdtemp(prefix="parity-"))
    t0 = time.time()
    subprocess.run(
        [str(x) for x in ["node", TOOLS / "selfplay.js", args.evaluator, args.games, out, args.full, args.fast, 0.5, args.seed_base, mix]],
        check=True,
    )
    t_ts = time.time() - t0
    ts = np.concatenate([np.fromfile(f, np.uint8) for f in sorted(out.glob("*.bin"))])

    t0 = time.time()
    pool = gtrs.Pool(
        mode="selfplay",
        slots=1,
        slotSize=min(args.games, 1024),
        totalGames=args.games,
        seedBase=args.seed_base,
        evaluator={"eval": args.evaluator, "sims": 0},
        fullSims=args.full,
        fastSims=args.fast,
        fullProb=0.5,
        rootNoise=0.3,
        mix=[0.4, 0.3, 0.3],
        recordFormat=1,
        valueOnly=False,
    )
    while pool.games_done() < args.games:
        pool.step(0)
    rs = pool.take_records()
    t_rs = time.time() - t0

    size = pool.record_bytes
    a = ts.reshape(-1, size)
    b = rs.reshape(-1, size)
    print(f"TS {len(a)} records in {t_ts:.1f}s, Rust {len(b)} records in {t_rs:.1f}s")
    key = lambda m: m[np.lexsort(m.T[::-1])]  # noqa: E731
    if len(a) != len(b):
        print("FAIL: record counts differ")
        sys.exit(1)
    a, b = key(a), key(b)
    diff = np.nonzero((a != b).any(1))[0]
    if len(diff):
        cols = np.nonzero(a[diff[0]] != b[diff[0]])[0]
        print(f"FAIL: {len(diff)} records differ; first differing columns {cols[:20]}")
        sys.exit(1)
    print("PASS: identical records")


if __name__ == "__main__":
    main()
