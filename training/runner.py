"""Drives an engine-rs pool with batched GPU inference.

One driver thread steps the slots in turn. After a slot's step it only launches that slot's
forward pass (async copy, CUDA graph, async copy back) and moves on, so the GPU works on one
slot while the Rust threads work on the next. Stepping several slots at once from different
threads halves Rust throughput (the rayon jobs get in each other's way), hence a single driver.
"""

import threading
import time

import numpy as np

import gtrs
import nets


class Runner:
    def __init__(self, pool, models, device="cuda"):
        """models: {net id: torch model}. Every slot gets fp16 CUDA-graph copies of each."""
        self.pool = pool
        self.device = device
        self.models = dict(models)
        self.version = 0
        self.seen = 0
        self.lock = threading.Lock()
        self.stop = False
        self.error = None
        self.busy_step = 0.0
        self.busy_wait = 0.0
        self.steps = 0
        self.evals = 0
        self.infs = [{k: nets.Inference(m, pool.size, device) for k, m in self.models.items()} for _ in range(pool.slots)]
        # The engine writes requests straight into the pinned upload buffer of the slot's first net.
        self.first = next(iter(self.models))
        for slot, infs in enumerate(self.infs):
            pool.feats[slot] = infs[self.first].host_in.numpy()
        self.merged = [np.zeros((pool.size, nets.OUT), np.float32) for _ in range(pool.slots)]
        self.thread = threading.Thread(target=self._drive, daemon=True)

    def set_model(self, net_id, model):
        with self.lock:
            self.models[net_id] = model
            self.version += 1

    def start(self):
        self.thread.start()
        return self

    def join(self):
        self.thread.join()
        if self.error:
            raise self.error

    def alive(self):
        return self.thread.is_alive()

    def _reload(self):
        with self.lock:
            for infs in self.infs:
                for k, m in self.models.items():
                    infs[k].load(m)
            self.seen = self.version

    def _launch(self, slot):
        infs = self.infs[slot]
        ids = self.pool.nets[slot]
        if len(infs) == 1:
            infs[self.first].launch()
            return [self.first]
        present = [int(k) for k in np.unique(ids[ids != gtrs.NO_REQUEST])]
        src = infs[self.first].host_in
        for k in present:
            infs[k].launch(None if k == self.first else src)
        return present

    def _collect(self, slot, present):
        infs = self.infs[slot]
        if len(present) == 1:
            return infs[present[0]].wait()
        ids = self.pool.nets[slot]
        out = self.merged[slot]
        for k in present:
            r = infs[k].wait()
            mask = ids == k
            out[mask] = r[mask]
        return out

    def _drive(self):
        try:
            pool = self.pool
            pending = [None] * pool.slots
            active = [True] * pool.slots
            while not self.stop and any(active):
                for slot in range(pool.slots):
                    if not active[slot]:
                        continue
                    t0 = time.perf_counter()
                    res = self._collect(slot, pending[slot]) if pending[slot] is not None else None
                    t1 = time.perf_counter()
                    n = pool.step(slot, res)
                    t2 = time.perf_counter()
                    self.busy_wait += t1 - t0
                    self.busy_step += t2 - t1
                    if n == 0:
                        active[slot] = False
                        pending[slot] = None
                        continue
                    if self.version != self.seen:
                        self._reload()
                    pending[slot] = self._launch(slot)
                    self.steps += 1
                    self.evals += n
        except BaseException as e:  # noqa: BLE001
            self.error = e
            self.stop = True
