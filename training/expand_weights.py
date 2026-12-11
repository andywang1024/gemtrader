"""Grow a trained network to a larger feature encoding / action space without changing what it does.

New input columns get zero weights (the old network ignores the new features) and new policy
outputs get zero weights and bias (uniform logits among the new actions), so on every position
the old network knew, the expanded one plays and evaluates exactly the same. Training then
continues from there instead of from scratch.

Usage: python expand_weights.py IN.json OUT.json --input-size 710 --actions 96
"""

import argparse
import base64
import json
from pathlib import Path

import numpy as np


def dec(payload, name, shape):
    dtype = "<f2" if payload.get("dtype") == "f16" else "<f4"
    return np.frombuffer(base64.b64decode(payload["tensors"][name]), dtype=dtype).astype(np.float32).reshape(shape)


def enc(array):
    return base64.b64encode(np.ascontiguousarray(array, dtype="<f4").tobytes()).decode()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("dst")
    ap.add_argument("--input-size", type=int, required=True)
    ap.add_argument("--actions", type=int, required=True)
    args = ap.parse_args()

    payload = json.loads(Path(args.src).read_text())
    old_in = payload["inputSize"]
    hidden = payload["hidden"]
    first = dec(payload, "l0.w", (old_in, hidden[0]))
    policy_w = dec(payload, "policy.w", (hidden[-1], -1))
    old_actions = policy_w.shape[1]
    assert args.input_size >= old_in and args.actions >= old_actions, "can only grow a network"

    tensors = {}
    for name in payload["tensors"]:
        if name == "l0.w":
            grown = np.zeros((args.input_size, hidden[0]), np.float32)
            grown[:old_in] = first
            tensors[name] = enc(grown)
        elif name == "policy.w":
            grown = np.zeros((hidden[-1], args.actions), np.float32)
            grown[:, :old_actions] = policy_w
            tensors[name] = enc(grown)
        elif name == "policy.b":
            grown = np.zeros(args.actions, np.float32)
            grown[:old_actions] = dec(payload, name, (old_actions,))
            tensors[name] = enc(grown)
        else:
            tensors[name] = enc(dec(payload, name, (-1,)))

    out = {"format": payload["format"], "inputSize": args.input_size, "hidden": hidden, "tensors": tensors}
    Path(args.dst).write_text(json.dumps(out))
    print(f"{args.src}: input {old_in} -> {args.input_size}, actions {old_actions} -> {args.actions} -> {args.dst}")


if __name__ == "__main__":
    main()
