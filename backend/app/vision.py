"""Stage 0 (Image Import): extract ER/flowchart shapes and connectors from an image."""
from __future__ import annotations

import json
import math
import os
import re
from typing import Any

import cv2
import httpx
import numpy as np


def _contour_metrics(cnt: np.ndarray, w: int, h: int) -> tuple[float, float, float, float]:
    area = float(cv2.contourArea(cnt))
    peri = float(cv2.arcLength(cnt, True))
    hull_area = float(cv2.contourArea(cv2.convexHull(cnt)))
    extent = area / float(max(1, w * h))
    circ = 4.0 * math.pi * area / float(peri * peri + 1e-6)
    solidity = area / max(1.0, hull_area)
    return area, extent, circ, solidity


def _is_diamond(approx: np.ndarray, x: int, y: int, w: int, h: int, extent: float) -> bool:
    if extent < 0.34 or extent > 0.70:
        return False
    if len(approx) != 4:
        return False
    pts = approx.reshape(-1, 2).astype(float)
    cx, cy = x + w / 2.0, y + h / 2.0
    mids = np.array([
        [cx, float(y)],
        [float(x + w), cy],
        [cx, float(y + h)],
        [float(x), cy],
    ])
    # Each vertex should sit closer to an edge midpoint than to a bounding-box corner.
    corners = np.array([
        [float(x), float(y)],
        [float(x + w), float(y)],
        [float(x + w), float(y + h)],
        [float(x), float(y + h)],
    ])
    mid_err = sum(float(np.min(np.linalg.norm(mids - p, axis=1))) for p in pts)
    cor_err = sum(float(np.min(np.linalg.norm(corners - p, axis=1))) for p in pts)
    return mid_err < cor_err * 0.85


def _classify_shape(cnt: np.ndarray, x: int, y: int, w: int, h: int) -> str | None:
    area, extent, circ, solidity = _contour_metrics(cnt, w, h)
    if area < 450 or extent < 0.36 or solidity < 0.85:
        return None
    peri = float(cv2.arcLength(cnt, True))
    if peri > 1.28 * 2.0 * (w + h):
        return None
    approx = cv2.approxPolyDP(cnt, 0.038 * peri, True)

    if _is_diamond(approx, x, y, w, h, extent):
        return "diamond"

    if len(approx) == 4 and extent >= 0.78 and solidity >= 0.88:
        return "rect"

    if len(approx) in (5, 6):
        if extent <= 0.65:
            return "diamond"
        if circ >= 0.74 and extent <= 0.85:
            return "ellipse"
        if extent >= 0.78 and solidity >= 0.88:
            return "rect"
        return "ellipse"

    # Many vertices: ellipse vs rounded rectangle vs noisy diamond
    if extent >= 0.84 and solidity >= 0.88:
        return "rect"
    if 0.38 <= extent <= 0.63 and circ < 0.78:
        return "diamond"
    if solidity >= 0.86 and (circ >= 0.62 or 0.65 <= extent <= 0.84):
        return "ellipse"
    return None


def _iou(a: tuple[int, int, int, int], b: tuple[int, int, int, int]) -> float:
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    ix0, iy0 = max(ax, bx), max(ay, by)
    ix1, iy1 = min(ax + aw, bx + bw), min(ay + ah, by + bh)
    if ix1 <= ix0 or iy1 <= iy0:
        return 0.0
    inter = float((ix1 - ix0) * (iy1 - iy0))
    union = float(aw * ah + bw * bh - inter)
    return inter / max(1.0, union)


def _contains_mostly(outer: tuple[int, int, int, int], inner: tuple[int, int, int, int]) -> bool:
    ox, oy, ow, oh = outer
    ix, iy, iw, ih = inner
    ix0, iy0 = max(ox, ix), max(oy, iy)
    ix1, iy1 = min(ox + ow, ix + iw), min(oy + oh, iy + ih)
    if ix1 <= ix0 or iy1 <= iy0:
        return False
    inter = float((ix1 - ix0) * (iy1 - iy0))
    inner_area = float(max(1, iw * ih))
    outer_area = float(max(1, ow * oh))
    # Double-wall contour or an internal header divider inside an entity box.
    return (inter / inner_area) > 0.82 and (inner_area / outer_area) > 0.18


def _clamp01(v: float) -> float:
    return max(0.0, min(1.0, v))


def _shape_crop(kind: str, x: int, y: int, w: int, h: int, img_w: int, img_h: int) -> list[float]:
    if kind == "diamond":
        px, py = w * 0.20, h * 0.20
    elif kind == "ellipse":
        px, py = w * 0.13, h * 0.15
    else:
        px, py = min(w, h) * 0.06, min(w, h) * 0.06
    x0 = _clamp01((x + px) / img_w)
    y0 = _clamp01((y + py) / img_h)
    x1 = _clamp01((x + w - px) / img_w)
    y1 = _clamp01((y + h - py) / img_h)
    if x1 <= x0:
        x0, x1 = _clamp01(x / img_w), _clamp01((x + w) / img_w)
    if y1 <= y0:
        y0, y1 = _clamp01(y / img_h), _clamp01((y + h) / img_h)
    return [round(x0, 4), round(y0, 4), round(x1, 4), round(y1, 4)]


def _dist_point_to_box(px: float, py: float, box: tuple[int, int, int, int]) -> float:
    bx, by, bw, bh = box
    dx = max(bx - px, 0.0, px - (bx + bw))
    dy = max(by - py, 0.0, py - (by + bh))
    return math.hypot(dx, dy)


def extract_diagram(image_bytes: bytes) -> dict[str, Any]:
    """Extract ER/flowchart shapes and connectors from an uploaded or captured image."""
    arr = np.frombuffer(image_bytes, dtype=np.uint8)
    bgr = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if bgr is None:
        raise ValueError("Could not decode image file.")

    orig_h, orig_w = bgr.shape[:2]
    max_dim = max(orig_w, orig_h)
    if max_dim == 0:
        raise ValueError("Image is empty.")

    # Work at ~1100px max dimension for consistent stroke thickness and contour behavior.
    work_scale = 1100.0 / float(max_dim) if (max_dim > 1300 or max_dim < 700) else 1.0
    if work_scale != 1.0:
        interp = cv2.INTER_AREA if work_scale < 1.0 else cv2.INTER_CUBIC
        bgr = cv2.resize(bgr, (max(1, int(orig_w * work_scale)), max(1, int(orig_h * work_scale))), interpolation=interp)

    img_h, img_w = bgr.shape[:2]
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    # Dark-mode diagram screenshot: invert so strokes become dark-on-light.
    if float(np.median(gray)) < 115.0:
        gray = 255 - gray
    blur = cv2.GaussianBlur(gray, (3, 3), 0)

    # Combine adaptive threshold (handles camera lighting/shadows) and Otsu (clean diagrams).
    adap = cv2.adaptiveThreshold(blur, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 31, 7)
    _, otsu = cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY_INV | cv2.THRESH_OTSU)
    # If Otsu inverted a dark-mode image (more than 55% foreground), keep adaptive only.
    if float(np.count_nonzero(otsu)) / float(img_w * img_h) < 0.45:
        binary = cv2.bitwise_or(adap, otsu)
    else:
        binary = adap

    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3))
    closed = cv2.morphologyEx(binary, cv2.MORPH_CLOSE, kernel, iterations=1)

    contours, _ = cv2.findContours(closed, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)

    candidates: list[tuple[int, int, int, int, str, np.ndarray]] = []
    for cnt in contours:
        x, y, w, h = cv2.boundingRect(cnt)
        if w < 34 or h < 24:
            continue
        if w > img_w * 0.90 and h > img_h * 0.90:
            continue
        if max(w / float(h), h / float(w)) > 8.0:
            continue
        kind = _classify_shape(cnt, x, y, w, h)
        if kind:
            candidates.append((x, y, w, h, kind, cnt))

    # Deduplicate overlapping outer/inner borders, keeping largest representative first.
    candidates.sort(key=lambda item: item[2] * item[3], reverse=True)
    kept: list[tuple[int, int, int, int, str, np.ndarray]] = []
    for item in candidates:
        box = item[:4]
        if any(_iou(box, k[:4]) > 0.55 or _contains_mostly(k[:4], box) for k in kept):
            continue
        kept.append(item)

    # Merge vertically stacked rect slices (e.g., entity box with a horizontal header divider line).
    merged = True
    while merged:
        merged = False
        kept.sort(key=lambda item: (item[0], item[1]))
        for i in range(len(kept)):
            x1, y1, w1, h1, k1, c1 = kept[i]
            if k1 != "rect":
                continue
            for j in range(i + 1, len(kept)):
                x2, y2, w2, h2, k2, c2 = kept[j]
                if k2 != "rect":
                    continue
                if abs(x1 - x2) <= 12 and abs(w1 - w2) <= 18 and -6 <= (y2 - (y1 + h1)) <= 16:
                    nx, ny = min(x1, x2), min(y1, y2)
                    nw = max(x1 + w1, x2 + w2) - nx
                    nh = max(y1 + h1, y2 + h2) - ny
                    rect_poly = np.array([[[nx, ny]], [[nx + nw, ny]], [[nx + nw, ny + nh]], [[nx, ny + nh]]], dtype=np.int32)
                    kept[i] = (nx, ny, nw, nh, "rect", rect_poly)
                    kept.pop(j)
                    merged = True
                    break
            if merged:
                break

    # Sort reading-order (top-to-bottom, left-to-right) for predictable IDs.
    kept.sort(key=lambda item: (round(item[1] / 60.0), item[0]))

    # Mask out shape contours & interiors from `closed` so only connectors remain.
    line_mask = closed.copy()
    for _, _, _, _, _, cnt in kept:
        cv2.drawContours(line_mask, [cnt], -1, 0, thickness=cv2.FILLED)
        cv2.drawContours(line_mask, [cnt], -1, 0, thickness=7)

    # Re-close tiny gaps in lines caused by erasing shape borders slightly outward.
    line_mask = cv2.morphologyEx(line_mask, cv2.MORPH_CLOSE, kernel, iterations=1)
    line_cnts, _ = cv2.findContours(line_mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

    shape_boxes = [(x, y, w, h) for x, y, w, h, _, _ in kept]
    min_x = min((x for x, _, _, _, _, _ in kept), default=0)
    min_y = min((y for _, y, _, _, _, _ in kept), default=0)
    max_x = max((x + w for x, _, w, _, _, _ in kept), default=img_w)
    max_y = max((y + h for _, y, _, h, _, _ in kept), default=img_h)
    span = max(1, max_x - min_x, max_y - min_y)
    board_scale = 880.0 / float(span) if kept else 900.0 / float(max(img_w, img_h))
    pad = 60.0

    def to_board_x(px: float) -> float:
        return round((px - min_x) * board_scale + pad, 1)

    def to_board_y(py: float) -> float:
        return round((py - min_y) * board_scale + pad, 1)

    nodes_out: list[dict[str, Any]] = []
    for idx, (x, y, w, h, kind, _) in enumerate(kept):
        nodes_out.append({
            "id": f"img_s{idx + 1}",
            "type": kind,
            "x": to_board_x(x),
            "y": to_board_y(y),
            "w": round(max(64.0, w * board_scale), 1),
            "h": round(max(44.0, h * board_scale), 1),
            "text": "",
            "crop": _shape_crop(kind, x, y, w, h, img_w, img_h),
        })

    # Attach line components to pairs of distinct shapes.
    seen_pairs: set[tuple[str, str]] = set()
    arrows_out: list[dict[str, Any]] = []
    attach_px = max(24.0, 0.03 * max(img_w, img_h))

    for lcnt in line_cnts:
        lx, ly, lw, lh = cv2.boundingRect(lcnt)
        if math.hypot(lw, lh) < 20.0:
            continue
        pts = lcnt.reshape(-1, 2).astype(float)
        if len(pts) < 2:
            continue

        # Find the two closest distinct shapes to this line component.
        touches: list[tuple[float, int, tuple[float, float]]] = []
        for s_idx, sbox in enumerate(shape_boxes):
            best_d = float("inf")
            best_pt = (float(pts[0][0]), float(pts[0][1]))
            for p in pts:
                d = _dist_point_to_box(float(p[0]), float(p[1]), sbox)
                if d < best_d:
                    best_d = d
                    best_pt = (float(p[0]), float(p[1]))
            if best_d <= attach_px:
                touches.append((best_d, s_idx, best_pt))

        if len(touches) < 2:
            continue

        touches.sort(key=lambda t: t[0])
        _, i1, pt1 = touches[0]
        # Pick second shape farthest separated from pt1 among close touches.
        second = None
        for _, i2, pt2 in touches[1:]:
            if i2 != i1 and math.hypot(pt2[0] - pt1[0], pt2[1] - pt1[1]) >= 14.0:
                second = (i2, pt2)
                break
        if second is None:
            continue

        i2, pt2 = second
        id1, id2 = nodes_out[i1]["id"], nodes_out[i2]["id"]
        pair = (min(id1, id2), max(id1, id2))
        if pair in seen_pairs:
            continue
        seen_pairs.add(pair)

        mx = (pt1[0] + pt2[0]) / 2.0
        my = (pt1[1] + pt2[1]) / 2.0
        rad = max(24.0, min(52.0, math.hypot(pt2[0] - pt1[0], pt2[1] - pt1[1]) * 0.45))
        mid_crop = [
            round(_clamp01((mx - rad) / img_w), 4),
            round(_clamp01((my - rad) / img_h), 4),
            round(_clamp01((mx + rad) / img_w), 4),
            round(_clamp01((my + rad) / img_h), 4),
        ]

        arrows_out.append({
            "id": f"img_a{len(arrows_out) + 1}",
            "type": "arrow",
            "from": id1,
            "to": id2,
            "x1": to_board_x(pt1[0]),
            "y1": to_board_y(pt1[1]),
            "x2": to_board_x(pt2[0]),
            "y2": to_board_y(pt2[1]),
            "head": False,
            "text": "",
            "mid_crop": mid_crop,
        })

    return {
        "shapes": nodes_out + arrows_out,
        "stats": {"nodes": len(nodes_out), "arrows": len(arrows_out), "image_width": img_w, "image_height": img_h, "source": "opencv"},
    }


VISION_SYSTEM = """You are an expert computer vision & database diagram parser specializing in BOTH handwritten notebook/whiteboard ER sketches and digital ER/flowchart diagrams.
Analyze the uploaded image carefully and extract EVERY visible shape, handwritten or printed label, column/attribute, underlined or PK/FK marker, relationship diamond, connector line, and cardinality.

Shape type mapping rules:
- "rect": Entities / Database Tables (rectangles or rounded table boxes). Put table/entity name on line 1, and each column/attribute inside that box on a new line (`\\n`). If an attribute is underlined, marked PK, starred `*`, or has a key icon, append ` (PK)`. Preserve column names cleanly (e.g. `student_id (PK)`, `full_name`).
- "diamond": Relationship diamonds in ER diagrams (put verb phrase in `text`), OR decision diamonds in flowcharts.
- "ellipse": Oval attributes in Chen ER notation (put the attribute name in `text`; append ` (PK)` if underlined or marked primary key).
- "terminator": Rounded pill Start / End shapes in flowcharts.

Coordinates (x, y, w, h) MUST be integers from 0 to 1000 relative to top-left (0,0) and bottom-right (1000,1000) of the image.
Edges: Include EVERY connecting line/arrow between shapes using exact node `"id"` strings in `"from"` and `"to"`. Set `"head": true` only for directional arrows. Put cardinality (`1`, `N`, `M`, `0..1`, `1..N`, `1..*`, `Yes`, `No`) in `"label"` (otherwise `""`).
Read messy or slanted handwriting carefully using relational database context (e.g., `id`, `name`, `email`, `date`, `price`, `1`, `N`, `M`). Never invent shapes or tables not visible in the image."""

VISION_SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "nodes": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "properties": {
                    "id": {"type": "STRING"},
                    "type": {"type": "STRING", "enum": ["rect", "diamond", "ellipse", "terminator"]},
                    "x": {"type": "NUMBER"},
                    "y": {"type": "NUMBER"},
                    "w": {"type": "NUMBER"},
                    "h": {"type": "NUMBER"},
                    "text": {"type": "STRING"},
                },
                "required": ["id", "type", "x", "y", "w", "h", "text"],
            },
        },
        "edges": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "properties": {
                    "from": {"type": "STRING"},
                    "to": {"type": "STRING"},
                    "head": {"type": "BOOLEAN"},
                    "label": {"type": "STRING"},
                },
                "required": ["from", "to", "head", "label"],
            },
        },
    },
    "required": ["nodes", "edges"],
}

_KIND_ALIASES = {
    "rect": "rect",
    "rectangle": "rect",
    "box": "rect",
    "entity": "rect",
    "table": "rect",
    "process": "rect",
    "diamond": "diamond",
    "rhombus": "diamond",
    "relationship": "diamond",
    "decision": "diamond",
    "ellipse": "ellipse",
    "oval": "ellipse",
    "circle": "ellipse",
    "attribute": "ellipse",
    "terminator": "terminator",
    "pill": "terminator",
    "start": "terminator",
    "end": "terminator",
}


def _detect_mime(image_bytes: bytes, fallback: str = "image/png") -> str:
    if image_bytes.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if image_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if image_bytes[:4] == b"RIFF" and image_bytes[8:12] == b"WEBP":
        return "image/webp"
    return fallback


def _parse_json_obj(raw: str) -> dict[str, Any]:
    text = raw.strip()
    m = re.search(r"```(?:json)?\s*\n(.*?)```", text, re.S)
    if m:
        text = m.group(1).strip()
    start = text.find("{")
    end = text.rfind("}")
    if start >= 0 and end > start:
        text = text[start:end + 1]
    try:
        obj = json.loads(text)
    except json.JSONDecodeError:
        # Remove trailing commas before } or ] as a fallback sanitizer
        cleaned = re.sub(r",\s*([}\]])", r"\1", text)
        obj = json.loads(cleaned)
    if not isinstance(obj, dict):
        raise ValueError("Vision output is not a JSON object.")
    return obj


def _fit_node_size(kind: str, text: str, norm_w: float, norm_h: float, board_span: float) -> tuple[float, float]:
    lines = [l for l in (text or "").splitlines() if l.strip()]
    max_chars = max((len(l) for l in lines), default=8)
    w = max(88.0, norm_w * board_span)
    h = max(48.0, norm_h * board_span * 0.72)
    if kind == "rect" and len(lines) > 1:
        w = max(w, min(320.0, max_chars * 8.6 + 56.0))
        h = max(h, 36.0 + (len(lines) - 1) * 24.0 + 18.0)
    elif kind == "rect":
        w = max(w, min(260.0, max_chars * 9.0 + 36.0))
        h = max(h, 54.0)
    elif kind == "diamond":
        w = max(w, min(200.0, max_chars * 8.2 + 52.0))
        h = max(h, 68.0)
    elif kind == "ellipse":
        w = max(w, min(210.0, max_chars * 8.5 + 42.0))
        h = max(h, 50.0)
    else:
        w = max(w, min(210.0, max_chars * 8.5 + 42.0))
        h = max(h, 48.0)
    return round(w, 1), round(h, 1)


def _normalize_coord_scale(raw_nodes: list[dict[str, Any]]) -> float:
    """Detect whether model emitted [0..1] floats or [0..1000] / [0..100] coords."""
    max_val = 0.0
    for n in raw_nodes:
        if not isinstance(n, dict):
            continue
        for k in ("x", "y", "w", "h"):
            try:
                max_val = max(max_val, abs(float(n.get(k, 0) or 0)))
            except (TypeError, ValueError):
                pass
    if max_val <= 1.2:
        return 1.0
    if max_val <= 105.0:
        return 100.0
    return 1000.0


def _call_vision_model(model: str, key: str, mime: str, b64: str) -> dict[str, Any]:
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    payload = {
        "systemInstruction": {"parts": [{"text": VISION_SYSTEM}]},
        "contents": [{
            "role": "user",
            "parts": [
                {"text": "Carefully read ALL handwritten or printed text, shapes, underlined/PK keys, connectors, and cardinalities in this ER/flowchart image and return strict JSON."},
                {"inlineData": {"mimeType": mime, "data": b64}},
            ],
        }],
        "generationConfig": {
            "temperature": 0.1,
            "maxOutputTokens": 8192,
            "responseMimeType": "application/json",
            "responseSchema": VISION_SCHEMA,
            "thinkingConfig": {"thinkingBudget": 0},
        },
    }
    res = httpx.post(url, headers={"x-goog-api-key": key, "Content-Type": "application/json"}, json=payload, timeout=45.0)
    if res.status_code == 400 and "thinkingConfig" in res.text:
        payload["generationConfig"].pop("thinkingConfig", None)
        res = httpx.post(url, headers={"x-goog-api-key": key, "Content-Type": "application/json"}, json=payload, timeout=45.0)
    if res.status_code != 200:
        raise RuntimeError(f"Gemini Vision error ({res.status_code}): {res.text[:240]}")

    data = res.json()
    cands = data.get("candidates") or []
    if not cands:
        raise ValueError("Gemini Vision returned no output.")
    parts = cands[0].get("content", {}).get("parts") or []
    raw_text = "".join(p.get("text", "") for p in parts if isinstance(p, dict))
    return _parse_json_obj(raw_text)


def extract_diagram_ai(image_bytes: bytes, mime_type: str = "image/png") -> dict[str, Any]:
    """Extract ER/flowchart shapes, labels, attributes, and connectors via Google Gemini Vision."""
    import base64 as _b64

    key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not key:
        raise RuntimeError("GEMINI_API_KEY is not configured.")

    configured = os.environ.get("GEMINI_MODEL", "").strip()
    models = (configured,) if configured else ("gemini-3.5-flash", "gemini-3.5-flash-lite", "gemini-flash-latest")
    mime = _detect_mime(image_bytes, mime_type)
    b64 = _b64.b64encode(image_bytes).decode("ascii")

    parsed: dict[str, Any] | None = None
    last_exc: Exception | None = None
    for model in models:
        try:
            candidate = _call_vision_model(model, key, mime, b64)
            if isinstance(candidate.get("nodes"), list) and candidate["nodes"]:
                parsed = candidate
                break
        except Exception as exc:
            last_exc = exc
            continue

    if parsed is None:
        if last_exc:
            raise last_exc
        raise ValueError("No diagram shapes extracted by Gemini Vision.")

    raw_nodes = parsed.get("nodes") or []
    raw_edges = parsed.get("edges") or []
    if not isinstance(raw_nodes, list) or not raw_nodes:
        raise ValueError("No diagram shapes extracted by Gemini Vision.")

    scale_div = _normalize_coord_scale(raw_nodes)
    board_w = 1120.0
    board_h = 800.0
    pad = 60.0
    id_map: dict[str, str] = {}
    node_lookup: dict[str, dict[str, Any]] = {}
    nodes_out: list[dict[str, Any]] = []

    for idx, n in enumerate(raw_nodes):
        if not isinstance(n, dict):
            continue
        raw_kind = str(n.get("type") or "rect").strip().lower()
        kind = _KIND_ALIASES.get(raw_kind, "rect")
        raw_id = str(n.get("id") or f"n{idx + 1}")
        out_id = f"ai_s{idx + 1}"
        id_map[raw_id] = out_id

        nx = _clamp01(float(n.get("x", 100) or 0) / scale_div)
        ny = _clamp01(float(n.get("y", 100) or 0) / scale_div)
        nw = max(0.05, min(0.85, float(n.get("w", 180) or 180) / scale_div))
        nh = max(0.05, min(0.85, float(n.get("h", 120) or 120) / scale_div))
        label = str(n.get("text") or "").replace("\\n", "\n").strip()
        w, h = _fit_node_size(kind, label, nw, nh, board_w)
        x = round(nx * board_w + pad, 1)
        y = round(ny * board_h + pad, 1)

        node_obj = {
            "id": out_id,
            "type": kind,
            "x": x,
            "y": y,
            "w": w,
            "h": h,
            "text": label,
        }
        nodes_out.append(node_obj)
        node_lookup[out_id] = node_obj

    arrows_out: list[dict[str, Any]] = []
    for idx, e in enumerate(raw_edges if isinstance(raw_edges, list) else []):
        if not isinstance(e, dict):
            continue
        src = id_map.get(str(e.get("from", "")))
        dst = id_map.get(str(e.get("to", "")))
        if not src or not dst or src == dst:
            continue
        sn = node_lookup[src]
        dn = node_lookup[dst]
        arrows_out.append({
            "id": f"ai_a{idx + 1}",
            "type": "arrow",
            "from": src,
            "to": dst,
            "x1": round(sn["x"] + sn["w"] / 2.0, 1),
            "y1": round(sn["y"] + sn["h"] / 2.0, 1),
            "x2": round(dn["x"] + dn["w"] / 2.0, 1),
            "y2": round(dn["y"] + dn["h"] / 2.0, 1),
            "head": bool(e.get("head", False)),
            "text": str(e.get("label") or "").strip(),
        })

    return {
        "shapes": nodes_out + arrows_out,
        "stats": {"nodes": len(nodes_out), "arrows": len(arrows_out), "source": "gemini"},
    }
