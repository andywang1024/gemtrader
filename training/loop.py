"""AlphaZero-style training loop: self-play (Node) -> train (PyTorch) -> evaluate (Node arena).

Runs unattended: every iteration is evaluated in 4-player games against the reigning champion;
a network that beats it is promoted, bundled into the engine (src/bot/weights.ts + engine
build) and the plain-language log (training/学习日志.md) is regenerated.
Resumable: each finished step leaves its output on disk and is skipped on restart.
Usage: python loop.py [--run runs/main] [--iters 40]
Phase 2: python loop.py --run runs/v2 --seed-run runs/main --hidden 512,512,256 --full-sims 300 --league-prob 0.3
starts a bigger network from the seed run's latest self-play data and its champion, then keeps
past champions around as league opponents.
Phase 3 (gem returns, 710 features / 96 actions): python loop.py --run runs/v3 --seed-run runs/v2x
--seed-init --hidden 512,512,256 --full-sims 300 --league-prob 0.3 --workers 13 --no-bundle
continues training the expanded v2 champion (expand_weights.py) on converted data (convert_data.py).
Phase 4 (corrected card data): python loop.py --run runs/v4 --seed-run runs/v2x --seed-init ...
the seed run keeps only its champion (its self-play used the old, wrong card list), so iteration 0
self-plays with that champion and trains from its weights instead of reusing old data.
"""

import argparse
import json
import math
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ENGINE = ROOT.parent / "packages" / "engine"
TOOLS = ENGINE / "dist-tools" / "tools"
EXTRA_ENV = {}


def sh(cmd, log, cwd=None):
    print("$", " ".join(str(c) for c in cmd), flush=True)
    env = {**os.environ, "PYTHONIOENCODING": "utf-8", **EXTRA_ENV}
    proc = subprocess.run(
        [str(c) for c in cmd], capture_output=True, text=True, cwd=cwd, encoding="utf-8", errors="replace", env=env
    )
    out = proc.stdout + proc.stderr
    print(out, flush=True)
    with open(log, "a", encoding="utf-8") as f:
        f.write("$ " + " ".join(str(c) for c in cmd) + "\n" + out + "\n")
    if proc.returncode != 0:
        raise SystemExit(f"command failed: {cmd}")
    return out


def read_jsonl(path):
    if not path.exists():
        return []
    return [json.loads(l) for l in path.read_text(encoding="utf-8").splitlines() if l.strip()]


def append_jsonl(path, item):
    with open(path, "a", encoding="utf-8") as f:
        f.write(json.dumps(item, ensure_ascii=False) + "\n")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", default=str(ROOT / "runs" / "main"))
    ap.add_argument("--iters", type=int, default=40)
    ap.add_argument("--bootstrap-games", type=int, default=6000)
    ap.add_argument("--games", type=int, default=2000)
    ap.add_argument("--full-sims", type=int, default=200)
    ap.add_argument("--fast-sims", type=int, default=50)
    ap.add_argument("--full-prob", type=float, default=0.5)
    ap.add_argument("--mix", default="0,0,1", help="share of 2/3/4-player self-play games")
    ap.add_argument("--window", type=int, default=8)
    ap.add_argument("--eval-players", type=int, default=4)
    ap.add_argument("--eval-games", type=int, default=300)
    ap.add_argument("--hidden", default="256,256,256")
    ap.add_argument("--seed-run", help="earlier run whose data and champion this run starts from")
    ap.add_argument("--seed-epochs", type=float, default=6)
    ap.add_argument("--seed-init", action="store_true", help="iteration 0 continues from the seed champion's weights")
    ap.add_argument("--workers", type=int, help="CPU threads for self-play and arena (default: all)")
    ap.add_argument("--no-bundle", action="store_true", help="do not rebuild the game's engine on promotion")
    ap.add_argument("--league-prob", type=float, default=0.0)
    ap.add_argument("--league-size", type=int, default=4)
    ap.add_argument("--report", default=str(ROOT / "学习日志.md"))
    args = ap.parse_args()
    if args.workers:
        EXTRA_ENV["GEMTRADER_WORKERS"] = str(args.workers)

    run = Path(args.run)
    (run / "weights").mkdir(parents=True, exist_ok=True)
    log = run / "log.txt"
    evals_file = run / "evals.jsonl"
    champ_file = run / "champions.jsonl"
    node = shutil.which("node")
    npx = shutil.which("npx")
    python = sys.executable
    n = args.eval_players

    def arena(weights, opponent, label, it):
        bots = [f"mcts-nn:200:{weights}"] + [opponent] * (n - 1)
        out = sh([node, TOOLS / "arena.js", n, args.eval_games, *bots], log)
        share = float(re.search(r"win share per seat ([\d.]+)%", out).group(1)) / 100
        margin = 1.96 * math.sqrt(share * (1 - share) / args.eval_games)
        append_jsonl(evals_file, {"iter": it, "players": n, "label": label, "share": share, "margin": margin})
        return share, margin

    def promote(it, weights):
        if not args.no_bundle:
            sh([python, ROOT / "export_weights.py", weights], log)
            sh([npx, "tsc", "-p", "tsconfig.build.json"], log, cwd=ENGINE)
        shutil.copy(weights, run / "weights" / "champion.json")

    def done(d):
        return (d / "meta.json").exists()

    seed_dirs, seed_champion = [], None
    if args.seed_run:
        seed = Path(args.seed_run)
        seed_dirs = [d for d in sorted((seed / "data").glob("it*")) if done(d)]
        seed_iter = next(c["iter"] for c in reversed(read_jsonl(seed / "champions.jsonl")) if c["promoted"])
        seed_champion = (seed / "weights" / f"it{seed_iter:03d}.json", f"上一阶段第 {seed_iter} 轮")

    champions = read_jsonl(champ_file)
    promoted_iters = [c["iter"] for c in champions if c["promoted"]]
    if promoted_iters:
        champion = (run / "weights" / f"it{promoted_iters[-1]:03d}.json", f"第 {promoted_iters[-1]} 轮")
    else:
        champion = seed_champion

    for it in range(args.iters):
        data = run / "data" / f"it{it:03d}"
        weights = run / "weights" / f"it{it:03d}.json"
        prev = run / "weights" / f"it{it - 1:03d}.json"
        seeded = it == 0 and seed_dirs
        if not done(data) and not seeded:
            if it > 0:
                evaluator = f"nn:{prev}"
            elif args.seed_init and seed_champion:
                evaluator = f"nn:{seed_champion[0]}"
            else:
                evaluator = "heuristic"
            games = args.bootstrap_games if it == 0 else args.games
            league = [seed_champion[0]] if seed_champion else []
            league += [run / "weights" / f"it{i:03d}.json" for i in promoted_iters if i < it - 1]
            opponents = ";".join(f"nn:{w}" for w in league[-args.league_size :])
            sh(
                [
                    node, TOOLS / "selfplay.js", evaluator, games, data,
                    args.full_sims, args.fast_sims, args.full_prob, it * 1_000_000, args.mix,
                    args.league_prob if opponents else 0, opponents,
                ],
                log,
            )
        if not weights.exists():
            own = [d for d in (run / "data" / f"it{i:03d}" for i in range(it + 1)) if done(d)]
            window = (seed_dirs + own)[-args.window :]
            epochs = args.seed_epochs if seeded else 3 if it == 0 else 2
            cmd = [python, ROOT / "train.py", "--data", *window, "--out", weights, "--epochs", epochs, "--hidden", args.hidden]
            if it > 0:
                cmd += ["--init", prev]
            elif args.seed_init and seed_champion:
                cmd += ["--init", seed_champion[0]]
            sh(cmd, log)
            shutil.copy(weights, run / "weights" / "latest.json")
        if any(c["iter"] == it for c in read_jsonl(champ_file)):
            continue
        if it % 5 == 0 or it == args.iters - 1:
            arena(weights, "mcts-h:200", "启发式搜索 AI", it)
        if champion is None:
            promoted = True
        else:
            share, margin = arena(weights, f"mcts-nn:200:{champion[0]}", f"冠军（{champion[1]}）", it)
            promoted = share - margin > 1 / n
        append_jsonl(champ_file, {"iter": it, "promoted": promoted, "champion": champion and champion[1]})
        if promoted:
            promote(it, weights)
            champion = (weights, f"第 {it} 轮")
            promoted_iters.append(it)
        report = [python, ROOT / "report.py", "--run", run, "--players", n, "--out", args.report]
        if args.seed_init and seed_champion:
            report += ["--first-teacher", f"冠军（{seed_champion[1]}）"]
        if args.no_bundle:
            report.append("--no-bundle")
        sh(report, log)


if __name__ == "__main__":
    main()
