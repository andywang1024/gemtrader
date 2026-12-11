"""Unattended GPU training run: trainer + self-play as child processes, milestone evaluations,
a progress file in plain language. Resumable: start it again with the same --run.

  python training/run2.py --run <runs>/r1 --init training/runs/v4/weights/it009.json --hours 72

Stop: create <run>/STOP (both children finish their current step and exit), or run stop2.ps1.
Children: train2.py (GPU) and selfplay2.py (CPU + GPU inference). Every --eval-minutes the newest
snapshot plays --eval-games 4-player games (1 seat vs 3) against fixed anchors.
"""

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import winpower  # noqa: E402


def tail(path, n=1):
    try:
        return path.read_text(encoding="utf-8").splitlines()[-n:]
    except OSError:
        return []


def write_progress(run, started):
    data = run / "data"
    metas = [json.loads(f.read_text()) for f in sorted(data.glob("s*.json"))]
    total_games = 0
    state = run / "games_total.json"
    counted = json.loads(state.read_text()) if state.exists() else {}
    for f in sorted(data.glob("s*.json")):
        if f.name not in counted:
            counted[f.name] = json.loads(f.read_text())["games"]
    state.write_text(json.dumps(counted))
    total_games = sum(counted.values())
    lines = [
        "# GemTrader GPU training progress",
        "",
        f"- Updated: {time.strftime('%Y-%m-%d %H:%M')}, running for {(time.time() - started) / 3600:.1f} h (this start)",
        f"- Self-play games so far: {total_games:,} (shards on disk: {len(metas)})",
    ]
    sp = tail(run / "selfplay.log")
    if sp:
        lines.append(f"- Self-play: `{sp[0]}`")
    tr = tail(run / "train.log")
    if tr:
        lines.append(f"- Trainer: `{tr[0]}`")
    evals = [json.loads(x) for x in tail(run / "evals.jsonl", 60) if x.strip()]
    if evals:
        lines += ["", "## Evaluations (4-player, new AI in 1 seat vs 3 anchors; even = 25%)", "",
                  "| version | anchor | games | win share | +- | score margin |", "|---|---|---|---|---|---|"]
        for e in evals:
            lines.append(f"| v{e['version']} | {Path(e['anchor'].split('@')[0]).name} {'@'.join(e['anchor'].split('@')[1:]) or '-'} | {e['games']} | {e['share']:.1%} | {e['ci']:.1%} | {e['margin']:+.2f} |")
    (run / "progress.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--init", default=str(HERE / "runs" / "v4" / "weights" / "it009.json"))
    ap.add_argument("--hours", type=float, default=72)
    ap.add_argument("--eval-minutes", type=float, default=45)
    ap.add_argument("--eval-games", type=int, default=2000)
    it009 = str(HERE / "runs" / "v4" / "weights" / "it009.json")
    ap.add_argument("--anchors", default=f"{it009}@1.4,{it009}@0.4", help="comma list of path[@c_puct] or heuristic")
    ap.add_argument("--eval-args", default="", help="extra arena2.py args for the candidate, e.g. --a-c 0.5")
    ap.add_argument("--train-args", default="")
    ap.add_argument("--selfplay-args", default="")
    args = ap.parse_args()
    winpower.full_speed()
    winpower.keep_awake()
    run = Path(args.run)
    run.mkdir(parents=True, exist_ok=True)
    (run / "STOP").unlink(missing_ok=True)
    py = sys.executable
    log = open(run / "run.log", "a", encoding="utf-8")

    def say(msg):
        line = time.strftime("%Y-%m-%d %H:%M:%S ") + msg
        print(line, flush=True)
        log.write(line + "\n")
        log.flush()

    def spawn(name, cmd):
        out = open(run / f"{name}.out", "a", encoding="utf-8")
        say(f"start {name}: {' '.join(cmd)}")
        return subprocess.Popen(cmd, stdout=out, stderr=subprocess.STDOUT, cwd=str(HERE))

    train_cmd = [py, str(HERE / "train2.py"), "--run", str(run), "--init", args.init, *args.train_args.split()]
    self_cmd = [py, str(HERE / "selfplay2.py"), "--run", str(run), *args.selfplay_args.split()]
    children = {"train": spawn("train", train_cmd)}
    while not (run / "weights" / "latest.json").exists():
        if children["train"].poll() is not None:
            raise SystemExit("trainer exited before publishing weights; see train.out")
        time.sleep(2)
    children["selfplay"] = spawn("selfplay", self_cmd)
    cmds = {"train": train_cmd, "selfplay": self_cmd}
    restarts = {"train": 0, "selfplay": 0}
    started = time.time()
    last_eval = time.time()
    evals_file = run / "evals.jsonl"
    done_evals = {(e["version"], e["anchor"]) for e in map(json.loads, evals_file.read_text().splitlines())} if evals_file.exists() else set()
    while True:
        time.sleep(30)
        try:
            write_progress(run, started)
        except (OSError, ValueError) as e:
            say(f"progress file: {e}")
        if time.time() - started > args.hours * 3600 and not (run / "STOP").exists():
            say("time is up, stopping")
            (run / "STOP").write_text("time")
        if (run / "STOP").exists():
            for p in children.values():
                try:
                    p.wait(timeout=600)
                except subprocess.TimeoutExpired:
                    p.kill()
            say("all stopped")
            return
        for name, p in children.items():
            if p.poll() is not None:
                restarts[name] += 1
                say(f"{name} exited with {p.returncode}; restart {restarts[name]}")
                if restarts[name] > 20:
                    (run / "STOP").write_text(f"{name} keeps crashing")
                    continue
                time.sleep(10)
                children[name] = spawn(name, cmds[name])
        if time.time() - last_eval >= args.eval_minutes * 60:
            last_eval = time.time()
            snaps = json.loads((run / "weights" / "snapshots.json").read_text())
            version = snaps[-1]
            for anchor in args.anchors.split(","):
                if (version, anchor) in done_evals:
                    continue
                # path[@c_puct[@score_lambda]]
                path, *opts = anchor.split("@")
                c = opts[0] if opts else ""
                lam = opts[1] if len(opts) > 1 else ""
                cmd = [py, str(HERE / "arena2.py"), "--a", str(run / "weights" / f"v{version:05d}.pt"), "--b", path,
                       *(["--b-c", c] if c else []), *(["--b-lambda", lam] if lam else []),
                       "--games", str(args.eval_games), "--seed-base", "500000", "--threads", "6", *args.eval_args.split()]
                t0 = time.time()
                r = subprocess.run(cmd, capture_output=True, text=True, cwd=str(HERE))
                try:
                    res = json.loads(r.stdout.strip().splitlines()[-1])
                except (ValueError, IndexError):
                    say(f"eval failed: {r.stderr[-500:]}")
                    continue
                res.update({"version": version, "anchor": anchor, "time": time.time(), "seconds": time.time() - t0})
                with open(evals_file, "a", encoding="utf-8") as f:
                    f.write(json.dumps(res) + "\n")
                done_evals.add((version, anchor))
                say(f"eval v{version} vs {Path(path).name}@{c or 'default'}: share {res['share']:.3f} +- {res['ci']:.3f}, "
                    f"margin {res['margin']:+.2f}")


if __name__ == "__main__":
    try:
        main()
    except BaseException:
        import traceback

        crash = Path(sys.argv[sys.argv.index("--run") + 1]) / "run.log"
        with open(crash, "a", encoding="utf-8") as f:
            f.write(time.strftime("%Y-%m-%d %H:%M:%S ") + "run2 crashed:\n" + traceback.format_exc())
        raise
