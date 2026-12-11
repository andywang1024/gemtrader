"""Continuous GPU self-play: plays games forever with the newest weights and writes data shards.

  python training/selfplay2.py --run <runs>/r1 [--slot-size 4096] [--shard-games 2000]

Reads <run>/weights/latest.json ({"version", "path"}) and reloads whenever it changes; writes
<run>/data/sNNNNNN.bin (record format 2, see engine-rs/src/game.rs) plus .json metadata, written
under a temporary name and renamed so the trainer never sees half a shard. Stops when
<run>/STOP exists.
"""

import argparse
import json
import os
import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gtrs  # noqa: E402
import nets  # noqa: E402
import winpower  # noqa: E402
from runner import Runner  # noqa: E402


def read_latest(run):
    try:
        return json.loads((run / "weights" / "latest.json").read_text())
    except (OSError, ValueError):
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--threads", type=int, default=0)
    ap.add_argument("--slots", type=int, default=2)
    ap.add_argument("--slot-size", type=int, default=4096)
    ap.add_argument("--shard-games", type=int, default=2000)
    ap.add_argument("--full-sims", type=int, default=300)
    ap.add_argument("--fast-sims", type=int, default=50)
    ap.add_argument("--full-prob", type=float, default=0.5)
    ap.add_argument("--mix", default="0.1,0.15,0.75")
    ap.add_argument("--early", type=int, default=6, help="moves per player sampled by visit count")
    ap.add_argument("--c-puct", type=float, default=1.4)
    ap.add_argument("--score-lambda", type=float, default=0.3)
    ap.add_argument("--keep-shards", type=int, default=400)
    args = ap.parse_args()
    winpower.full_speed()
    run = Path(args.run)
    data = run / "data"
    data.mkdir(parents=True, exist_ok=True)
    log = open(run / "selfplay.log", "a", encoding="utf-8")

    def say(msg):
        line = time.strftime("%Y-%m-%d %H:%M:%S ") + msg
        print(line, flush=True)
        log.write(line + "\n")
        log.flush()

    while read_latest(run) is None:
        time.sleep(2)
    latest = read_latest(run)
    model = nets.load(latest["path"])
    shards = sorted(data.glob("s*.bin"))
    index = int(shards[-1].stem[1:]) + 1 if shards else 0
    seed_base = 1_000_000 + index * 10_000
    pool = gtrs.Pool(
        mode="selfplay", threads=args.threads, slots=args.slots, slotSize=args.slot_size, seedBase=seed_base,
        evaluator={"eval": "nn", "net": 0, "sims": 0}, fullSims=args.full_sims, fastSims=args.fast_sims,
        fullProb=args.full_prob, rootNoise=0.3, earlyMovesPerPlayer=args.early,
        mix=[float(x) for x in args.mix.split(",")], recordFormat=2, valueOnly=True, cPuct=args.c_puct,
        scoreLambda=args.score_lambda,
    )
    runner = Runner(pool, {0: model}).start()
    say(f"started at shard {index}, weights v{latest['version']}, seed base {seed_base}, {vars(args)}")
    chunks, games, versions = [], [], []
    t_stat, g_stat, e_stat = time.time(), 0, 0
    version = latest["version"]
    while not (run / "STOP").exists():
        time.sleep(2)
        if not runner.alive():
            runner.join()
            raise SystemExit("runner stopped")
        recs = pool.take_records()
        if len(recs):
            chunks.append(recs)
        rows = pool.take_summaries()
        games += rows
        versions += [version] * len(rows)
        if len(games) >= args.shard_games:
            blob = np.concatenate(chunks) if chunks else np.zeros(0, np.uint8)
            name = f"s{index:06d}"
            tmp = data / (name + ".tmp")
            blob.tofile(tmp)
            meta = {"games": len(games), "samples": len(blob) // pool.record_bytes, "recordBytes": pool.record_bytes,
                    "versions": [min(versions), max(versions)], "time": time.time(),
                    "players": {str(n): sum(1 for g in games if g["players"] == n) for n in (2, 3, 4)},
                    "moves": float(np.mean([g["moves"] for g in games]))}
            (data / (name + ".json")).write_text(json.dumps(meta))
            with open(data / (name + ".games.jsonl"), "w", encoding="utf-8") as f:
                for g in games:
                    f.write(json.dumps(g) + "\n")
            os.replace(tmp, data / (name + ".bin"))
            index += 1
            chunks, games, versions = [], [], []
            old = sorted(data.glob("s*.bin"))[: -args.keep_shards]
            for f in old:
                for ext in (".bin", ".json", ".games.jsonl"):
                    f.with_suffix(ext).unlink(missing_ok=True)
        latest = read_latest(run)
        if latest and latest["version"] != version:
            try:
                runner.set_model(0, nets.load(latest["path"]))
                version = latest["version"]
            except (OSError, RuntimeError, EOFError) as e:
                say(f"could not load v{latest['version']}: {e}")
        now = time.time()
        if now - t_stat >= 60:
            g, e = pool.games_done(), runner.evals
            say(f"v{version} games/min {(g - g_stat) / (now - t_stat) * 60:.0f} evals/s {(e - e_stat) / (now - t_stat):.0f} "
                f"shard {index} step {runner.busy_step / (now - t_stat):.0%}")
            runner.busy_step = 0.0
            t_stat, g_stat, e_stat = now, g, e
    runner.stop = True
    runner.join()
    say("stopped")


if __name__ == "__main__":
    main()
