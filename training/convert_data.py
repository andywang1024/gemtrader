"""Re-encode self-play records for a larger feature encoding / action space by zero padding.

New features were all 0 in those positions (no return phase existed) and new actions were never
legal, so padding with zeros gives exactly the records the new encoder would have written.

Usage: python convert_data.py SRC_DATA_DIR DST_DATA_DIR --feature-size 710 --actions 96
"""

import argparse
import json
import shutil
from pathlib import Path

import numpy as np


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("dst")
    ap.add_argument("--feature-size", type=int, required=True)
    ap.add_argument("--actions", type=int, required=True)
    args = ap.parse_args()

    src, dst = Path(args.src), Path(args.dst)
    meta = json.loads((src / "meta.json").read_text())
    fs, na, seats = meta["featureSize"], meta["actions"], meta["seats"]
    assert args.feature_size >= fs and args.actions >= na
    new_bytes = args.feature_size + args.actions * 2 + seats * 4
    dst.mkdir(parents=True, exist_ok=True)
    for f in sorted(src.glob("*.bin")):
        old = np.fromfile(f, dtype=np.uint8).reshape(-1, meta["recordBytes"])
        new = np.zeros((len(old), new_bytes), np.uint8)
        new[:, :fs] = old[:, :fs]
        new[:, args.feature_size : args.feature_size + na * 2] = old[:, fs : fs + na * 2]
        new[:, args.feature_size + args.actions * 2 :] = old[:, fs + na * 2 :]
        new.tofile(dst / f.name)
    for f in src.glob("*.jsonl"):
        shutil.copy(f, dst / f.name)
    # meta.json last: the training loop treats a directory with meta.json as complete.
    new_meta = {"featureSize": args.feature_size, "actions": args.actions, "seats": seats, "recordBytes": new_bytes}
    (dst / "meta.json").write_text(json.dumps(new_meta, separators=(",", ":")))
    print(f"{src} -> {dst}: {fs}/{na} -> {args.feature_size}/{args.actions}")


if __name__ == "__main__":
    main()
