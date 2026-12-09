"""Synthetic hand-drawn sketches for the shape classifier.

Quick, Draw! is the dataset named in the synopsis, but it is hosted on Google Cloud Storage, which is
not reachable from every build machine, and it has no 'flowchart pill' or 'connector' category anyway.
So the generator below produces the six things Manifest needs to tell apart, with the imperfections a
real pen has:

  rect        entity / process box          corners rounded a little, edges bowed, rotated a few degrees
  diamond     relationship / decision       uneven corners, rotated a few degrees
  ellipse     attribute                     spiral drift, start anywhere, overshoot or small gap
  terminator  start / end pill              fully rounded ends
  line        connector                     near straight, sometimes with an arrow head
  ink         everything else               squiggles, zigzags, open arcs, crosses, letters-ish curves

Each drawing is a list of strokes, and shapes are often split over 2-4 strokes because that is how
people really draw a box. Real sketches collected by the app (data/sketches.jsonl) can be mixed in by
train.py, and eval/recognition.py scores against them when they exist.
"""
from __future__ import annotations

import math
from typing import Callable

import numpy as np

CLASSES = ["rect", "diamond", "ellipse", "terminator", "line", "ink"]


# --------------------------------------------------------------------- helpers
def _densify(corners: np.ndarray, closed: bool, step: float = 0.02) -> np.ndarray:
    """Points along a polyline, evenly spaced."""
    pts = [corners[0]]
    seq = list(corners[1:]) + ([corners[0]] if closed else [])
    prev = corners[0]
    for c in seq:
        d = float(np.hypot(*(c - prev)))
        n = max(1, int(d / step))
        for k in range(1, n + 1):
            pts.append(prev + (c - prev) * k / n)
        prev = c
    return np.asarray(pts)


def _wobble(pts: np.ndarray, rng: np.random.Generator, amp: float) -> np.ndarray:
    """Low-frequency sideways drift plus a little pen tremor."""
    n = len(pts)
    t = np.linspace(0, 1, n)
    out = pts.copy()
    for axis in (0, 1):
        f1, f2 = rng.uniform(1.5, 4.0), rng.uniform(4.0, 9.0)
        p1, p2 = rng.uniform(0, 6.28, 2)
        out[:, axis] += amp * (np.sin(2 * math.pi * f1 * t + p1) + 0.4 * np.sin(2 * math.pi * f2 * t + p2))
    out += rng.normal(0, amp * 0.08, out.shape)
    return out


def _affine(pts_list: list[np.ndarray], rng: np.random.Generator, max_rot_deg: float, aspect: tuple[float, float]):
    """Random aspect ratio and rotation applied to every stroke of a drawing."""
    ar = math.exp(rng.uniform(math.log(aspect[0]), math.log(aspect[1])))
    th = math.radians(rng.uniform(-max_rot_deg, max_rot_deg))
    c, s = math.cos(th), math.sin(th)
    rot = np.array([[c, -s], [s, c]])
    out = []
    for p in pts_list:
        q = p - 0.5
        q = q * np.array([ar, 1.0])
        out.append(q @ rot.T)
    return out


def _split(path: np.ndarray, rng: np.random.Generator, prob: float) -> list[np.ndarray]:
    """Break one continuous path into 2-4 strokes (with tiny gaps and overlaps)."""
    if rng.random() > prob or len(path) < 24:
        return [path]
    k = int(rng.integers(2, 5))
    cuts = sorted(rng.choice(np.arange(6, len(path) - 6), size=min(k - 1, len(path) - 12), replace=False))
    parts, prev = [], 0
    for c in cuts:
        parts.append(path[prev:c + int(rng.integers(-2, 3))])
        prev = c
    parts.append(path[prev:])
    return [p for p in parts if len(p) >= 2]


def _closed_loop(path: np.ndarray, rng: np.random.Generator) -> np.ndarray:
    """Start somewhere random; overshoot past the start or stop short of it."""
    n = len(path) - 1
    start = int(rng.integers(0, n))
    loop = np.roll(path[:-1], -start, axis=0)
    if rng.random() < 0.5:
        loop = loop[::-1]
    mode = rng.random()
    if mode < 0.45:      # overshoot
        extra = int(rng.integers(1, max(2, int(len(loop) * 0.12))))
        loop = np.vstack([loop, loop[:extra]])
    elif mode < 0.8:     # small gap
        cut = int(rng.integers(0, max(1, int(len(loop) * 0.06))))
        loop = loop[: len(loop) - cut]
    else:                # closes exactly
        loop = np.vstack([loop, loop[:1]])
    return loop


# --------------------------------------------------------------------- generators
def gen_rect(rng: np.random.Generator) -> list[np.ndarray]:
    j = rng.uniform(0.0, 0.06)
    c = np.array([[0, 0], [1, 0], [1, 1], [0, 1]], float) + rng.normal(0, j, (4, 2))
    path = _densify(np.vstack([c, c[:1]]), closed=False, step=0.018)
    r = rng.uniform(0.0, 0.1)           # hand-rounded corners, but never pill-like
    if r > 0.02:
        path = _round_corners(path, r)
    path = _wobble(path, rng, rng.uniform(0.002, 0.014))
    loop = _closed_loop(path, rng)
    return _affine(_split(loop, rng, 0.35), rng, 9, (0.35, 3.2))


def _round_corners(path: np.ndarray, r: float) -> np.ndarray:
    """Cheap corner rounding: pull points near sharp corners toward a smoothed version."""
    k = max(3, int(r * 60))
    ker = np.ones(k) / k
    sm = np.stack([np.convolve(np.pad(path[:, a], (k, k), mode="edge"), ker, mode="same")[k:-k] for a in (0, 1)], axis=1)
    return sm


def gen_diamond(rng: np.random.Generator) -> list[np.ndarray]:
    j = rng.uniform(0.0, 0.07)
    c = np.array([[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]], float) + rng.normal(0, j, (4, 2))
    path = _densify(np.vstack([c, c[:1]]), closed=False, step=0.018)
    if rng.random() < 0.5:
        path = _round_corners(path, rng.uniform(0.0, 0.07))
    path = _wobble(path, rng, rng.uniform(0.002, 0.014))
    loop = _closed_loop(path, rng)
    return _affine(_split(loop, rng, 0.3), rng, 9, (0.5, 2.4))


def gen_ellipse(rng: np.random.Generator) -> list[np.ndarray]:
    t = np.linspace(0, 2 * math.pi, 140)
    drift = 1 + rng.uniform(-0.05, 0.05) * t / (2 * math.pi)
    sq = rng.uniform(0.0, 0.12)   # slightly squarish ovals
    x = 0.5 + 0.5 * drift * np.sign(np.cos(t)) * np.abs(np.cos(t)) ** (1 - sq)
    y = 0.5 + 0.5 * drift * np.sign(np.sin(t)) * np.abs(np.sin(t)) ** (1 - sq)
    path = _wobble(np.stack([x, y], axis=1), rng, rng.uniform(0.002, 0.016))
    loop = _closed_loop(np.vstack([path, path[:1]]), rng)
    return _affine(_split(loop, rng, 0.2), rng, 12, (0.4, 3.0))


def gen_terminator(rng: np.random.Generator) -> list[np.ndarray]:
    ar = rng.uniform(1.6, 4.2)           # pills are wide
    h = 1.0
    w = ar
    r = h / 2 * rng.uniform(0.82, 1.0)   # near full radius
    pts = []
    for a in np.linspace(-math.pi / 2, math.pi / 2, 24):
        pts.append((w - r + r * math.cos(a), h / 2 + r * math.sin(a)))
    for a in np.linspace(math.pi / 2, 3 * math.pi / 2, 24):
        pts.append((r + r * math.cos(a), h / 2 + r * math.sin(a)))
    pts.append(pts[0])
    c = np.asarray(pts)
    path = _densify(c, closed=False, step=0.03)
    path = _wobble(path / np.array([w, h]), rng, rng.uniform(0.002, 0.014))
    loop = _closed_loop(path, rng)
    out = _affine(_split(loop, rng, 0.25), rng, 7, (w * 0.95, w * 1.05))
    return out


def gen_line(rng: np.random.Generator) -> list[np.ndarray]:
    ang = rng.uniform(0, 2 * math.pi)
    n = 40
    t = np.linspace(0, 1, n)
    bow = rng.uniform(-0.07, 0.07) * np.sin(math.pi * t)
    d = np.array([math.cos(ang), math.sin(ang)])
    nrm = np.array([-d[1], d[0]])
    path = 0.5 + (t[:, None] - 0.5) * d + bow[:, None] * nrm
    path = _wobble(path, rng, rng.uniform(0.001, 0.008))
    strokes = [path]
    if rng.random() < 0.4:   # arrow head
        tip = path[-1]
        hl = rng.uniform(0.08, 0.16)
        spread = math.radians(rng.uniform(20, 38))
        back = -d
        for sgn in (-1, 1):
            a = math.atan2(back[1], back[0]) + sgn * spread
            end = tip + hl * np.array([math.cos(a), math.sin(a)])
            strokes.append(np.stack([tip, end]))
    if rng.random() < 0.15:
        strokes = [np.vstack(strokes)]
    return [s * 1.0 for s in strokes]


def _spline(rng: np.random.Generator, ctrl: np.ndarray, n: int = 80) -> np.ndarray:
    """Catmull-Rom-ish smooth curve through control points."""
    t = np.linspace(0, len(ctrl) - 1, n)
    i = np.clip(t.astype(int), 0, len(ctrl) - 2)
    f = (t - i)[:, None]
    p0 = ctrl[np.clip(i - 1, 0, len(ctrl) - 1)]
    p1, p2 = ctrl[i], ctrl[i + 1]
    p3 = ctrl[np.clip(i + 2, 0, len(ctrl) - 1)]
    return 0.5 * ((2 * p1) + (-p0 + p2) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f ** 2 + (-p0 + 3 * p1 - 3 * p2 + p3) * f ** 3)


def gen_ink(rng: np.random.Generator) -> list[np.ndarray]:
    kind = rng.choice(["squiggle", "zigzag", "spiral", "cross", "arc", "open_box", "check", "loops", "triangle", "letters"])
    if kind == "squiggle":
        ctrl = rng.uniform(0, 1, (int(rng.integers(4, 9)), 2))
        return [_spline(rng, ctrl)]
    if kind == "zigzag":
        k = int(rng.integers(4, 10))
        x = np.linspace(0, 1, k)
        y = np.where(np.arange(k) % 2 == 0, 0.1, 0.9) + rng.normal(0, 0.06, k)
        return [_densify(np.stack([x, y], 1), False, 0.03)]
    if kind == "spiral":
        t = np.linspace(0, rng.uniform(3, 7) * math.pi, 120)
        r = 0.05 + 0.45 * t / t.max()
        return [np.stack([0.5 + r * np.cos(t), 0.5 + r * np.sin(t)], 1)]
    if kind == "cross":
        a = np.array([[0, 0], [1, 1]], float) + rng.normal(0, 0.05, (2, 2))
        b = np.array([[1, 0], [0, 1]], float) + rng.normal(0, 0.05, (2, 2))
        return [_densify(a, False, 0.03), _densify(b, False, 0.03)]
    if kind == "arc":
        t = np.linspace(rng.uniform(0, 3), rng.uniform(3.5, 5.2), 80)   # well short of a loop
        return [np.stack([0.5 + 0.5 * np.cos(t), 0.5 + 0.5 * np.sin(t)], 1)]
    if kind == "open_box":    # three sides only: not a closed shape
        c = np.array([[0, 1], [0, 0], [1, 0], [1, 1]], float) + rng.normal(0, 0.03, (4, 2))
        c = np.roll(c, int(rng.integers(0, 4)), axis=0) if rng.random() < 0.3 else c
        out = _densify(c, False, 0.025)
        th = rng.uniform(0, 6.28)
        rot = np.array([[math.cos(th), -math.sin(th)], [math.sin(th), math.cos(th)]])
        return [(out - 0.5) @ rot.T + 0.5]
    if kind == "check":
        c = np.array([[0, 0.55], [0.35, 1], [1, 0]], float) + rng.normal(0, 0.05, (3, 2))
        return [_densify(c, False, 0.03)]
    if kind == "loops":
        t = np.linspace(0, rng.uniform(4, 9) * math.pi, 160)
        return [np.stack([t / t.max() + 0.18 * np.sin(t), 0.5 + 0.35 * np.cos(t)], 1)]
    if kind == "triangle":
        c = rng.uniform(0, 1, (3, 2))
        return [_densify(np.vstack([c, c[:1]]), False, 0.03)]
    # letters-ish: a few short strokes close together
    strokes = []
    for k in range(int(rng.integers(2, 6))):
        x0 = k / 5 + rng.uniform(-0.03, 0.03)
        ctrl = np.stack([x0 + rng.uniform(0, 0.16, 4), rng.uniform(0.1, 0.9, 4)], 1)
        strokes.append(_spline(rng, ctrl, 30))
    return strokes


GENERATORS: dict[str, Callable[[np.random.Generator], list[np.ndarray]]] = {
    "rect": gen_rect, "diamond": gen_diamond, "ellipse": gen_ellipse,
    "terminator": gen_terminator, "line": gen_line, "ink": gen_ink,
}


def _harden(strokes, rng):
    """Make a clean drawing messier: heavier tremor, extra tilt, shear. Used for training only, so the
    held-out test set (and the stress tests in eval/recognition.py) stay harder than what was learnt."""
    pts = np.vstack(strokes)
    span = max(np.ptp(pts[:, 0]), np.ptp(pts[:, 1]), 1e-6)
    if rng.random() < 0.6:
        sigma = rng.uniform(0.0, 0.022) * span
        strokes = [s + rng.normal(0, sigma, s.shape) for s in strokes]
    if rng.random() < 0.5:
        th = np.radians(rng.uniform(-18, 18))
        r = np.array([[np.cos(th), -np.sin(th)], [np.sin(th), np.cos(th)]])
        c = pts.mean(axis=0)
        strokes = [(s - c) @ r.T + c for s in strokes]
    if rng.random() < 0.4:
        k = rng.uniform(-0.25, 0.25)
        strokes = [s @ np.array([[1, 0], [k, 1]]) for s in strokes]
    if rng.random() < 0.3:
        keep = int(rng.integers(2, 6))
        strokes = [s[::keep] if len(s) > keep * 3 else s for s in strokes]
    return strokes


def sample(label: str, rng: np.random.Generator, harden: bool = False) -> list[list[list[float]]]:
    """One drawing of the given class, in arbitrary coordinates (the rasteriser normalises)."""
    strokes = [np.asarray(s, dtype=float) for s in GENERATORS[label](rng)]
    if harden:
        strokes = _harden(strokes, rng)
    scale = float(rng.uniform(40, 400))
    shift = rng.uniform(-300, 300, 2)
    return [(np.asarray(s) * scale + shift).tolist() for s in strokes if len(s) >= 2]


def make_dataset(per_class: int, seed: int, harden: bool = False):
    from app.strokes import rasterize

    rng = np.random.default_rng(seed)
    xs, ys = [], []
    for ci, label in enumerate(CLASSES):
        for _ in range(per_class):
            xs.append(rasterize(sample(label, rng, harden)))
            ys.append(ci)
    x = np.stack(xs)[:, None, :, :].astype(np.float32)
    y = np.asarray(ys, dtype=np.int64)
    order = rng.permutation(len(y))
    return x[order], y[order]
