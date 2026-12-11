"""Parity test: PyTorch forward (training/train.py) vs TS bot inference (net.ts / netEvaluator).

Usage (from gemtrader/):
  training/.venv/Scripts/python training/parity/parity_test.py [--weights W] [--data D] [--dump ts_dump.json]
Without --dump it runs parity_dump.mjs with node first. Exit code 1 on any FAIL.

What is gated:
  - policy probabilities and value win-shares (what MCTS actually consumes): |TS - PyTorch| <= --tol (1e-5)
  - raw logits: |TS - PyTorch| <= --logit-tol (1e-4). Both sides are float32 dot products over
    256-708 terms accumulated in different orders; PyTorch float32 itself differs from a float64
    forward pass by ~3e-5, so 1e-5 on raw logits is below float32 resolution. The script prints
    that float32-vs-float64 gap so the tolerance can be judged from real numbers.
A semantic bug (wrong transpose, wrong seat slot, missing bias) shows up as differences of 1e-1 or more.
"""

import argparse
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import torch

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import train  # noqa: E402  (the exact Net / load_init / feature constants used in training)

SEATS = 4
ACTIONS = 90


def softmax(z):
    z = np.asarray(z, np.float64)
    e = np.exp(z - z.max(1, keepdims=True))
    return e / e.sum(1, keepdims=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--weights", default=str(HERE.parent / "runs" / "main" / "weights" / "latest.json"))
    ap.add_argument("--data", default=None, help="self-play data dir with meta.json (default: newest finished)")
    ap.add_argument("--dump", default=None)
    ap.add_argument("--tol", type=float, default=1e-5)
    ap.add_argument("--logit-tol", type=float, default=1e-4)
    args = ap.parse_args()

    dump_path = args.dump
    if dump_path is None:
        data_root = HERE.parent / "runs" / "main" / "data"
        data = args.data or str(sorted(p.parent for p in data_root.glob("*/meta.json"))[-1])
        dump_path = str(HERE / "ts_dump.json")
        subprocess.run(["node", str(HERE / "parity_dump.mjs"), args.weights, data, dump_path], check=True)
    dump = json.loads(Path(dump_path).read_text())

    payload = json.loads(Path(args.weights).read_text())
    if payload["hidden"] != train.HIDDEN:
        raise SystemExit(f"hidden {payload['hidden']} != train.HIDDEN {train.HIDDEN}")
    model = train.Net(payload["inputSize"], ACTIONS, SEATS)
    train.load_init(model, args.weights)
    model.eval()
    exact = train.Net(payload["inputSize"], ACTIONS, SEATS).double()
    train.load_init(exact, args.weights)
    exact.eval()
    present_cols = [train.GLOBAL_FEATURES + k * train.SEAT_FEATURES for k in range(SEATS)]

    def masked_value(x, vlogits):
        present = x[:, present_cols] > 0
        return torch.softmax(vlogits.masked_fill(~present, -1e9), 1)

    results = []

    def check(name, py, ts, tol):
        diff = np.abs(np.asarray(py, np.float64) - np.asarray(ts, np.float64))
        results.append((name, float(diff.max()), float(diff.mean()), tol))

    with torch.no_grad():
        recs = dump["records"]
        x = torch.tensor(np.array([r["bytes"] for r in recs], np.uint8)).float() / 255.0  # as in train.py losses()
        logits, vlog = model(x)
        f64_gap = float((logits.double() - exact(x.double())[0]).abs().max())
        ts_logits = [r["logits"] for r in recs]
        check("records: policy logits", logits.numpy(), ts_logits, args.logit_tol)
        check("records: value logits", vlog.numpy(), [r["value"] for r in recs], args.logit_tol)
        check("records: policy probabilities", softmax(logits.numpy()), softmax(ts_logits), args.tol)
        check("records: value win-share (masked softmax)", masked_value(x, vlog).numpy(),
              masked_value(x, torch.tensor(np.array([r["value"] for r in recs], np.float32))).numpy(), args.tol)

        sts = dump["states"]
        x = torch.tensor(np.array([s["x"] for s in sts], np.float32))
        logits, vlog = model(x)
        check("live: policy logits", logits.numpy(), [s["logits"] for s in sts], args.logit_tol)
        check("live: value logits", vlog.numpy(), [s["value"] for s in sts], args.logit_tol)
        check("live: policy probabilities", softmax(logits.numpy()), softmax([s["logits"] for s in sts]), args.tol)
        probs = masked_value(x, vlog).numpy()
        py_seat = np.zeros((len(sts), SEATS))
        ts_seat = np.zeros((len(sts), SEATS))
        for i, s in enumerate(sts):
            for k in range(s["n"]):
                py_seat[i, s["order"][k]] = probs[i, k]
            ts_seat[i, : s["n"]] = s["seatValues"]
        check("live: netEvaluator win-share per absolute seat", py_seat, ts_seat, args.tol)
        argmax_agree = float((logits.numpy().argmax(1) == np.array([s["logits"] for s in sts]).argmax(1)).mean())

        xq = torch.round(x * 255) / 255
        quant = float(np.abs(masked_value(xq, model(xq)[1]).numpy() - probs).max())

    print(f"weights {args.weights}")
    print(f"{len(dump['records'])} training records, {len(dump['states'])} live states "
          f"({sum(s['n'] > 2 for s in dump['states'])} with 3-4 players, some with a dropped seat)")
    ok = True
    for name, mx, mean, tol in results:
        passed = mx <= tol
        ok &= passed
        print(f"[{'PASS' if passed else 'FAIL'}] {name}: max abs diff {mx:.3e}, mean {mean:.3e} (tol {tol:g})")
    print(f"[info] PyTorch float32 vs float64 on the same logits: max {f64_gap:.3e} (float32 noise floor)")
    print(f"[info] live-state policy argmax agreement: {argmax_agree:.0%}")
    print(f"[info] inputs quantized to u8 (training) vs float (inference): max win-share diff {quant:.3e}")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
