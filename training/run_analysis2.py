"""Strategy-extraction experiments (分析任务-给ClaudeCode.md) on the Rust engine with GPU inference.

Writes the same files as run_analysis.py (tools/ablate.ts and tools/decisions.ts on the TS
engine), so analyze_report.py turns them into analysis tables unchanged, but plays every game
in the batched Rust engine and evaluates all probe positions in one GPU batch. Opponent pools,
seats, simulation counts and ablation rules are those of the TS tools; c_puct is the game's 0.4.

  python training/run_analysis2.py --champion <runs>/anchors/r1-v1000.pt --label r1/v1000 --out analysis/r1-v1000
"""

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import torch

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import gtrs  # noqa: E402
import nets  # noqa: E402
from runner import Runner  # noqa: E402

RULES = ["none", "no-reserve", "no-blind-reserve", "no-double", "tier1-cap-5", "tier1-cap-7", "no-early-t3",
         "always-buy", "token-hoard-cap-8"]
POOLS = ["strong", "casual"]


def take_text(pool, which):
    L = gtrs.lib()
    import ctypes

    L.gt_text_len.restype = ctypes.c_uint64
    L.gt_text_len.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
    L.gt_take_text.restype = ctypes.c_uint64
    L.gt_take_text.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_void_p, ctypes.c_uint64]
    n = L.gt_text_len(pool.ptr, which)
    if not n:
        return []
    buf = ctypes.create_string_buffer(int(n) + 1)
    got = L.gt_take_text(pool.ptr, which, buf, n + 1)
    return [json.loads(x) for x in buf.raw[:got].decode().splitlines() if x]


def probe_feats(pool):
    import ctypes

    L = gtrs.lib()
    L.gt_probe_feats_len.restype = ctypes.c_uint64
    L.gt_probe_feats_len.argtypes = [ctypes.c_void_p]
    L.gt_copy_probe_feats.restype = ctypes.c_uint64
    L.gt_copy_probe_feats.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint64]
    n = L.gt_probe_feats_len(pool.ptr)
    buf = np.empty(n, np.uint8)
    L.gt_copy_probe_feats(pool.ptr, buf.ctypes.data, n)
    return buf.reshape(-1, nets.FEATURES)


def bots(champion_sims, rule=None):
    tested = {"eval": "nn", "net": 0, "sims": champion_sims, **({"rule": rule} if rule else {})}
    return [tested, {"eval": "nn", "net": 0, "sims": 200}, {"eval": "greedy", "sims": 0}, {"eval": "heuristic", "sims": 200}]


def play(model, games, **cfg):
    size = min(2048, max(64, games // 2))
    pool = gtrs.Pool(mode="arena", slots=2 if games > size else 1, slotSize=size, totalGames=games, players=4,
                     layout="pool", recordFormat=2, scoreLambda=0.0, **cfg)
    Runner(pool, {0: model}).start().join()
    return pool


def values_mover(model, feats):
    """Win share of the mover (seat slot 0) for each feature row, as netEvaluator computes it."""
    out = []
    with torch.no_grad():
        for i in range(0, len(feats), 8192):
            x = torch.from_numpy(feats[i : i + 8192]).cuda().float() / 255
            v = model(x)[:, nets.ACTIONS : nets.ACTIONS + nets.SEATS]
            present = x[:, nets.PRESENT_COLS] > 0
            v = v.masked_fill(~present, -1e9)
            out.append(torch.softmax(v, 1)[:, 0].cpu().numpy())
    return np.concatenate(out) if out else np.zeros(0)


def probe_rows(probes, values):
    rows = []
    for p in probes:
        labels = p["labels"]
        vals = {lab: float(values[p["start"] + i]) for i, lab in enumerate(labels)}
        base = vals["base"]
        d = {k: v - base for k, v in vals.items() if k != "base"}

        def mean(keys):
            got = [d[k] for k in keys if k in d]
            return sum(got) / len(got) if got else None

        rows.append({"pool": p["pool"], "game": p["game"], "round": p["round"], "points": p["points"], "base": base,
                     "bonus": [d.get(f"bonus{c}") for c in range(5)], "gold": d.get("gold"),
                     "gem": mean([f"gem{c}" for c in range(5)]), "point": d.get("point"),
                     "noble": mean([f"noble{c}" for c in range(5)])})
    return rows


def write_jsonl(path, rows):
    with open(path, "w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--champion", required=True)
    ap.add_argument("--label", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--ablate-games", type=int, default=2000)
    ap.add_argument("--decision-games", type=int, default=2000)
    ap.add_argument("--decision-sims", type=int, default=400)
    ap.add_argument("--probe-prob", type=float, default=0.15)
    args = ap.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    model = nets.load(args.champion).cuda().eval()
    timing = {"champion": args.label, "engine": "engine-rs + GPU", "ablateGamesPerRule": args.ablate_games,
              "decisionGames": args.decision_games}
    started = time.time()
    for pool_name in POOLS:
        t0 = time.time()
        rows = []
        for rule in RULES:
            pool = play(model, args.ablate_games, bots=bots(200, rule), pool=pool_name)
            for g in pool.take_summaries():
                seat = g["seatBot"].index(0)
                rows.append({"pool": pool_name, "rule": rule, "game": g["game"], "seat": seat,
                             "share": g["shares"][0], "points": g["points"][seat], "cards": g["cards"][seat],
                             "turns": g["turns0"], "winnerPoints": max(g["points"])})
            pool.close()
            share = np.mean([r["share"] for r in rows if r["rule"] == rule])
            print(f"ablate {pool_name} {rule}: {share:.1%}", flush=True)
        write_jsonl(out / f"ablate-{pool_name}.jsonl", rows)
        timing[f"ablate-{pool_name}"] = time.time() - t0
    for pool_name in POOLS:
        t0 = time.time()
        pool = play(model, args.decision_games, bots=bots(args.decision_sims), pool=pool_name, logDecisions=True,
                    probeProb=args.probe_prob)
        games = [{"pool": pool_name, "game": g["game"], "seat": g["seatBot"].index(0), "share": g["shares"][0],
                  "points": g["points"][g["seatBot"].index(0)], "rounds": g["rounds"]} for g in pool.take_summaries()]
        decisions = take_text(pool, 1)
        probes = take_text(pool, 2)
        values = values_mover(model, probe_feats(pool))
        pool.close()
        prefix = out / f"decisions-{pool_name}"
        write_jsonl(Path(f"{prefix}.decisions.jsonl"), decisions)
        write_jsonl(Path(f"{prefix}.probes.jsonl"), probe_rows(probes, values))
        write_jsonl(Path(f"{prefix}.games.jsonl"), games)
        share = np.mean([g["share"] for g in games])
        print(f"decisions {pool_name}: {len(games)} games, {len(decisions)} decisions, {len(probes)} probes, "
              f"champion share {share:.1%}", flush=True)
        timing[f"decisions-{pool_name}"] = time.time() - t0
    (out / "timing.json").write_text(json.dumps(timing, indent=2), encoding="utf-8")
    t0 = time.time()
    subprocess.run([sys.executable, str(HERE / "analyze_report.py"), "--dir", str(out)], check=True)
    timing["report"] = time.time() - t0
    timing["total"] = time.time() - started
    (out / "timing.json").write_text(json.dumps(timing, indent=2), encoding="utf-8")
    print(json.dumps(timing, indent=2))


if __name__ == "__main__":
    main()
