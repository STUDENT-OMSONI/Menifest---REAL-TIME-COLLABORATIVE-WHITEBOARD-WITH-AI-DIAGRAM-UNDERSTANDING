"""Graph construction: canvas shapes -> semantic graph.

The whiteboard stores geometry. This module recovers structure from it:
  * which free-standing text belongs to which shape (containment)
  * which two shapes each connector joins (endpoint attachment)
  * whether the board looks like an ER diagram or a flowchart

The output is plain JSON and is the only thing the interpretation stage sees.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any

NODE_TYPES = {"rect", "diamond", "ellipse", "terminator", "connector"}
ATTACH_TOLERANCE = 48.0   # px: how far a connector end may sit from a shape and still attach
LABEL_TOLERANCE = 56.0    # px: how far a loose text may sit from a connector midpoint


@dataclass
class Box:
    x: float
    y: float
    w: float
    h: float

    @property
    def cx(self) -> float:
        return self.x + self.w / 2

    @property
    def cy(self) -> float:
        return self.y + self.h / 2

    def contains(self, px: float, py: float, pad: float = 0.0) -> bool:
        return (self.x - pad <= px <= self.x + self.w + pad
                and self.y - pad <= py <= self.y + self.h + pad)

    def distance_to(self, px: float, py: float) -> float:
        dx = max(self.x - px, 0, px - (self.x + self.w))
        dy = max(self.y - py, 0, py - (self.y + self.h))
        return (dx * dx + dy * dy) ** 0.5


def _box(s: dict[str, Any]) -> Box:
    return Box(float(s.get("x", 0)), float(s.get("y", 0)),
               float(s.get("w", 0)), float(s.get("h", 0)))


def _clean(text: Any) -> str:
    return "\n".join(line.strip() for line in str(text or "").splitlines() if line.strip())


def _endpoint(arrow: dict[str, Any], which: str, boxes: dict[str, Box]) -> tuple[float, float]:
    """Absolute position of an arrow end, following the bound shape if there is one."""
    sid = arrow.get(which)
    suffix = "1" if which == "from" else "2"
    if sid and sid in boxes:
        b = boxes[sid]
        return b.cx, b.cy
    return float(arrow.get("x" + suffix, 0)), float(arrow.get("y" + suffix, 0))


def _nearest_node(px: float, py: float, boxes: dict[str, Box]) -> str | None:
    best, best_d = None, ATTACH_TOLERANCE
    for nid, b in boxes.items():
        d = b.distance_to(px, py)
        if d <= best_d:
            best, best_d = nid, d
    return best


def build_graph(shapes: list[dict[str, Any]]) -> dict[str, Any]:
    nodes_raw = [s for s in shapes if s.get("type") in NODE_TYPES]
    arrows = [s for s in shapes if s.get("type") == "arrow"]
    texts = [s for s in shapes if s.get("type") == "text" and _clean(s.get("text"))]

    boxes = {s["id"]: _box(s) for s in nodes_raw}
    labels = {s["id"]: _clean(s.get("text")) for s in nodes_raw}

    # --- containment: loose text inside a shape becomes part of that shape
    loose: list[dict[str, Any]] = []
    for t in texts:
        tb = _box(t)
        cx, cy = tb.cx, tb.cy
        owner = None
        for nid, b in boxes.items():
            if b.contains(cx, cy):
                owner = nid
                break
        if owner:
            labels[owner] = (labels[owner] + "\n" + _clean(t["text"])).strip()
        else:
            loose.append(t)

    # --- endpoint attachment
    edges = []
    used_loose: set[str] = set()
    for a in arrows:
        sx, sy = _endpoint(a, "from", boxes)
        tx, ty = _endpoint(a, "to", boxes)
        src = a.get("from") if a.get("from") in boxes else _nearest_node(sx, sy, boxes)
        dst = a.get("to") if a.get("to") in boxes else _nearest_node(tx, ty, boxes)
        if not src or not dst:
            continue  # dangling connector: ignored, surfaced as a warning by the caller
        label = _clean(a.get("text"))
        if not label:
            mx, my = (sx + tx) / 2, (sy + ty) / 2
            best, best_d = None, LABEL_TOLERANCE
            for t in loose:
                if t["id"] in used_loose:
                    continue
                tb = _box(t)
                d = ((tb.cx - mx) ** 2 + (tb.cy - my) ** 2) ** 0.5
                if d <= best_d:
                    best, best_d = t, d
            if best:
                used_loose.add(best["id"])
                label = _clean(best["text"])
        edges.append({
            "id": a["id"], "source": src, "target": dst,
            "label": label, "directed": bool(a.get("head", True)),
        })

    nodes = []
    for s in nodes_raw:
        b = boxes[s["id"]]
        nodes.append({
            "id": s["id"], "shape": s["type"], "label": labels[s["id"]],
            "bbox": [round(b.x), round(b.y), round(b.w), round(b.h)],
        })
    # stable reading order: top-to-bottom, left-to-right
    nodes.sort(key=lambda n: (round(n["bbox"][1] / 40), n["bbox"][0]))

    graph = {"nodes": nodes, "edges": edges}
    graph["kind"] = detect_kind(graph)
    graph["stats"] = {
        "shapes": len(nodes_raw), "connectors": len(arrows),
        "attached": len(edges), "dangling": len(arrows) - len(edges),
    }
    return graph


def detect_kind(graph: dict[str, Any]) -> str:
    nodes = graph["nodes"]
    if not nodes:
        return "empty"
    shapes = [n["shape"] for n in nodes]
    if "terminator" in shapes:
        return "flowchart"
    by_id = {n["id"]: n for n in nodes}
    er_diamonds = 0
    for n in nodes:
        if n["shape"] != "diamond":
            continue
        neigh = {e["target"] if e["source"] == n["id"] else e["source"]
                 for e in graph["edges"] if n["id"] in (e["source"], e["target"])}
        if sum(1 for i in neigh if by_id[i]["shape"] == "rect") >= 1 and \
                any(e["label"].strip().lower() in CARD_WORDS
                    for e in graph["edges"] if n["id"] in (e["source"], e["target"])):
            er_diamonds += 1
    if er_diamonds or "ellipse" in shapes:
        return "er"
    if "diamond" in shapes:
        # a diamond joining two boxes without yes/no branches reads as a relationship
        for n in nodes:
            if n["shape"] == "diamond":
                outs = [e for e in graph["edges"] if e["source"] == n["id"]]
                if not any(e["label"].strip().lower() in {"yes", "no", "y", "n", "true", "false"} for e in outs):
                    return "er"
    # Table-based / Crow's-foot ER diagrams (entities with attributes/PK/FK or undirected lines)
    if any(not e.get("directed") or e["label"].strip().lower() in CARD_WORDS for e in graph["edges"]):
        return "er"
    for n in nodes:
        if n["shape"] == "rect":
            lbl = n["label"]
            if "\n" in lbl or any(tok in lbl.lower() for tok in ("(pk)", "(fk)", "primary key", "foreign key")):
                return "er"
    return "flowchart"


CARD_WORDS = {"1", "n", "m", "*", "one", "many", "0..1", "1..1", "1..*", "0..*", "1..n", "0..n", "k"}
