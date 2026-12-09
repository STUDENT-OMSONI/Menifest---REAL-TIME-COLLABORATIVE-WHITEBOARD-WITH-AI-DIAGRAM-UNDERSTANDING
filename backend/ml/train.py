"""Train the freehand shape classifier and export it for numpy serving.

    python -m ml.train                    # synthetic data only
    python -m ml.train --real ../data/sketches.jsonl   # also learn from sketches collected in the app

Writes app/models/shape_cnn.npz (weights, BatchNorm folded in) and shape_cnn.json (classes, metrics).
Run from the backend/ directory.
"""
from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from app.strokes import rasterize
from ml.synth import CLASSES, make_dataset

OUT = Path(__file__).resolve().parents[1] / "app" / "models"


class Net(nn.Module):
    """Three conv blocks and a small classifier head: about 90k parameters."""

    def __init__(self, n_classes: int):
        super().__init__()
        self.c1, self.b1 = nn.Conv2d(1, 16, 3, padding=1), nn.BatchNorm2d(16)
        self.c2, self.b2 = nn.Conv2d(16, 32, 3, padding=1), nn.BatchNorm2d(32)
        self.c3, self.b3 = nn.Conv2d(32, 64, 3, padding=1), nn.BatchNorm2d(64)
        self.f1 = nn.Linear(64 * 4 * 4, 64)
        self.drop = nn.Dropout(0.3)
        self.f2 = nn.Linear(64, n_classes)

    def forward(self, x):
        x = F.max_pool2d(F.relu(self.b1(self.c1(x))), 2)
        x = F.max_pool2d(F.relu(self.b2(self.c2(x))), 2)
        x = F.max_pool2d(F.relu(self.b3(self.c3(x))), 2)
        x = self.drop(x.flatten(1))
        return self.f2(self.drop(F.relu(self.f1(x))))


def fold(conv: nn.Conv2d, bn: nn.BatchNorm2d):
    s = bn.weight / torch.sqrt(bn.running_var + bn.eps)
    w = conv.weight * s[:, None, None, None]
    b = (conv.bias - bn.running_mean) * s + bn.bias
    return w.detach().numpy(), b.detach().numpy()


def export(m: Net, meta: dict):
    m.eval()
    out = {}
    for tag, (c, b) in {"c1": (m.c1, m.b1), "c2": (m.c2, m.b2), "c3": (m.c3, m.b3)}.items():
        out[tag + "w"], out[tag + "b"] = fold(c, b)
    out["f1w"], out["f1b"] = m.f1.weight.detach().numpy(), m.f1.bias.detach().numpy()
    out["f2w"], out["f2b"] = m.f2.weight.detach().numpy(), m.f2.bias.detach().numpy()
    OUT.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(OUT / "shape_cnn.npz", **{k: v.astype(np.float32) for k, v in out.items()})
    (OUT / "shape_cnn.json").write_text(json.dumps(meta, indent=2))


def load_real(path: Path):
    xs, ys = [], []
    for line in path.read_text().splitlines():
        r = json.loads(line)
        if r["label"] in CLASSES:
            xs.append(rasterize(r["strokes"]))
            ys.append(CLASSES.index(r["label"]))
    if not xs:
        return None
    return np.stack(xs)[:, None].astype(np.float32), np.asarray(ys, dtype=np.int64)


def augment(x: torch.Tensor) -> torch.Tensor:
    """Small random shifts and a little pen-width change; the images are already centred."""
    n = x.shape[0]
    dx, dy = np.random.randint(-1, 2, 2)
    x = torch.roll(x, shifts=(int(dy), int(dx)), dims=(2, 3))
    if np.random.rand() < 0.3:
        x = F.max_pool2d(x, 3, 1, 1)           # thicker pen
    return x


def accuracy(m: Net, x: np.ndarray, y: np.ndarray) -> float:
    m.eval()
    with torch.no_grad():
        pred = m(torch.from_numpy(x)).argmax(1).numpy()
    return float((pred == y).mean())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--per-class", type=int, default=4000)
    ap.add_argument("--epochs", type=int, default=24)
    ap.add_argument("--real", type=Path, default=None)
    ap.add_argument("--seed", type=int, default=7)
    a = ap.parse_args()

    torch.manual_seed(a.seed)
    np.random.seed(a.seed)
    t0 = time.time()
    xtr, ytr = make_dataset(a.per_class, seed=a.seed, harden=True)
    xva, yva = make_dataset(500, seed=a.seed + 1000, harden=True)
    xte, yte = make_dataset(1000, seed=a.seed + 2000)   # never touched until the end
    if a.real and a.real.exists():
        real = load_real(a.real)
        if real is not None:
            rx, ry = real
            reps = max(1, a.per_class // 60)            # real sketches are rare, so repeat them
            xtr = np.concatenate([xtr, np.repeat(rx, reps, axis=0)])
            ytr = np.concatenate([ytr, np.repeat(ry, reps, axis=0)])
            print(f"mixed in {len(ry)} collected sketches (x{reps})")
    print(f"data ready in {time.time() - t0:.0f}s: train {len(ytr)}, val {len(yva)}, test {len(yte)}")

    m = Net(len(CLASSES))
    opt = torch.optim.AdamW(m.parameters(), lr=2e-3, weight_decay=1e-4)
    steps = a.epochs * ((len(ytr) + 127) // 128)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=4e-3, total_steps=steps)
    Xtr, Ytr = torch.from_numpy(xtr), torch.from_numpy(ytr)
    best, best_state = 0.0, None
    for ep in range(a.epochs):
        m.train()
        perm = torch.randperm(len(Ytr))
        loss_sum = 0.0
        for i in range(0, len(perm), 128):
            idx = perm[i:i + 128]
            xb, yb = augment(Xtr[idx]), Ytr[idx]
            loss = F.cross_entropy(m(xb), yb, label_smoothing=0.05)
            opt.zero_grad()
            loss.backward()
            opt.step()
            sched.step()
            loss_sum += float(loss) * len(idx)
        va = accuracy(m, xva, yva)
        if va >= best:
            best, best_state = va, {k: v.clone() for k, v in m.state_dict().items()}
        print(f"epoch {ep + 1:2d}  loss {loss_sum / len(perm):.3f}  val acc {va:.3f}")
    m.load_state_dict(best_state)

    test_acc = accuracy(m, xte, yte)
    m.eval()
    with torch.no_grad():
        pred = m(torch.from_numpy(xte)).argmax(1).numpy()
    conf = np.zeros((len(CLASSES), len(CLASSES)), dtype=int)
    for t, p in zip(yte, pred):
        conf[t, p] += 1
    print(f"\ntest accuracy {test_acc:.4f}  (held-out synthetic, {len(yte)} drawings)")
    export(m, {
        "classes": CLASSES, "input": 32,
        "params": int(sum(p.numel() for p in m.parameters())),
        "val_accuracy": best, "test_accuracy": test_acc,
        "test_confusion": conf.tolist(),
        "trained_on": "synthetic strokes" + (" + collected sketches" if a.real else ""),
        "seed": a.seed, "epochs": a.epochs, "per_class": a.per_class,
    })
    print("exported to", OUT)


if __name__ == "__main__":
    main()
