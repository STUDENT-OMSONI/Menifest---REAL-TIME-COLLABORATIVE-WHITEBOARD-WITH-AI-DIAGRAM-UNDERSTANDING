"""Turn words into pen strokes for the browser test, so handwriting can be 'written' on the canvas.

Glyph outlines from a real font are traced as strokes (each contour is one pen stroke). They are not
handwriting, but they exercise the same path: mouse strokes -> clustering -> raster -> OCR -> label.
"""
import json
import sys

from matplotlib.font_manager import FontProperties
from matplotlib.textpath import TextPath

out = {}
for word in sys.argv[1:]:
    tp = TextPath((0, 0), word, size=1, prop=FontProperties(family="DejaVu Sans"))
    polys = tp.to_polygons()
    ys = [p[1] for poly in polys for p in poly]
    h = (max(ys) - min(ys)) or 1
    k = 22 / h   # letters about 22 px tall
    out[word] = [[[float(x * k), float(-y * k)] for x, y in poly] for poly in polys if len(poly) > 2]
json.dump(out, open("e2e/glyphs.json", "w"))
print({w: len(v) for w, v in out.items()})
