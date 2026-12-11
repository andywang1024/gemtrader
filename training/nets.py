"""Network for the GPU pipeline: the gemtrader-mlp-1 trunk plus optional zero-initialised residual
blocks and a score head, so a v1 champion loads into it with exactly the same outputs.

forward(x_uint8) returns [B, 104]: 96 policy logits, 4 value logits, 4 score margins (seat slots
from the mover), the layout engine-rs expects.
"""

import base64
import json
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

FEATURES = 710
ACTIONS = 96
SEATS = 4
OUT = ACTIONS + 2 * SEATS
GLOBAL_FEATURES = 18
SEAT_FEATURES = 16
PRESENT_COLS = [GLOBAL_FEATURES + k * SEAT_FEATURES for k in range(SEATS)]


class Block(nn.Module):
    def __init__(self, width):
        super().__init__()
        self.a = nn.Linear(width, width)
        self.b = nn.Linear(width, width)
        nn.init.zeros_(self.b.weight)
        nn.init.zeros_(self.b.bias)

    def forward(self, h):
        return F.relu(h + self.b(F.relu(self.a(h))))


class Net(nn.Module):
    def __init__(self, hidden=(512, 512, 256), blocks=0, block_after=1):
        super().__init__()
        self.hidden = list(hidden)
        self.block_after = block_after
        sizes = [FEATURES] + self.hidden
        self.layers = nn.ModuleList(nn.Linear(a, b) for a, b in zip(sizes, sizes[1:]))
        self.blocks = nn.ModuleList(Block(self.hidden[block_after]) for _ in range(blocks))
        self.policy = nn.Linear(self.hidden[-1], ACTIONS)
        self.value = nn.Linear(self.hidden[-1], SEATS)
        self.score = nn.Linear(self.hidden[-1], SEATS)
        nn.init.zeros_(self.score.weight)
        nn.init.zeros_(self.score.bias)

    def arch(self):
        return {"hidden": self.hidden, "blocks": len(self.blocks), "blockAfter": self.block_after}

    def trunk(self, x):
        for i, layer in enumerate(self.layers):
            x = F.relu(layer(x))
            if i == self.block_after:
                for block in self.blocks:
                    x = block(x)
        return x

    def forward(self, x):
        h = self.trunk(x)
        return torch.cat([self.policy(h), self.value(h), self.score(h)], 1)


def make(arch):
    return Net(arch["hidden"], arch.get("blocks", 0), arch.get("blockAfter", 1))


def save(model, path, extra=None):
    torch.save({"arch": model.arch(), "state": model.state_dict(), **(extra or {})}, path)


def load(path, device="cpu"):
    path = Path(path)
    if path.suffix == ".json":
        return load_v1_json(path).to(device)
    ck = torch.load(path, map_location=device, weights_only=False)
    model = make(ck["arch"]).to(device)
    model.load_state_dict(ck["state"])
    return model


def _dec(s, shape):
    return torch.from_numpy(np.frombuffer(base64.b64decode(s), dtype="<f4").copy()).reshape(shape)


def load_v1_json(path):
    payload = json.loads(Path(path).read_text())
    assert payload["format"] == "gemtrader-mlp-1" and payload["inputSize"] == FEATURES
    model = Net(payload["hidden"], 0)
    t = payload["tensors"]
    with torch.no_grad():
        names = [f"l{i}" for i in range(len(model.layers))] + ["policy", "value"]
        for name, layer in zip(names, list(model.layers) + [model.policy, model.value]):
            out_f, in_f = layer.weight.shape
            layer.weight.copy_(_dec(t[f"{name}.w"], (in_f, out_f)).T)
            layer.bias.copy_(_dec(t[f"{name}.b"], (out_f,)))
    return model


def widen(model, blocks):
    """Same function, more capacity: adds zero-initialised residual blocks."""
    new = Net(model.hidden, len(model.blocks) + blocks, model.block_after)
    missing, unexpected = new.load_state_dict(model.state_dict(), strict=False)
    assert not unexpected
    return new


def export_json(model, path):
    """Weights for the TS bot (packages/engine/src/bot/net.ts), format gemtrader-mlp-2."""

    def enc(t):
        return base64.b64encode(t.detach().cpu().float().contiguous().numpy().astype("<f4").tobytes()).decode()

    tensors = {}
    for i, layer in enumerate(model.layers):
        tensors[f"l{i}.w"] = enc(layer.weight.T)
        tensors[f"l{i}.b"] = enc(layer.bias)
    for j, block in enumerate(model.blocks):
        for part in ("a", "b"):
            layer = getattr(block, part)
            tensors[f"r{j}{part}.w"] = enc(layer.weight.T)
            tensors[f"r{j}{part}.b"] = enc(layer.bias)
    for name in ("policy", "value", "score"):
        layer = getattr(model, name)
        tensors[f"{name}.w"] = enc(layer.weight.T)
        tensors[f"{name}.b"] = enc(layer.bias)
    fmt = "gemtrader-mlp-1" if len(model.blocks) == 0 else "gemtrader-mlp-2"
    payload = {"format": fmt, "inputSize": FEATURES, "hidden": model.hidden, "tensors": tensors}
    if fmt == "gemtrader-mlp-2":
        payload["blocks"] = len(model.blocks)
        payload["blockAfter"] = model.block_after
    Path(path).write_text(json.dumps(payload))


class Inference:
    """fp16 copy of a model behind a CUDA graph for one fixed batch size."""

    def __init__(self, model, batch, device="cuda", graph=True):
        self.batch = batch
        self.device = device
        self.model = make(model.arch()).to(device).half().eval()
        self.stream = torch.cuda.Stream() if device == "cuda" else None
        self.inp = torch.zeros((batch, FEATURES), dtype=torch.uint8, device=device)
        self.host_in = torch.zeros((batch, FEATURES), dtype=torch.uint8).pin_memory()
        self.host_out = torch.zeros((batch, OUT), dtype=torch.float32).pin_memory()
        self.graph = None
        self.load(model)
        if graph and device == "cuda":
            with torch.cuda.stream(self.stream):
                for _ in range(3):
                    self._run()
            torch.cuda.synchronize()
            self.graph = torch.cuda.CUDAGraph()
            with torch.cuda.graph(self.graph, stream=self.stream, capture_error_mode="thread_local"):
                self.out = self._run()

    def _run(self):
        with torch.no_grad():
            return self.model(self.inp.half() * (1.0 / 255)).float()

    def load(self, model):
        with torch.no_grad():
            for dst, src in zip(self.model.state_dict().values(), model.state_dict().values()):
                dst.copy_(src.to(self.device, dtype=dst.dtype))

    def launch(self, src=None):
        """Starts the forward pass on host_in (filled by the engine), or on another pinned buffer
        `src`, without waiting."""
        with torch.cuda.stream(self.stream):
            self.inp.copy_(self.host_in if src is None else src, non_blocking=True)
            if self.graph is not None:
                self.graph.replay()
                out = self.out
            else:
                out = self._run()
            self.host_out.copy_(out, non_blocking=True)
            self.event = torch.cuda.Event()
            self.event.record(self.stream)

    def wait(self):
        self.event.synchronize()
        return self.host_out.numpy()

    def __call__(self, feats_np):
        """feats_np: uint8 [batch, FEATURES] numpy -> float32 [batch, OUT] numpy (a view of a pinned buffer)."""
        if feats_np.ctypes.data != self.host_in.data_ptr():
            self.host_in.numpy()[:] = feats_np
        self.launch()
        return self.wait()
