"""Train the GemTrader policy/value MLP on self-play records and export weights for the TS bot.

Usage: python train.py --data DIR [DIR ...] --out weights.json [--init weights.json] [--epochs 2] [--hidden 256,256,256]
"""

import argparse
import base64
import json
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

# Seat slot k is "present" when this feature (seat block offset + 0) is set; see features.ts.
GLOBAL_FEATURES = 18
SEAT_FEATURES = 16


def load_records(dirs):
    meta = None
    parts = []
    for d in dirs:
        d = Path(d)
        m = json.loads((d / "meta.json").read_text())
        if meta is None:
            meta = m
        assert m == meta, f"incompatible data in {d}"
        for f in sorted(d.glob("*.bin")):
            raw = np.fromfile(f, dtype=np.uint8)
            parts.append(raw.reshape(-1, meta["recordBytes"]))
    data = np.concatenate(parts)
    fs, na, seats = meta["featureSize"], meta["actions"], meta["seats"]
    x = data[:, :fs]
    pol = data[:, fs : fs + na * 2].copy().view("<u2").astype(np.float32) / 65535.0
    val = data[:, fs + na * 2 : fs + na * 2 + seats * 4].copy().view("<f4")
    return meta, x, pol, val


class Net(nn.Module):
    def __init__(self, input_size, actions, seats, hidden):
        super().__init__()
        self.hidden = hidden
        sizes = [input_size] + hidden
        self.layers = nn.ModuleList(nn.Linear(a, b) for a, b in zip(sizes, sizes[1:]))
        self.policy = nn.Linear(hidden[-1], actions)
        self.value = nn.Linear(hidden[-1], seats)

    def forward(self, x):
        for layer in self.layers:
            x = F.relu(layer(x))
        return self.policy(x), self.value(x)


def export(model, input_size, path):
    def enc(t):
        return base64.b64encode(t.detach().cpu().float().contiguous().numpy().astype("<f4").tobytes()).decode()

    tensors = {}
    for i, layer in enumerate(model.layers):
        tensors[f"l{i}.w"] = enc(layer.weight.T)
        tensors[f"l{i}.b"] = enc(layer.bias)
    for name in ("policy", "value"):
        layer = getattr(model, name)
        tensors[f"{name}.w"] = enc(layer.weight.T)
        tensors[f"{name}.b"] = enc(layer.bias)
    payload = {"format": "gemtrader-mlp-1", "inputSize": input_size, "hidden": model.hidden, "tensors": tensors}
    Path(path).write_text(json.dumps(payload))


def load_init(model, path):
    payload = json.loads(Path(path).read_text())
    if payload["hidden"] != model.hidden:
        print("init weights have a different architecture, starting fresh")
        return

    def dec(s, shape):
        return torch.from_numpy(np.frombuffer(base64.b64decode(s), dtype="<f4").copy()).reshape(shape)

    with torch.no_grad():
        layers = list(model.layers) + [model.policy, model.value]
        names = [f"l{i}" for i in range(len(model.layers))] + ["policy", "value"]
        for name, layer in zip(names, layers):
            out_f, in_f = layer.weight.shape
            layer.weight.copy_(dec(payload["tensors"][f"{name}.w"], (in_f, out_f)).T)
            layer.bias.copy_(dec(payload["tensors"][f"{name}.b"], (out_f,)))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", nargs="+", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--init")
    ap.add_argument("--epochs", type=float, default=2.0)
    ap.add_argument("--batch", type=int, default=1024)
    ap.add_argument("--lr", type=float, default=1e-3)
    ap.add_argument("--hidden", default="256,256,256")
    args = ap.parse_args()

    meta, x, pol, val = load_records(args.data)
    n = len(x)
    seats = meta["seats"]
    present_cols = [GLOBAL_FEATURES + k * SEAT_FEATURES for k in range(seats)]
    device = "cuda" if torch.cuda.is_available() else "cpu"
    print(f"{n} samples, device {device}")

    xt = torch.from_numpy(x).to(device)
    pt = torch.from_numpy(pol).to(device)
    pt = pt / pt.sum(1, keepdim=True).clamp_min(1e-6)
    vt = torch.from_numpy(val).to(device)

    perm = torch.randperm(n, device=device)
    holdout = min(max(n // 20, 1000), n // 5)
    test_idx, train_idx = perm[:holdout], perm[holdout:]

    model = Net(meta["featureSize"], meta["actions"], seats, [int(h) for h in args.hidden.split(",")]).to(device)
    if args.init and Path(args.init).exists():
        load_init(model, args.init)
    steps = int(args.epochs * len(train_idx) / args.batch)
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=args.lr, total_steps=max(steps, 1), pct_start=0.1)

    def losses(idx):
        xb = xt[idx].float() / 255.0
        logits, vlogits = model(xb)
        present = xb[:, present_cols] > 0
        vlogits = vlogits.masked_fill(~present, -1e9)
        lp = -(pt[idx] * F.log_softmax(logits, 1)).sum(1).mean()
        lv = -(vt[idx] * F.log_softmax(vlogits, 1)).sum(1).mean()
        return lp, lv

    def evaluate():
        model.eval()
        with torch.no_grad():
            lp, lv = losses(test_idx)
        model.train()
        return lp.item(), lv.item()

    print("before: policy %.4f value %.4f" % evaluate())
    t0 = time.time()
    for step in range(steps):
        idx = train_idx[torch.randint(len(train_idx), (args.batch,), device=device)]
        lp, lv = losses(idx)
        loss = lp + lv
        opt.zero_grad(set_to_none=True)
        loss.backward()
        opt.step()
        sched.step()
        if (step + 1) % max(steps // 5, 1) == 0:
            print(f"step {step + 1}/{steps} train policy {lp.item():.4f} value {lv.item():.4f}")
    print("after: policy %.4f value %.4f (%.0fs)" % (*evaluate(), time.time() - t0))
    export(model, meta["featureSize"], args.out)


if __name__ == "__main__":
    main()
