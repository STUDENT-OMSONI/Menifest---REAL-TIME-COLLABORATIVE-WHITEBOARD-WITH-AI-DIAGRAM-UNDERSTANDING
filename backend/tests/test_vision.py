import base64

import cv2
import numpy as np
import pytest
from fastapi import HTTPException

from app import main
from app.graph import build_graph
from app.interpret import interpret
from app.vision import extract_diagram


def _make_er_image() -> bytes:
    img = np.full((620, 960, 3), 245, dtype=np.uint8)
    cv2.rectangle(img, (60, 60), (260, 190), (35, 35, 35), 3)
    cv2.line(img, (60, 100), (260, 100), (35, 35, 35), 2)
    cv2.rectangle(img, (520, 60), (720, 190), (35, 35, 35), 3)
    cv2.polylines(img, [np.array([[390, 75], [465, 125], [390, 175], [315, 125]])], True, (35, 35, 35), 3)
    cv2.ellipse(img, (620, 310), (75, 36), 0, 0, 360, (35, 35, 35), 3)
    cv2.line(img, (260, 125), (315, 125), (35, 35, 35), 3)
    cv2.line(img, (465, 125), (520, 125), (35, 35, 35), 3)
    cv2.line(img, (620, 190), (620, 274), (35, 35, 35), 3)
    ok, buf = cv2.imencode(".png", img)
    assert ok
    return buf.tobytes()


def test_extract_diagram_detects_er_shapes_and_connectors():
    res = extract_diagram(_make_er_image())
    assert res["stats"]["nodes"] == 4
    assert res["stats"]["arrows"] == 3
    kinds = sorted(s["type"] for s in res["shapes"] if s["type"] != "arrow")
    assert kinds == ["diamond", "ellipse", "rect", "rect"]
    for s in res["shapes"]:
        if s["type"] != "arrow":
            assert len(s["crop"]) == 4


def test_extract_diagram_endpoint_validation():
    raw = _make_er_image()
    data_url = "data:image/png;base64," + base64.b64encode(raw).decode("ascii")
    out = main.extract_diagram_endpoint(main.ExtractDiagramRequest(image_data=data_url), {"id": 1})
    assert out["stats"]["nodes"] == 4

    with pytest.raises(HTTPException) as exc:
        main.extract_diagram_endpoint(main.ExtractDiagramRequest(image_data="not_valid_base64_at_all_1234567890"), {"id": 1})
    assert exc.value.status_code == 422


def test_table_only_er_diagram_generates_sql_with_fk():
    shapes = [
        {"id": "u", "type": "rect", "x": 40, "y": 40, "w": 180, "h": 110, "text": "Users\nuser_id (PK)\nemail"},
        {"id": "o", "type": "rect", "x": 360, "y": 40, "w": 180, "h": 110, "text": "Orders\norder_id (PK)\nuser_id\ntotal"},
        {"id": "a", "type": "arrow", "from": "u", "to": "o", "x1": 220, "y1": 95, "x2": 360, "y2": 95, "head": False, "text": ""},
    ]
    g = build_graph(shapes)
    assert g["kind"] == "er"
    out = interpret(g, "sql", "postgresql", mode="rules")
    assert out["valid"], out["error"]
    tables = {t["name"]: t for t in out["schema"]}
    assert set(tables) == {"users", "orders"}
    orders_cols = {c["name"]: c for c in tables["orders"]["columns"]}
    assert orders_cols["user_id"]["fk"]["table"] == "users"
    assert "user_id_2" not in orders_cols
    # Explicit PKs and matching FK column resolve cleanly with zero assumptions
    assert out["diagnostic"]["level"] == "ok"
    assert "users" in out["diagnostic"]["message"] and "orders" in out["diagnostic"]["message"]


def test_custom_query_diagnostic_ok_vs_warn():
    clean_er = [
        {"id": "d", "type": "rect", "x": 0, "y": 0, "w": 160, "h": 90, "text": "Department\ndept_id (PK)\nname"},
        {"id": "c", "type": "rect", "x": 400, "y": 0, "w": 160, "h": 90, "text": "Course\ncourse_id (PK)\ntitle"},
        {"id": "r", "type": "diamond", "x": 200, "y": 10, "w": 120, "h": 70, "text": "offers"},
        {"id": "a1", "type": "arrow", "from": "d", "to": "r", "x1": 160, "y1": 45, "x2": 200, "y2": 45, "head": False, "text": "1"},
        {"id": "a2", "type": "arrow", "from": "r", "to": "c", "x1": 320, "y1": 45, "x2": 400, "y2": 45, "head": False, "text": "N"},
    ]
    res_ok = interpret(build_graph(clean_er), "sql", "postgresql", mode="rules")
    assert res_ok["diagnostic"]["level"] == "ok"
    assert "department, course" in res_ok["diagnostic"]["message"]

    unlinked_missing_pk = [
        {"id": "p", "type": "rect", "x": 0, "y": 0, "w": 150, "h": 80, "text": "Product\ntitle"},
        {"id": "o", "type": "rect", "x": 300, "y": 0, "w": 150, "h": 80, "text": "Orders\ntotal"},
    ]
    res_warn = interpret(build_graph(unlinked_missing_pk), "sql", "mysql", mode="rules")
    assert res_warn["diagnostic"]["level"] == "warn"
    assert "MySQL" in res_warn["diagnostic"]["message"]
    assert "missing (PK)" in res_warn["diagnostic"]["message"]


def test_gemini_vision_er_extraction_and_fallback(monkeypatch):
    from app import interpret as interp
    from app import vision as vis

    raw = _make_er_image()
    data_url = "data:image/png;base64," + base64.b64encode(raw).decode("ascii")
    monkeypatch.setenv("GEMINI_API_KEY", "test-vision-key")
    assert interp.llm_provider() == "gemini"

    class FakeResp:
        def __init__(self, status_code, payload):
            self.status_code = status_code
            self._payload = payload
            self.text = str(payload)

        def json(self):
            return self._payload

    def fake_post(*_a, **_kw):
        return FakeResp(200, {
            "candidates": [{
                "content": {
                    "parts": [{
                        "text": '{"nodes":[{"id":"n1","type":"rect","x":0.06,"y":0.1,"w":0.2,"h":0.2,"text":"Student\\nstudent_id (PK)\\nname"},{"id":"n2","type":"rect","x":0.55,"y":0.1,"w":0.2,"h":0.2,"text":"Course\\ncourse_id (PK)\\ntitle"}],"edges":[{"from":"n1","to":"n2","head":false,"label":"N"}]}'
                    }]
                }
            }]
        })

    monkeypatch.setattr(vis.httpx, "post", fake_post)
    out = main.extract_diagram_endpoint(main.ExtractDiagramRequest(image_data=data_url, use_ai=True), {"id": 1})
    assert out["stats"]["source"] == "gemini"
    assert out["stats"]["nodes"] == 2
    assert out["stats"]["arrows"] == 1
    assert out["shapes"][0]["text"].startswith("Student\nstudent_id (PK)")

    # When Gemini fails, endpoint cleanly falls back to deterministic OpenCV extractor
    def broken_post(*_a, **_kw):
        return FakeResp(500, {"error": "boom"})

    monkeypatch.setattr(vis.httpx, "post", broken_post)
    fb = main.extract_diagram_endpoint(main.ExtractDiagramRequest(image_data=data_url, use_ai=True), {"id": 1})
    assert fb["stats"]["source"] == "opencv"
    assert fb["stats"]["nodes"] == 4


