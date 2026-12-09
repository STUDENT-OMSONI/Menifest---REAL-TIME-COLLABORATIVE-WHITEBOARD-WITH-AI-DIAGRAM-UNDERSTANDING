"""Serve the trained shape classifier with plain numpy.

Training (ml/train.py) uses PyTorch, but the network is tiny, so the exported weights are run here with
numpy alone. The server then needs no deep-learning runtime, starts instantly, and answers in a few
milliseconds. BatchNorm is folded into the convolutions at export time.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view

from .strokes import rasterize

MODEL_DIR = Path(__file__).parent / "models"
WEIGHTS = MODEL_DIR / "shape_cnn.npz"
META = MODEL_DIR / "shape_cnn.json"


def _conv3x3(x: np.ndarray, w: np.ndarray, b: np.ndarray) -> np.ndarray:
    """x: (N, C, H, W), w: (O, C, 3, 3), same padding."""
    xp = np.pad(x, ((0, 0), (0, 0), (1, 1), (1, 1)))
    win = sliding_window_view(xp, (3, 3), axis=(2, 3))            # N, C, H, W, 3, 3
    return np.einsum("nchwij,ocij->nohw", win, w, optimize=True) + b[None, :, None, None]


def _pool2(x: np.ndarray) -> np.ndarray:
    n, c, h, w = x.shape
    return x.reshape(n, c, h // 2, 2, w // 2, 2).max(axis=(3, 5))


class ShapeNet:
    def __init__(self, path: Path = WEIGHTS, meta: Path = META):
        z = np.load(path)
        self.p = {k: z[k] for k in z.files}
        info = json.loads(meta.read_text())
        self.classes: list[str] = info["classes"]
        self.info: dict[str, Any] = info

    def logits(self, x: np.ndarray) -> np.ndarray:
        p = self.p
        h = np.maximum(_conv3x3(x, p["c1w"], p["c1b"]), 0)
        h = _pool2(h)
        h = np.maximum(_conv3x3(h, p["c2w"], p["c2b"]), 0)
        h = _pool2(h)
        h = np.maximum(_conv3x3(h, p["c3w"], p["c3b"]), 0)
        h = _pool2(h)
        h = h.reshape(len(h), -1)
        h = np.maximum(h @ p["f1w"].T + p["f1b"], 0)
        return h @ p["f2w"].T + p["f2b"]

    def probs(self, x: np.ndarray) -> np.ndarray:
        z = self.logits(x)
        z = z - z.max(axis=1, keepdims=True)
        e = np.exp(z)
        return e / e.sum(axis=1, keepdims=True)

    def classify(self, strokes: list[list[list[float]]]) -> dict[str, Any]:
        img = rasterize(strokes)[None, None]
        pr = self.probs(img)[0]
        order = np.argsort(-pr)
        return {
            "label": self.classes[int(order[0])],
            "confidence": float(pr[order[0]]),
            "ranked": [{"label": self.classes[int(i)], "p": round(float(pr[i]), 4)} for i in order],
        }


_net: ShapeNet | None = None


def available() -> bool:
    return WEIGHTS.exists() and META.exists()


def net() -> ShapeNet:
    global _net
    if _net is None:
        _net = ShapeNet()
    return _net
