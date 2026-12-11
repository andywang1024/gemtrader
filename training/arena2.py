"""Arena on the Rust engine with GPU inference.

  python training/arena2.py --a W1 [--a-sims 200] --b W2|heuristic [--b-sims 200] [--games 1000] [--players 4]

A takes one seat, B the other players-1 seats; the seat rotates every game and the seeds are
fixed (arena-<n>), so two runs with the same --seed-base play the same deals.
Prints A's win share per seat (even = 1/players) with a 95% interval and A's average score margin.
"""

import argparse
import json
import math
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gtrs  # noqa: E402
import nets  # noqa: E402
from runner import Runner  # noqa: E402


def bot_spec(name, net_id, sims, c_puct=None, lam=None):
    spec = {"eval": "heuristic", "sims": sims} if name == "heuristic" else {"eval": "nn", "net": net_id, "sims": sims}
    if c_puct is not None:
        spec["cPuct"] = c_puct
    if lam is not None:
        spec["scoreLambda"] = lam
    return spec


def play(a, b, games=1000, players=4, seed_base=0, threads=0, slot_size=None, a_opts=None, b_opts=None, sims=(200, 200)):
    """a, b: model path / torch model / "heuristic". Returns a dict with A's share, interval and margin."""
    models = {}
    specs = []
    for net_id, (who, opts, s) in enumerate(((a, a_opts or {}, sims[0]), (b, b_opts or {}, sims[1]))):
        if who == "heuristic":
            specs.append(bot_spec("heuristic", 0, s, **opts))
        else:
            models[net_id] = nets.load(who) if isinstance(who, (str, Path)) else who
            specs.append(bot_spec("nn", net_id, s, **opts))
    bots = [specs[0]] + [specs[1]] * (players - 1)
    size = slot_size or min(2048, max(64, games // 2))
    slots = 2 if games > size else 1
    pool = gtrs.Pool(mode="arena", threads=threads, slots=slots, slotSize=size, totalGames=games, seedBase=seed_base,
                     players=players, bots=bots, recordFormat=2)
    if models:
        Runner(pool, models).start().join()
    else:
        while pool.games_done() < games:
            pool.step(0)
    rows = pool.take_summaries()
    pool.close()
    share = np.array([r["shares"][0] for r in rows])
    margin = np.array([r["margins"][0] for r in rows])
    mean = share.mean()
    ci = 1.96 * share.std(ddof=1) / math.sqrt(len(share))
    return {"games": len(rows), "players": players, "share": float(mean), "ci": float(ci),
            "margin": float(margin.mean()), "margin_ci": float(1.96 * margin.std(ddof=1) / math.sqrt(len(margin)))}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--a", required=True)
    ap.add_argument("--b", required=True)
    ap.add_argument("--a-sims", type=int, default=200)
    ap.add_argument("--b-sims", type=int, default=200)
    ap.add_argument("--a-c", type=float)
    ap.add_argument("--b-c", type=float)
    ap.add_argument("--a-lambda", type=float)
    ap.add_argument("--b-lambda", type=float)
    ap.add_argument("--games", type=int, default=1000)
    ap.add_argument("--players", type=int, default=4)
    ap.add_argument("--seed-base", type=int, default=0)
    ap.add_argument("--threads", type=int, default=0)
    args = ap.parse_args()
    a_opts = {k: v for k, v in (("c_puct", args.a_c), ("lam", args.a_lambda)) if v is not None}
    b_opts = {k: v for k, v in (("c_puct", args.b_c), ("lam", args.b_lambda)) if v is not None}
    r = play(args.a, args.b, args.games, args.players, args.seed_base, args.threads, a_opts=a_opts, b_opts=b_opts,
             sims=(args.a_sims, args.b_sims))
    print(json.dumps(r))


if __name__ == "__main__":
    main()
