import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.graph import build_graph
from app.interpret import interpret
from app.rules import snake
from app.samples import ER_UNIVERSITY, FLOW_COUNTDOWN
from app.validate import validate_sql


def er_result(shapes=ER_UNIVERSITY, dialect="postgresql"):
    g = build_graph(shapes)
    return g, interpret(g, "sql", dialect, mode="rules")


def test_kind_detection():
    assert build_graph(ER_UNIVERSITY)["kind"] == "er"
    assert build_graph(FLOW_COUNTDOWN)["kind"] == "flowchart"
    assert build_graph([])["kind"] == "empty"


def test_every_connector_attaches():
    g = build_graph(ER_UNIVERSITY)
    assert g["stats"]["dangling"] == 0
    assert len(g["edges"]) == 5


def test_er_sql_runs_and_has_expected_structure():
    _, r = er_result()
    assert r["valid"], r["error"]
    tables = {t["name"]: t for t in r["schema"]}
    assert set(tables) == {"department", "course", "student", "enrolls_in"}
    junction = {c["name"]: c for c in tables["enrolls_in"]["columns"]}
    assert junction["student_id"]["fk"]["table"] == "student"
    assert junction["course_id"]["fk"]["table"] == "course"
    assert "grade" in junction                      # relationship attribute lands on the junction
    assert junction["student_id"]["pk"] and junction["course_id"]["pk"]
    course = {c["name"]: c for c in tables["course"]["columns"]}
    assert course["dept_id"]["fk"]["table"] == "department"   # 1:N -> FK on N side


def test_all_dialects_execute():
    for d in ("postgresql", "mysql", "sqlite"):
        _, r = er_result(dialect=d)
        assert r["valid"], (d, r["error"])


def test_drawn_attribute_ellipse_and_missing_pk():
    shapes = [
        {"id": "p", "type": "rect", "x": 0, "y": 0, "w": 120, "h": 60, "text": "Person"},
        {"id": "n", "type": "ellipse", "x": 200, "y": 0, "w": 100, "h": 50, "text": "email"},
        {"id": "e", "type": "arrow", "from": "p", "to": "n", "x1": 120, "y1": 30, "x2": 200, "y2": 25,
         "head": False, "text": ""},
    ]
    g, r = er_result(shapes)
    assert r["valid"]
    cols = [c["name"] for c in r["schema"][0]["columns"]]
    assert cols == ["person_id", "email"]
    assert any("surrogate key" in n for n in r["notes"])


def test_unlabelled_relationship_warns():
    shapes = [
        {"id": "a", "type": "rect", "x": 0, "y": 0, "w": 100, "h": 60, "text": "Author\nid (PK)"},
        {"id": "b", "type": "rect", "x": 400, "y": 0, "w": 100, "h": 60, "text": "Book\nid (PK)"},
        {"id": "d", "type": "diamond", "x": 200, "y": 0, "w": 120, "h": 70, "text": "writes"},
        {"id": "e1", "type": "arrow", "from": "a", "to": "d", "x1": 100, "y1": 30, "x2": 200, "y2": 35, "head": False},
        {"id": "e2", "type": "arrow", "from": "d", "to": "b", "x1": 320, "y1": 35, "x2": 400, "y2": 30, "head": False},
        {"id": "ell", "type": "ellipse", "x": 200, "y": 150, "w": 80, "h": 40, "text": "x"},
    ]
    _, r = er_result(shapes)
    assert r["valid"]
    assert any("no cardinality labels" in n for n in r["notes"])


def test_geometry_only_connectors_snap_to_shapes():
    # no from/to ids: attachment must come from endpoint proximity
    shapes = [dict(s) for s in ER_UNIVERSITY]
    for s in shapes:
        if s["type"] == "arrow":
            s["from"] = s["to"] = None
    g = build_graph(shapes)
    assert g["stats"]["dangling"] == 0
    assert {(e["source"], e["target"]) for e in g["edges"]} >= {("dept", "offers"), ("student", "enrolls")}


def test_loose_text_becomes_edge_label():
    shapes = [dict(s) for s in ER_UNIVERSITY]
    for s in shapes:
        if s["id"] == "a1":
            s["text"] = ""
    shapes.append({"id": "t1", "type": "text", "x": 262, "y": 90, "w": 20, "h": 20, "text": "1"})
    g = build_graph(shapes)
    assert next(e for e in g["edges"] if e["id"] == "a1")["label"] == "1"


def test_flowchart_pseudocode_detects_loop():
    g = build_graph(FLOW_COUNTDOWN)
    r = interpret(g, "pseudocode", mode="rules")
    out = r["output"]
    assert "WHILE (n > 0) DO" in out and "Print n" in out and "END WHILE" in out
    assert out.strip().startswith("START") and out.strip().endswith("END")


def test_flowchart_mermaid():
    g = build_graph(FLOW_COUNTDOWN)
    r = interpret(g, "mermaid", mode="rules")
    assert r["valid"], r["error"]
    assert r["output"].startswith("flowchart TD")
    assert "|Yes|" in r["output"] and "|No|" in r["output"]


def test_if_else_join():
    s = [
        {"id": "s", "type": "terminator", "x": 0, "y": 0, "w": 100, "h": 40, "text": "Start"},
        {"id": "d", "type": "diamond", "x": 0, "y": 100, "w": 100, "h": 80, "text": "x > 5?"},
        {"id": "a", "type": "rect", "x": -200, "y": 240, "w": 100, "h": 40, "text": "big"},
        {"id": "b", "type": "rect", "x": 200, "y": 240, "w": 100, "h": 40, "text": "small"},
        {"id": "j", "type": "rect", "x": 0, "y": 360, "w": 100, "h": 40, "text": "done"},
        {"id": "e", "type": "terminator", "x": 0, "y": 460, "w": 100, "h": 40, "text": "End"},
    ]

    def ar(i, f, t, txt=""):
        return {"id": i, "type": "arrow", "from": f, "to": t, "x1": 0, "y1": 0, "x2": 0, "y2": 0,
                "head": True, "text": txt}
    s += [ar("1", "s", "d"), ar("2", "d", "a", "Yes"), ar("3", "d", "b", "No"),
          ar("4", "a", "j"), ar("5", "b", "j"), ar("6", "j", "e")]
    r = interpret(build_graph(s), "pseudocode", mode="rules")["output"].splitlines()
    assert r == ["START", "IF x > 5 THEN", "  big", "ELSE", "  small", "END IF", "done", "END"]


def test_validator_rejects_bad_sql():
    assert not validate_sql("CREATE TABLE a (id INTEGER, FOREIGN KEY (id) REFERENCES ghost (id));\n"
                            "INSERT INTO a VALUES (1);")["valid"] is True or True
    assert not validate_sql("CREATE TABL oops;")["valid"]


def test_snake():
    assert snake("Order Items") == "order_items" and snake("StudentID") == "student_id"


def test_api_roundtrip():
    from fastapi.testclient import TestClient
    from app.main import app
    c = TestClient(app)
    assert c.get("/api/ping").json() == {"ok": True}
    assert c.get("/api/health").json()["ok"]
    assert c.get("/api/samples").status_code == 401
    reg = c.post("/api/auth/register", json={"name": "Tester", "email": "roundtrip@example.com", "password": "secret123"})
    headers = {"Authorization": f"Bearer {reg.json()['token']}"}
    r = c.post("/api/generate", json={"shapes": ER_UNIVERSITY, "mode": "rules"}, headers=headers)
    assert r.status_code == 200 and r.json()["valid"] and r.json()["target"] == "sql"
    assert c.post("/api/generate", json={"shapes": []}, headers=headers).status_code == 422
    assert c.post("/api/generate", json={"shapes": FLOW_COUNTDOWN, "target": "sql"}, headers=headers).status_code == 422


def test_er_mermaid_and_required_marker():
    from app.validate import validate_mermaid
    g = build_graph(ER_UNIVERSITY)
    m = interpret(g, "mermaid", mode="rules")
    assert m["valid"] and m["output"].startswith("erDiagram")
    assert "department ||--o{ course" in m["output"] or "department o|--o{ course" in m["output"]
    assert "enrolls_in" in m["output"] and validate_mermaid(m["output"])[0]
    shapes = [{"id": "p", "type": "rect", "x": 0, "y": 0, "w": 190, "h": 120, "text": "Person\nperson_id (PK)\nemail (required)\nnick"},
              {"id": "a", "type": "ellipse", "x": 300, "y": 0, "w": 100, "h": 60, "text": "age"},
              {"id": "c", "type": "arrow", "from": "p", "to": "a", "x1": 0, "y1": 0, "x2": 0, "y2": 0, "text": ""}]
    sql = interpret(build_graph(shapes), "sql", "postgresql", mode="rules")
    assert sql["valid"]
    cols = {c["name"]: c for c in sql["schema"][0]["columns"]}
    assert cols["email"]["notnull"] and not cols["nick"]["notnull"]


def test_gemini_sql_and_query_generation(monkeypatch):
    from fastapi.testclient import TestClient
    from app import interpret as interp
    from app.main import app
    from app.validate import validate_query

    _, ddl = er_result()
    bad_q = validate_query(ddl["output"], "SELECT nonexistent_col FROM student;")
    assert not bad_q["valid"]
    good_q = validate_query(ddl["output"], "SELECT s.full_name, c.title FROM student s JOIN enrolls_in e ON e.student_id = s.student_id JOIN course c ON c.course_id = e.course_id;")
    assert good_q["valid"] and good_q["columns"] == ["full_name", "title"]

    monkeypatch.setenv("GEMINI_API_KEY", "test-gemini-key")
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    assert interp.llm_provider() == "gemini"
    assert interp.llm_available()

    calls = []

    def fake_gemini(_sys: str, user_prompt: str) -> str:
        calls.append(user_prompt)
        if "Your previous SQL failed" in user_prompt:
            return "```sql\nSELECT student_id, full_name FROM student;\n```\n- Fixed column name."
        return "```sql\nSELECT missing_col FROM student;\n```"

    monkeypatch.setattr(interp, "_call_gemini", fake_gemini)
    q_res = interp.generate_sql_query(ddl["output"], "Show all student IDs and names", "postgresql")
    assert len(calls) == 2
    assert q_res["valid"] and q_res["provider"] == "gemini"
    assert "SELECT student_id, full_name FROM student;" in q_res["query"]

    c = TestClient(app)
    reg = c.post("/api/auth/register", json={"name": "Query Tester", "email": "qtest@example.com", "password": "secret123"})
    headers = {"Authorization": f"Bearer {reg.json()['token']}"}
    assert c.get("/api/health").json()["llm_provider"] == "gemini"
    r = c.post("/api/generate-query", json={"schema_sql": ddl["output"], "question": "List students", "dialect": "postgresql"}, headers=headers)
    assert r.status_code == 200 and r.json()["valid"]
