"""Stroke rasterisation shared by training and serving.

A drawing is a list of strokes; a stroke is a list of [x, y] points in any units. The drawing is scaled
(aspect ratio preserved, as in Quick, Draw!) into a small greyscale image that the CNN reads. Training and
the live endpoint must call exactly this function, otherwise the network sees a different picture to
the one it learnt from.
"""
from __future__ import annotations

import numpy as np
from PIL import Image, ImageDraw

SIZE = 32          # network input is SIZE x SIZE
PAD = 2            # blank border, in pixels
SUPER = 4          # draw at 4x and shrink for anti-aliasing
PEN = 1.6          # pen width in final pixels


def rasterize(strokes: list[list[list[float]]], size: int = SIZE) -> np.ndarray:
    """Return a float32 array (size, size) in [0, 1], ink = 1."""
    pts = [p for s in strokes for p in s]
    img = np.zeros((size, size), dtype=np.float32)
    if len(pts) < 2:
        return img
    a = np.asarray(pts, dtype=np.float64)
    lo, hi = a.min(axis=0), a.max(axis=0)
    span = float(max(hi[0] - lo[0], hi[1] - lo[1], 1e-6))
    scale = (size - 2 * PAD) / span
    off = (size - (hi - lo) * scale) / 2.0 - lo * scale

    big = size * SUPER
    canvas = Image.new("L", (big, big), 0)
    draw = ImageDraw.Draw(canvas)
    width = max(1, int(round(PEN * SUPER)))
    for s in strokes:
        if len(s) == 0:
            continue
        xy = [((p[0] * scale + off[0]) * SUPER, (p[1] * scale + off[1]) * SUPER) for p in s]
        if len(xy) == 1:
            x, y = xy[0]
            draw.ellipse([x - width / 2, y - width / 2, x + width / 2, y + width / 2], fill=255)
        else:
            draw.line(xy, fill=255, width=width, joint="curve")
    small = canvas.resize((size, size), Image.BOX)
    return np.asarray(small, dtype=np.float32) / 255.0
