"""Run the strategy-extraction experiments end to end (see 分析任务-给ClaudeCode.md).

Usage: python run_analysis.py [--quick] [--champion runs/v2/weights/champion.json]
--quick plays about a tenth of the games and writes to analysis/quick/ so the pipeline can be
checked before the full run. Raw results land in analysis/ as JSONL; analyze_report.py then
writes analysis/结果汇总.md with every table the strategy notes are built from.
"""

import argparse
import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

from loop import read_jsonl

ROOT = Path(__file__).resolve().parent
ENGINE = ROOT.parent / "packages" / "engine"
TOOLS = ENGINE / "dist-tools" / "tools"
RULES = [
    "none", "no-reserve", "no-blind-reserve", "no-double", "tier1-cap-5", "tier1-cap-7",
    "no-early-t3", "always-buy", "token-hoard-cap-8",
]
POOLS = ["strong", "casual"]


def run(cmd, cwd=None):
    print("$", " ".join(str(c) for c in cmd), flush=True)
    started = time.time()
    subprocess.run([str(c) for c in cmd], cwd=cwd, check=True)
    return time.time() - started


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--quick", action="store_true")
    ap.add_argument("--champion", default=str(ROOT / "runs" / "v2" / "weights" / "champion.json"))
    ap.add_argument("--ablate-games", type=int, help="games per rule and pool (default 400, quick 40)")
    ap.add_argument("--decision-games", type=int, help="games per pool (default 1000, quick 100)")
    ap.add_argument("--probe-prob", type=float, default=0.15)
    ap.add_argument("--label", help="champion name for the report; skips the runs/v2 champion check")
    ap.add_argument("--out", help="output directory (default analysis/ or analysis/quick/)")
    args = ap.parse_args()
    ablate_games = args.ablate_games or (40 if args.quick else 400)
    decision_games = args.decision_games or (100 if args.quick else 1000)
    out = Path(args.out) if args.out else ROOT / "analysis" / ("quick" if args.quick else "")
    out.mkdir(parents=True, exist_ok=True)

    if args.label:
        label = args.label
    else:
        champions = read_jsonl(ROOT / "runs" / "v2" / "champions.jsonl")
        champion_iter = next(c["iter"] for c in reversed(champions) if c["promoted"])
        champion_file = ROOT / "runs" / "v2" / "weights" / f"it{champion_iter:03d}.json"
        if Path(args.champion).read_bytes() != champion_file.read_bytes():
            sys.exit(f"{args.champion} is not the latest promoted network (it{champion_iter:03d})")
        label = f"v2/it{champion_iter:03d}"
    print(f"champion: {label}", flush=True)

    node = shutil.which("node")
    npx = shutil.which("npx")
    timing = {"champion": label, "ablateGamesPerRule": ablate_games, "decisionGames": decision_games}
    started = time.time()
    run([npx, "tsc", "-p", "tsconfig.tools.json"], cwd=ENGINE)
    for pool in POOLS:
        timing[f"ablate-{pool}"] = run(
            [node, TOOLS / "ablate.js", pool, ablate_games, out / f"ablate-{pool}.jsonl", args.champion, *RULES]
        )
    for pool in POOLS:
        timing[f"decisions-{pool}"] = run(
            [node, TOOLS / "decisions.js", pool, decision_games, out / f"decisions-{pool}", args.champion, 400, args.probe_prob]
        )
    (out / "timing.json").write_text(json.dumps(timing, indent=2), encoding="utf-8")
    timing["report"] = run([sys.executable, ROOT / "analyze_report.py", "--dir", out])
    timing["total"] = time.time() - started
    (out / "timing.json").write_text(json.dumps(timing, indent=2), encoding="utf-8")
    print(json.dumps(timing, indent=2))


if __name__ == "__main__":
    main()
