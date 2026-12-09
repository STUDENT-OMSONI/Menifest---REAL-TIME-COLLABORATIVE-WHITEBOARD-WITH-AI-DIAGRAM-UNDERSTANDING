"""Output correctness: does the generated SQL run, and is it the schema the diagram meant?

Each reference diagram carries the schema a careful person would design from it. The generated DDL is
executed against a real SQL engine (SQLite, in memory) in all three dialects, then the tables, keys and
foreign keys it created are read back and compared with the expectation.

    python -m eval.ddl_correctness            # built-in rules
    python -m eval.ddl_correctness --llm      # also score the language model (needs ANTHROPIC_API_KEY)

Run from backend/. Results are written to eval/results/ddl_correctness.json.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

from app.graph import build_graph
from app.interpret import interpret, llm_available

RESULTS = Path(__file__).parent / "results"


# ----------------------------------------------------------------- tiny drawing kit
class Board:
    def __init__(self):
        self.shapes: list[dict] = []
        self.n = 0

    def _pos(self, col, row):
        return 40 + col * 280, 40 + row * 230

    def entity(self, id, name, attrs=(), col=0, row=0):
        text = "\n".join([name, *attrs])
        h = max(110, 36 + len(attrs) * 24 + 18)
        x, y = self._pos(col, row)
        self.shapes.append({"id": id, "type": "rect", "x": x, "y": y, "w": 190, "h": h, "text": text})
        return id

    def rel(self, id, name, col, row):
        x, y = self._pos(col, row)
        self.shapes.append({"id": id, "type": "diamond", "x": x + 20, "y": y + 10, "w": 150, "h": 96, "text": name})
        return id

    def attr(self, id, name, col, row):
        x, y = self._pos(col, row)
        self.shapes.append({"id": id, "type": "ellipse", "x": x + 30, "y": y + 20, "w": 130, "h": 64, "text": name})
        return id

    def link(self, a, b, label="", head=False):
        self.n += 1
        self.shapes.append({"id": f"c{self.n}", "type": "arrow", "from": a, "to": b, "x1": 0, "y1": 0, "x2": 0, "y2": 0,
                            "head": head, "text": label})

    def free_link(self, a, b, label=""):
        """A connector drawn with no binding: only its end coordinates say what it joins."""
        self.n += 1
        sa = next(s for s in self.shapes if s["id"] == a)
        sb = next(s for s in self.shapes if s["id"] == b)
        self.shapes.append({"id": f"c{self.n}", "type": "arrow", "from": None, "to": None,
                            "x1": sa["x"] + sa["w"] / 2 + 4, "y1": sa["y"] + sa["h"] / 2 + 3,
                            "x2": sb["x"] + sb["w"] / 2 - 5, "y2": sb["y"] + sb["h"] / 2 + 2,
                            "head": False, "text": label})

    def step(self, id, text, col, row, kind="rect"):
        x, y = self._pos(col, row)
        w, h = {"rect": (180, 64), "terminator": (160, 56), "diamond": (190, 110)}[kind]
        self.shapes.append({"id": id, "type": kind, "x": x, "y": y, "w": w, "h": h, "text": text})
        return id

    def flow(self, a, b, label=""):
        self.link(a, b, label, head=True)


def T(pk, cols=(), fks=()):
    return {"pk": sorted(pk), "cols": sorted(set(cols) | set(pk)), "fks": sorted(map(tuple, fks))}


# ----------------------------------------------------------------- ER references
def er_cases():
    cases = []

    b = Board()
    b.entity("dept", "Department", ["dept_id (PK)", "name"], 0, 0)
    b.entity("course", "Course", ["course_id (PK)", "title", "credits"], 2, 0)
    b.entity("student", "Student", ["student_id (PK)", "full_name", "email"], 0, 1)
    b.rel("offers", "offers", 1, 0)
    b.rel("enrolls", "enrolls in", 1, 1)
    b.attr("grade", "grade", 2, 1)
    b.link("dept", "offers", "1"); b.link("offers", "course", "N")
    b.link("student", "enrolls", "N"); b.link("enrolls", "course", "M"); b.link("enrolls", "grade")
    cases.append(("university: 1:N and N:M with a relationship attribute", b.shapes, {
        "department": T(["dept_id"], ["name"]),
        "course": T(["course_id"], ["title", "credits", "dept_id"], [("dept_id", "department")]),
        "student": T(["student_id"], ["full_name", "email"]),
        "enrolls_in": T(["student_id", "course_id"], ["grade"], [("student_id", "student"), ("course_id", "course")]),
    }))

    b = Board()
    b.entity("a", "Author", ["author_id (PK)", "name"], 0, 0)
    b.entity("bk", "Book", ["isbn (PK)", "title"], 2, 0)
    b.entity("m", "Member", ["member_id (PK)", "name"], 0, 1)
    b.entity("cp", "Copy", ["copy_id (PK)", "shelf"], 2, 1)
    b.rel("w", "writes", 1, 0); b.rel("bo", "borrows", 1, 1); b.rel("h", "has", 2, 0.5)
    b.attr("due", "due_date", 1, 1.6)
    b.link("a", "w", "N"); b.link("w", "bk", "M")
    b.link("m", "bo", "N"); b.link("bo", "cp", "M"); b.link("bo", "due")
    b.link("bk", "h", "1"); b.link("h", "cp", "N")
    cases.append(("library: two N:M, one 1:N", b.shapes, {
        "author": T(["author_id"], ["name"]),
        "book": T(["isbn"], ["title"]),
        "member": T(["member_id"], ["name"]),
        "copy": T(["copy_id"], ["shelf", "isbn"], [("isbn", "book")]),
        "writes": T(["author_id", "isbn"], [], [("author_id", "author"), ("isbn", "book")]),
        "borrows": T(["member_id", "copy_id"], ["due_date"], [("member_id", "member"), ("copy_id", "copy")]),
    }))

    b = Board()
    b.entity("p", "Person", ["person_id (PK)", "name"], 0, 0)
    b.entity("pp", "Passport", ["passport_no (PK)", "issued_on: date"], 2, 0)
    b.rel("holds", "holds", 1, 0)
    b.link("p", "holds", "1"); b.link("holds", "pp", "1")
    cases.append(("one-to-one", b.shapes, {
        "person": T(["person_id"], ["name"]),
        "passport": T(["passport_no"], ["issued_on", "person_id"], [("person_id", "person")]),
    }))

    b = Board()
    b.entity("cu", "Customer", ["customer_id (PK)", "name", "email"], 0, 0)
    b.entity("o", "Orders", ["order_id (PK)", "placed_at"], 2, 0)
    b.entity("pr", "Product", ["product_id (PK)", "title", "price"], 2, 1)
    b.entity("ca", "Category", ["category_id (PK)", "label"], 0, 1)
    b.rel("pl", "places", 1, 0); b.rel("ct", "contains", 2.0, 0.5); b.rel("in", "in", 1, 1)
    b.attr("q", "quantity", 3, 0.5)
    b.link("cu", "pl", "1"); b.link("pl", "o", "N")
    b.link("o", "ct", "N"); b.link("ct", "pr", "M"); b.link("ct", "q")
    b.link("ca", "in", "1"); b.link("in", "pr", "N")
    cases.append(("e-commerce: three relationships", b.shapes, {
        "customer": T(["customer_id"], ["name", "email"]),
        "orders": T(["order_id"], ["placed_at", "customer_id"], [("customer_id", "customer")]),
        "product": T(["product_id"], ["title", "price", "category_id"], [("category_id", "category")]),
        "category": T(["category_id"], ["label"]),
        "contains": T(["order_id", "product_id"], ["quantity"], [("order_id", "orders"), ("product_id", "product")]),
    }))

    b = Board()
    b.entity("e", "Employee", ["emp_id (PK)", "name"], 0, 0)
    b.rel("mg", "manages", 1, 0)
    b.link("e", "mg", "1"); b.link("mg", "e", "N")
    cases.append(("recursive 1:N (manager)", b.shapes, {
        "employee": T(["emp_id"], ["name", "manages_emp_id"], [("manages_emp_id", "employee")]),
    }))

    b = Board()
    b.entity("u", "Account", ["account_id (PK)", "handle"], 0, 0)
    b.rel("f", "follows", 1, 0)
    b.link("u", "f", "M"); b.link("f", "u", "N")
    cases.append(("recursive N:M (follows)", b.shapes, {
        "account": T(["account_id"], ["handle"]),
        "follows": T(["account_id_a", "account_id_b"], [], [("account_id_a", "account"), ("account_id_b", "account")]),
    }))

    b = Board()
    b.entity("d", "Doctor", ["doctor_id (PK)", "name"], 0, 0)
    b.entity("pa", "Patient", ["patient_id (PK)", "name"], 2, 0)
    b.entity("dr", "Drug", ["drug_id (PK)", "name"], 1, 1)
    b.rel("rx", "prescribes", 1, 0)
    b.link("d", "rx", "M"); b.link("rx", "pa", "N"); b.link("rx", "dr", "K")
    cases.append(("ternary relationship", b.shapes, {
        "doctor": T(["doctor_id"], ["name"]),
        "patient": T(["patient_id"], ["name"]),
        "drug": T(["drug_id"], ["name"]),
        "prescribes": T(["doctor_id", "patient_id", "drug_id"], [], [("doctor_id", "doctor"), ("patient_id", "patient"), ("drug_id", "drug")]),
    }))

    b = Board()
    b.entity("s", "Student", [], 0, 0)
    b.attr("a1", "student_id (PK)", 0, 1); b.attr("a2", "name", 1, 1); b.attr("a3", "email: varchar(120)", 1, 0)
    b.link("s", "a1"); b.link("s", "a2"); b.link("s", "a3")
    cases.append(("attributes drawn as ellipses", b.shapes, {
        "student": T(["student_id"], ["name", "email"]),
    }))

    b = Board()
    b.entity("h", "Hospital", ["hospital_id (PK)", "name"], 0, 0)
    b.entity("w", "Ward", ["ward_id (PK)", "label"], 2, 0)
    b.entity("bd", "Bed", ["bed_id (PK)", "status"], 4, 0)
    b.rel("r1", "contains", 1, 0); b.rel("r2", "holds", 3, 0)
    b.link("h", "r1", "1"); b.link("r1", "w", "N"); b.link("w", "r2", "1"); b.link("r2", "bd", "N")
    cases.append(("chain of 1:N", b.shapes, {
        "hospital": T(["hospital_id"], ["name"]),
        "ward": T(["ward_id"], ["label", "hospital_id"], [("hospital_id", "hospital")]),
        "bed": T(["bed_id"], ["status", "ward_id"], [("ward_id", "ward")]),
    }))

    b = Board()
    b.entity("t", "Team", ["team_id (PK)", "name"], 0, 0)
    b.entity("pl", "Player", ["player_id (PK)", "name"], 2, 0)
    b.rel("pf", "plays for", 1, 0)
    b.link("t", "pf"); b.link("pf", "pl")
    cases.append(("no cardinality drawn (must warn)", b.shapes, {
        "team": T(["team_id"], ["name"]),
        "player": T(["player_id"], ["name", "team_id"], [("team_id", "team")]),
    }))

    b = Board()
    b.entity("t", "Tag", ["label"], 0, 0)
    cases.append(("no key marked (surrogate added)", b.shapes, {
        "tag": T(["tag_id"], ["label"]),
    }))

    b = Board()
    b.entity("x", "Teacher", ["teacher_id (PK)", "name"], 0, 0)
    b.entity("y", "Class", ["class_id (PK)", "room"], 2, 0)
    b.rel("t", "teaches", 1, 0)
    b.free_link("x", "t", "1"); b.free_link("t", "y", "N")
    cases.append(("connectors with no binding (geometry only)", b.shapes, {
        "teacher": T(["teacher_id"], ["name"]),
        "class": T(["class_id"], ["room", "teacher_id"], [("teacher_id", "teacher")]),
    }))
    return cases


# ----------------------------------------------------------------- flowchart references
def flow_cases():
    cases = []
    b = Board()
    b.step("s", "Start", 0, 0, "terminator"); b.step("a", "Read a and b", 0, 1); b.step("c", "sum = a + b", 0, 2)
    b.step("p", "Print sum", 0, 3); b.step("e", "End", 0, 4, "terminator")
    for x, y in [("s", "a"), ("a", "c"), ("c", "p"), ("p", "e")]:
        b.flow(x, y)
    cases.append(("linear", b.shapes, "START\nRead a and b\nsum = a + b\nPrint sum\nEND"))

    b = Board()
    b.step("s", "Start", 0, 0, "terminator"); b.step("r", "Read x", 0, 1); b.step("d", "x > 0?", 0, 2, "diamond")
    b.step("p", "Print positive", 1, 3); b.step("n", "Print not positive", -1, 3); b.step("e", "End", 0, 4, "terminator")
    b.flow("s", "r"); b.flow("r", "d"); b.flow("d", "p", "Yes"); b.flow("d", "n", "No"); b.flow("p", "e"); b.flow("n", "e")
    cases.append(("if / else with a join", b.shapes,
                  "START\nRead x\nIF x > 0 THEN\n  Print positive\nELSE\n  Print not positive\nEND IF\nEND"))

    b = Board()
    b.step("s", "Start", 0, 0, "terminator"); b.step("r", "Read n", 0, 1); b.step("d", "n > 0?", 0, 2, "diamond")
    b.step("p", "Print n", 1, 2); b.step("m", "n = n - 1", 1, 3); b.step("e", "End", 0, 4, "terminator")
    b.flow("s", "r"); b.flow("r", "d"); b.flow("d", "p", "Yes"); b.flow("p", "m"); b.flow("m", "d"); b.flow("d", "e", "No")
    cases.append(("while loop", b.shapes,
                  "START\nRead n\nWHILE (n > 0) DO\n  Print n\n  n = n - 1\nEND WHILE\nEND"))

    b = Board()
    b.step("s", "Start", 0, 0, "terminator"); b.step("r", "Read mark", 0, 1); b.step("d1", "mark >= 40?", 0, 2, "diamond")
    b.step("d2", "mark >= 75?", 1, 3, "diamond"); b.step("f", "Print fail", -1, 3)
    b.step("di", "Print distinction", 2, 4); b.step("pa", "Print pass", 0, 4); b.step("e", "End", 0, 5, "terminator")
    b.flow("s", "r"); b.flow("r", "d1"); b.flow("d1", "d2", "Yes"); b.flow("d1", "f", "No")
    b.flow("d2", "di", "Yes"); b.flow("d2", "pa", "No"); b.flow("f", "e"); b.flow("di", "e"); b.flow("pa", "e")
    cases.append(("nested decisions", b.shapes,
                  "START\nRead mark\nIF mark >= 40 THEN\n  IF mark >= 75 THEN\n    Print distinction\n  ELSE\n    Print pass\n  END IF\nELSE\n  Print fail\nEND IF\nEND"))

    b = Board()
    b.step("s", "Start", 0, 0, "terminator"); b.step("r", "Read age", 0, 1); b.step("d", "age valid?", 0, 2, "diamond")
    b.step("u", "Print age", 0, 3); b.step("e", "End", 0, 4, "terminator")
    b.flow("s", "r"); b.flow("r", "d"); b.flow("d", "r", "No"); b.flow("d", "u", "Yes"); b.flow("u", "e")
    cases.append(("retry until valid", b.shapes, None))   # structure checked loosely: must terminate and mention the loop
    return cases


# ----------------------------------------------------------------- scoring
def norm(text: str) -> str:
    return "\n".join(l.rstrip() for l in text.strip().splitlines())


def score_er(cases, mode, dialects=("postgresql", "mysql", "sqlite")):
    rows = []
    for name, shapes, expect in cases:
        g = build_graph(shapes)
        row = {"case": name, "kind": g["kind"], "dialects_run": {}, "structure": None, "problems": []}
        for d in dialects:
            r = interpret(g, "sql", d, mode)
            row["dialects_run"][d] = r["valid"]
            row["engine"] = r["engine"]
            if d == "postgresql":
                row["notes"] = r["notes"]
                got = {t["name"]: t for t in r["schema"]}
                if set(got) != set(expect):
                    row["problems"].append(f"tables differ: got {sorted(got)}, expected {sorted(expect)}")
                for tname, exp in expect.items():
                    t = got.get(tname)
                    if not t:
                        continue
                    cols = {c["name"] for c in t["columns"]}
                    pk = sorted(c["name"] for c in t["columns"] if c["pk"])
                    fks = sorted((c["name"], c["fk"]["table"]) for c in t["columns"] if c["fk"])
                    if not set(exp["cols"]) <= cols:
                        row["problems"].append(f"{tname}: missing columns {sorted(set(exp['cols']) - cols)}")
                    if pk != exp["pk"]:
                        row["problems"].append(f"{tname}: primary key {pk}, expected {exp['pk']}")
                    if fks != exp["fks"]:
                        row["problems"].append(f"{tname}: foreign keys {fks}, expected {exp['fks']}")
        row["structure"] = not row["problems"]
        rows.append(row)
    return rows


def score_flow(cases, mode):
    rows = []
    for name, shapes, expect in cases:
        g = build_graph(shapes)
        pc = interpret(g, "pseudocode", mode=mode)
        mm = interpret(g, "mermaid", mode=mode)
        ok = True
        why = ""
        if expect is not None and norm(pc["output"]) != norm(expect):
            ok, why = False, "pseudocode differs from the expected control flow"
        if expect is None and not ("WHILE" in pc["output"] or "REPEAT" in pc["output"] or "GOTO" in pc["output"]):
            ok, why = False, "loop was not preserved"
        rows.append({"case": name, "kind": g["kind"], "pseudocode_ok": ok, "mermaid_valid": mm["valid"],
                     "engine": pc["engine"], "problem": why, "output": pc["output"]})
    return rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--llm", action="store_true", help="also score the language model path")
    a = ap.parse_args()
    modes = ["rules"] + (["llm"] if a.llm and llm_available() else [])
    if a.llm and not llm_available():
        print("ANTHROPIC_API_KEY is not set, so only the built-in rules were scored.\n")

    out = {}
    for mode in modes:
        er = score_er(er_cases(), mode)
        fl = score_flow(flow_cases(), mode)
        n_runs = sum(len(r["dialects_run"]) for r in er)
        ran = sum(sum(r["dialects_run"].values()) for r in er)
        out[mode] = {
            "er_diagrams": len(er),
            "sql_executes": f"{ran}/{n_runs}",
            "sql_executes_rate": ran / n_runs,
            "structure_matches": f"{sum(r['structure'] for r in er)}/{len(er)}",
            "structure_rate": sum(r["structure"] for r in er) / len(er),
            "flowcharts": len(fl),
            "pseudocode_matches": f"{sum(r['pseudocode_ok'] for r in fl)}/{len(fl)}",
            "mermaid_valid": f"{sum(r['mermaid_valid'] for r in fl)}/{len(fl)}",
            "er_rows": er, "flow_rows": fl,
        }
        o = out[mode]
        print(f"[{mode}] ER diagrams: {o['er_diagrams']}")
        print(f"  DDL executes without error (3 dialects each): {o['sql_executes']}")
        print(f"  Schema matches the intended structure:       {o['structure_matches']}")
        for r in er:
            flag = "ok  " if r["structure"] and all(r["dialects_run"].values()) else "FAIL"
            print(f"   {flag} {r['case']}")
            for p in r["problems"]:
                print(f"        - {p}")
        print(f"  Flowcharts: {o['flowcharts']}   pseudocode matches {o['pseudocode_matches']}   mermaid valid {o['mermaid_valid']}")
        for r in fl:
            print(f"   {'ok  ' if r['pseudocode_ok'] and r['mermaid_valid'] else 'FAIL'} {r['case']} {r['problem']}")
    RESULTS.mkdir(exist_ok=True)
    (RESULTS / "ddl_correctness.json").write_text(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()
