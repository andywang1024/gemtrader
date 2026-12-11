"""Continuous trainer for the GPU pipeline: trains on a sliding window of self-play shards and
publishes a new weights version whenever enough new data has arrived.

  python training/train2.py --run <runs>/r1 --init training/runs/v4/weights/it009.json --blocks 2

Targets (record format 2):
  policy  visit shares, only for full-search samples (flag bit 0)
  value   (1 - qmix) * final win share + qmix * root search value, softmax CE over seats in play
  score   final (points - table mean) / 10 per seat, MSE
Each new sample is trained on about --reuse times on average.
"""

import argparse
import json
import math
import os
import sys
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

sys.path.insert(0, str(Path(__file__).resolve().parent))
import nets  # noqa: E402
import winpower  # noqa: E402

FS, NA, S = nets.FEATURES, nets.ACTIONS, nets.SEATS
P0, Z0 = FS, FS + NA * 2
Q0, M0 = Z0 + S * 4, Z0 + S * 8
FLAG, NPL = M0 + S * 4, M0 + S * 4 + 1
RECORD = NPL + 1


class Window:
    """Ring buffer of raw records on the GPU."""

    def __init__(self, capacity, device):
        self.buf = torch.zeros((capacity, RECORD), dtype=torch.uint8, device=device)
        self.cap = capacity
        self.head = 0
        self.size = 0

    def add(self, rows):
        rows = torch.from_numpy(rows).to(self.buf.device)
        n = len(rows)
        if n >= self.cap:
            rows, n = rows[-self.cap :], self.cap
        end = self.head + n
        if end <= self.cap:
            self.buf[self.head : end] = rows
        else:
            k = self.cap - self.head
            self.buf[self.head :] = rows[:k]
            self.buf[: n - k] = rows[k:]
        self.head = end % self.cap
        self.size = min(self.cap, self.size + n)

    def sample(self, batch):
        return self.buf[torch.randint(self.size, (batch,), device=self.buf.device)]


def unpack(raw):
    x = raw[:, :FS].float() * (1.0 / 255)
    pol = raw[:, P0:Z0].contiguous().view(torch.int16).int() & 0xFFFF
    pol = pol.float()
    pol = pol / pol.sum(1, keepdim=True).clamp_min(1)
    z = raw[:, Z0:Q0].contiguous().view(torch.float32)
    q = raw[:, Q0:M0].contiguous().view(torch.float32)
    m = raw[:, M0:FLAG].contiguous().view(torch.float32)
    has_policy = (raw[:, FLAG] & 1).bool()
    present = raw[:, nets.PRESENT_COLS] > 0
    return x, pol, z, q, m, has_policy, present


def losses(model, raw, qmix):
    x, pol, z, q, m, has_policy, present = unpack(raw)
    out = model(x).float()
    logits, vlog, score = out[:, :NA], out[:, NA : NA + S], out[:, NA + S :]
    lp_all = -(pol * F.log_softmax(logits, 1)).sum(1)
    n_pol = has_policy.sum().clamp_min(1)
    lp = (lp_all * has_policy).sum() / n_pol
    qn = (q * present).clamp_min(0)
    qn = qn / qn.sum(1, keepdim=True).clamp_min(1e-6)
    target = (1 - qmix) * z + qmix * qn
    vlog = vlog.masked_fill(~present, -1e9)
    lv = -(target * F.log_softmax(vlog, 1)).sum(1).mean()
    lv_z = -(z * F.log_softmax(vlog, 1)).sum(1).mean()
    ls = (((score - m) ** 2) * present).sum(1).mean()
    # Policy KL to the target (entropy removed) is easier to read than the raw cross-entropy.
    ent = -(pol * pol.clamp_min(1e-12).log()).sum(1)
    kl = ((lp_all - ent) * has_policy).sum() / n_pol
    return lp, lv, ls, {"policy_kl": kl.item(), "value_ce_z": lv_z.item(), "score_mse": ls.item()}


def publish(run, model, version, snapshot):
    wdir = run / "weights"
    path = wdir / f"v{version:05d}.pt"
    nets.save(model, path, {"version": version})
    tmp = wdir / "latest.tmp"
    tmp.write_text(json.dumps({"version": version, "path": str(path), "time": time.time()}))
    os.replace(tmp, wdir / "latest.json")
    if not snapshot:
        old = wdir / f"v{version - 3:05d}.pt"
        meta = wdir / "snapshots.json"
        keep = set(json.loads(meta.read_text())) if meta.exists() else set()
        if version - 3 >= 0 and (version - 3) not in keep:
            old.unlink(missing_ok=True)
    else:
        meta = wdir / "snapshots.json"
        keep = json.loads(meta.read_text()) if meta.exists() else []
        keep.append(version)
        meta.write_text(json.dumps(keep))
    return path


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--init")
    ap.add_argument("--blocks", type=int, default=2)
    ap.add_argument("--window", type=int, default=2_000_000, help="samples kept in the training window")
    ap.add_argument("--reuse", type=float, default=6.0)
    ap.add_argument("--batch", type=int, default=2048)
    ap.add_argument("--lr", type=float, default=3e-4)
    ap.add_argument("--wd", type=float, default=1e-4)
    ap.add_argument("--qmix", type=float, default=0.5)
    ap.add_argument("--score-w", type=float, default=0.25)
    ap.add_argument("--value-w", type=float, default=1.0)
    ap.add_argument("--min-new", type=int, default=200_000, help="new samples per weights version")
    ap.add_argument("--snapshot-every", type=int, default=10)
    args = ap.parse_args()
    winpower.full_speed()
    run = Path(args.run)
    (run / "weights").mkdir(parents=True, exist_ok=True)
    data = run / "data"
    data.mkdir(parents=True, exist_ok=True)
    device = "cuda"
    log = open(run / "train.log", "a", encoding="utf-8")
    metrics = open(run / "train.jsonl", "a", encoding="utf-8")

    def say(msg):
        line = time.strftime("%Y-%m-%d %H:%M:%S ") + msg
        print(line, flush=True)
        log.write(line + "\n")
        log.flush()

    latest = run / "weights" / "latest.json"
    if latest.exists():
        info = json.loads(latest.read_text())
        model = nets.load(info["path"], device)
        version = info["version"]
        opt_file = run / "weights" / "opt.pt"
        opt_state = torch.load(opt_file, map_location=device, weights_only=False).get("opt") if opt_file.exists() else None
    else:
        model = nets.load(args.init)
        if args.blocks:
            model = nets.widen(model, args.blocks)
        model = model.to(device)
        version = 0
        opt_state = None
        publish(run, model, 0, True)
        say(f"version 0 from {args.init} with {args.blocks} extra blocks")
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=args.wd)
    if opt_state:
        try:
            opt.load_state_dict(opt_state)
        except ValueError:
            pass
    for g in opt.param_groups:
        g["lr"] = args.lr
    window = Window(args.window, device)
    seen = set()
    new_samples = 0
    val = None
    first = True
    say(f"trainer ready at v{version}: {vars(args)}")

    while not (run / "STOP").exists():
        added = 0
        for f in sorted(data.glob("s*.bin")):
            if f.name in seen:
                continue
            seen.add(f.name)
            raw = np.fromfile(f, np.uint8)
            if len(raw) % RECORD:
                say(f"skipping {f.name}: size {len(raw)} is not a multiple of {RECORD}")
                continue
            rows = raw.reshape(-1, RECORD)
            # Hold out a slice of every 10th shard for validation.
            if int(f.stem[1:]) % 10 == 0:
                k = min(20_000, len(rows) // 10)
                val = torch.from_numpy(rows[:k].copy()).to(device)
                rows = rows[k:]
            window.add(rows)
            added += len(rows)
        # Shards already on disk when the trainer (re)starts fill the window but are not "new".
        new_samples += 0 if first else added
        first = False
        if new_samples < args.min_new or window.size < args.min_new:
            time.sleep(3)
            continue
        steps = max(1, int(args.reuse * new_samples / args.batch))
        t0 = time.time()
        model.train()
        for step in range(steps):
            raw = window.sample(args.batch)
            with torch.autocast("cuda", dtype=torch.bfloat16):
                lp, lv, ls, _ = losses(model, raw, args.qmix)
                loss = lp + args.value_w * lv + args.score_w * ls
            opt.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 5.0)
            opt.step()
        dt = time.time() - t0
        version += 1
        model.eval()
        info = {}
        if val is not None:
            with torch.no_grad():
                _, _, _, info = losses(model, val, args.qmix)
        nets.save(model, run / "weights" / "opt.pt", {"opt": opt.state_dict(), "version": version})
        publish(run, model, version, version % args.snapshot_every == 0)
        rec = {"version": version, "time": time.time(), "steps": steps, "seconds": dt, "new": new_samples,
               "window": window.size, "shards": len(seen), **info}
        metrics.write(json.dumps(rec) + "\n")
        metrics.flush()
        say(f"v{version} {steps} steps in {dt:.0f}s, new {new_samples}, window {window.size}, "
            + " ".join(f"{k} {v:.4f}" for k, v in info.items()))
        new_samples = 0
    say("stopped")


if __name__ == "__main__":
    main()
