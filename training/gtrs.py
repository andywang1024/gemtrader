"""ctypes wrapper around the Rust self-play/arena engine (engine-rs, built as gemtrader_rs.dll).

Build: cd engine-rs && cargo build --release   (output goes to engine-rs/target, or to the
target-dir set in an optional, untracked engine-rs/.cargo/config.toml)
Override the library path with GEMTRADER_RS_LIB.
"""

import ctypes
import json
import os
import sys
from pathlib import Path

import numpy as np

ENGINE_RS = Path(__file__).resolve().parent.parent / "engine-rs"


def _target_dir() -> Path:
    config = ENGINE_RS / ".cargo" / "config.toml"
    if config.exists():
        for line in config.read_text(encoding="utf-8").splitlines():
            key, _, value = line.partition("=")
            if key.strip() == "target-dir":
                return Path(value.strip().strip('"'))
    return ENGINE_RS / "target"


_LIB_NAME = {"win32": "gemtrader_rs.dll", "darwin": "libgemtrader_rs.dylib"}.get(sys.platform, "libgemtrader_rs.so")
DEFAULT_LIB = _target_dir() / "release" / _LIB_NAME
NO_REQUEST = 255

_lib = None


def lib():
    global _lib
    if _lib is None:
        path = os.environ.get("GEMTRADER_RS_LIB", str(DEFAULT_LIB))
        L = ctypes.CDLL(path)
        L.gt_new.restype = ctypes.c_void_p
        L.gt_new.argtypes = [ctypes.c_char_p]
        L.gt_free.argtypes = [ctypes.c_void_p]
        L.gt_feature_size.restype = ctypes.c_uint32
        L.gt_out_floats.restype = ctypes.c_uint32
        L.gt_record_bytes.restype = ctypes.c_uint32
        L.gt_record_bytes.argtypes = [ctypes.c_uint32]
        L.gt_step.restype = ctypes.c_uint32
        L.gt_step.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p]
        L.gt_games_done.restype = ctypes.c_uint64
        L.gt_games_done.argtypes = [ctypes.c_void_p]
        for name in ("gt_records_len", "gt_summaries_len"):
            getattr(L, name).restype = ctypes.c_uint64
            getattr(L, name).argtypes = [ctypes.c_void_p]
        for name in ("gt_take_records", "gt_take_summaries"):
            getattr(L, name).restype = ctypes.c_uint64
            getattr(L, name).argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint64]
        _lib = L
    return _lib


FEATURES = 710
OUT = 104


class Pool:
    def __init__(self, **cfg):
        L = lib()
        global FEATURES, OUT
        FEATURES, OUT = L.gt_feature_size(), L.gt_out_floats()
        self.cfg = cfg
        self.slots = cfg.get("slots", 2)
        self.size = cfg.get("slotSize", 256)
        self.record_bytes = L.gt_record_bytes(cfg.get("recordFormat", 2))
        self.ptr = L.gt_new(json.dumps(cfg).encode())
        if not self.ptr:
            raise ValueError("bad engine config")
        self.feats = [np.zeros((self.size, FEATURES), np.uint8) for _ in range(self.slots)]
        self.nets = [np.full(self.size, NO_REQUEST, np.uint8) for _ in range(self.slots)]
        self.started = [False] * self.slots

    def step(self, slot, results=None):
        """Advance every game of `slot`. `results` (float32 [size, OUT]) answers the previous
        call's requests. Returns the number of active requests now in feats[slot] / nets[slot]."""
        L = lib()
        rp = None
        if results is not None:
            assert results.dtype == np.float32 and results.flags.c_contiguous
            rp = results.ctypes.data
        return L.gt_step(self.ptr, slot, rp, self.feats[slot].ctypes.data, self.nets[slot].ctypes.data)

    def games_done(self):
        return lib().gt_games_done(self.ptr)

    def take_records(self):
        L = lib()
        n = L.gt_records_len(self.ptr)
        buf = np.empty(n, np.uint8)
        got = L.gt_take_records(self.ptr, buf.ctypes.data, n) if n else 0
        return buf[:got]

    def take_summaries(self):
        L = lib()
        n = L.gt_summaries_len(self.ptr)
        if n == 0:
            return []
        buf = ctypes.create_string_buffer(int(n) + 1024)
        got = L.gt_take_summaries(self.ptr, buf, n + 1024)
        return [json.loads(line) for line in buf.raw[:got].decode().splitlines() if line]

    def close(self):
        if self.ptr:
            lib().gt_free(self.ptr)
            self.ptr = None

    def __del__(self):
        self.close()
