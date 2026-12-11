"""Throughput benchmark of the GPU self-play pipeline. Prints games/min, evals/s and GPU share.

Usage: python training/bench_rs.py --weights W [--seconds 60] [--threads 16] [--slots 3] [--slot-size 1024]
"""

import argparse
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import gtrs  # noqa: E402
import nets  # noqa: E402
from runner import Runner  # noqa: E402


def gpu_util():
    try:
        out = subprocess.run(
            ["nvidia-smi", "--query-gpu=utilization.gpu,memory.used", "--format=csv,noheader,nounits"],
            capture_output=True,
            text=True,
        ).stdout
        return out.strip()
    except OSError:
        return "?"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--weights", required=True)
    ap.add_argument("--seconds", type=float, default=60)
    ap.add_argument("--threads", type=int, default=0)
    ap.add_argument("--slots", type=int, default=3)
    ap.add_argument("--slot-size", type=int, default=1024)
    ap.add_argument("--blocks", type=int, default=0)
    ap.add_argument("--full", type=int, default=300)
    ap.add_argument("--fast", type=int, default=50)
    args = ap.parse_args()
    model = nets.load(args.weights)
    if args.blocks:
        model = nets.widen(model, args.blocks)
    pool = gtrs.Pool(
        mode="selfplay",
        threads=args.threads,
        slots=args.slots,
        slotSize=args.slot_size,
        seedBase=10_000_000,
        evaluator={"eval": "nn", "net": 0, "sims": 0},
        fullSims=args.full,
        fastSims=args.fast,
        fullProb=0.5,
        mix=[0, 0, 1],
    )
    runner = Runner(pool, {0: model}).start()
    t0 = time.time()
    last = (t0, 0, 0)
    while time.time() - t0 < args.seconds:
        time.sleep(5)
        now, g, e = time.time(), pool.games_done(), runner.evals
        pool.take_records()
        pool.take_summaries()
        dt = now - last[0]
        print(
            f"{now - t0:5.0f}s games/min {(g - last[1]) / dt * 60:7.0f} evals/s {(e - last[2]) / dt:9.0f} "
            f"wait-gpu {runner.busy_wait / (now - t0):.0%} step {runner.busy_step / (now - t0):.0%} nvidia-smi {gpu_util()}",
            flush=True,
        )
        last = (now, g, e)
    runner.stop = True
    runner.join()


if __name__ == "__main__":
    main()
