"""Deterministic interpretation of a semantic graph.

This is both the offline engine (no API key needed) and the safety net when the
LLM returns something that does not execute.
"""
from __future__ import annotations

import re
from collections import defaultdict, deque
from typing import Any

MANY = {"n", "m", "*", "many", "1..*", "0..*", "1..n", "0..n", "k"}

RESERVED = {
    "user", "order", "group", "select", "table", "index", "key", "check", "default",
    "references", "primary", "foreign", "column", "constraint", "from", "where",
    "values", "update", "delete", "insert", "create", "drop", "grant", "rank",
}

TYPE_WORDS = {
    "int": "INTEGER", "integer": "INTEGER", "bigint": "BIGINT", "smallint": "SMALLINT",
    "serial": "INTEGER", "text": "TEXT", "string": "VARCHAR(255)", "varchar": "VARCHAR(255)",
    "char": "CHAR(1)", "date": "DATE", "datetime": "TIMESTAMP", "timestamp": "TIMESTAMP",
    "time": "TIME", "decimal": "DECIMAL(10,2)", "numeric": "DECIMAL(10,2)",
    "float": "FLOAT", "double": "DOUBLE PRECISION", "real": "REAL",
    "bool": "BOOLEAN", "boolean": "BOOLEAN", "uuid": "UUID", "json": "JSON",
}


# ----------------------------------------------------------------- naming
def snake(text: str) -> str:
    text = re.sub(r"\(.*?\)", " ", text)
    text = re.sub(r"[^0-9A-Za-z]+", "_", text.strip())
    text = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "_", text)
    text = text.strip("_").lower()
    if not text:
        return "unnamed"
    if text[0].isdigit():
        text = "n_" + text
    return text


def table_name(text: str) -> str:
    n = snake(text)
    return n + "s" if n in RESERVED else n


def column_name(text: str) -> str:
    n = snake(text)
    return n + "_value" if n in RESERVED else n


# ----------------------------------------------------------------- types
def infer_type(name: str, hint: str | None = None) -> str:
    if hint:
        h = hint.strip().lower()
        m = re.match(r"([a-z]+)\s*(\(\s*\d+(\s*,\s*\d+)?\s*\))?", h)
        if m and m.group(1) in TYPE_WORDS:
            base = TYPE_WORDS[m.group(1)]
            if m.group(2) and base.split("(")[0] in {"VARCHAR", "CHAR", "DECIMAL"}:
                return base.split("(")[0] + re.sub(r"\s+", "", m.group(2))
            return base
    n = name.lower()
    if n == "id" or n.endswith("_id") or n.endswith("_no") or n.endswith("_number"):
        return "INTEGER"
    if n.startswith(("is_", "has_")) or n in {"active", "enabled", "verified", "paid"}:
        return "BOOLEAN"
    if n.endswith("_at") or n in {"timestamp", "created", "updated"}:
        return "TIMESTAMP"
    if "date" in n or n in {"dob", "birthday", "birthdate"}:
        return "DATE"
    if n.endswith("time"):
        return "TIME"
    if any(k in n for k in ("price", "amount", "salary", "cost", "total", "fee", "balance", "gpa")):
        return "DECIMAL(10,2)"
    if n in {"age", "year", "credits", "semester", "quantity", "qty", "count", "marks", "score",
             "rating", "capacity", "stock", "duration", "level"}:
        return "INTEGER"
    if any(k in n for k in ("description", "notes", "bio", "comment", "content", "body", "address", "summary")):
        return "TEXT"
    if "phone" in n or "mobile" in n:
        return "VARCHAR(20)"
    if n == "grade":
        return "VARCHAR(5)"
    if "email" in n:
        return "VARCHAR(255)"
    return "VARCHAR(255)"


def dialect_type(base: str, dialect: str) -> str:
    if dialect == "mysql":
        return {"INTEGER": "INT", "TIMESTAMP": "DATETIME", "BOOLEAN": "TINYINT(1)",
                "DOUBLE PRECISION": "DOUBLE", "UUID": "CHAR(36)"}.get(base, base)
    if dialect == "sqlite":
        return {"UUID": "TEXT", "JSON": "TEXT", "BIGINT": "INTEGER"}.get(base, base)
    return base  # postgresql


# ----------------------------------------------------------------- attributes
def parse_attribute(raw: str) -> dict[str, Any] | None:
    s = raw.strip()
    if not s:
        return None
    pk = False
    if re.search(r"\(\s*pk\s*\)|\bpk\b|^\*|^#|\bprimary key\b", s, re.I):
        pk = True
    unique = bool(re.search(r"\(\s*unique\s*\)|\bunique\b", s, re.I))
    required = bool(re.search(r"\(\s*(required|not null|nn)\s*\)", s, re.I))
    s = re.sub(r"\(\s*(pk|unique|fk|required|not null|nn)\s*\)|\bprimary key\b|\bunique\b|\bpk\b", " ", s, flags=re.I)
    s = s.lstrip("*#").strip()
    hint = None
    if ":" in s:
        s, hint = [p.strip() for p in s.split(":", 1)]
    else:
        parts = s.split()
        if len(parts) > 1 and parts[-1].split("(")[0].lower() in TYPE_WORDS:
            hint = parts[-1]
            s = " ".join(parts[:-1])
    if not s:
        return None
    name = column_name(s)
    return {"name": name, "type": infer_type(name, hint), "pk": pk, "unique": unique, "required": required}


def is_many(label: str) -> bool:
    return label.strip().lower() in MANY


def is_one(label: str) -> bool:
    return label.strip().lower() in {"1", "one", "0..1", "1..1"}


# ----------------------------------------------------------------- ER -> tables
class Table:
    def __init__(self, name: str, node_id: str | None = None):
        self.name = name
        self.node_id = node_id
        self.columns: list[dict[str, Any]] = []
        self.fks: list[dict[str, Any]] = []

    def has(self, col: str) -> bool:
        return any(c["name"] == col for c in self.columns)

    def add(self, col: dict[str, Any]) -> None:
        if not self.has(col["name"]):
            self.columns.append(col)

    @property
    def pk(self) -> list[dict[str, Any]]:
        return [c for c in self.columns if c["pk"]]


def er_to_tables(graph: dict[str, Any]) -> tuple[list[Table], list[str]]:
    warnings: list[str] = []
    nodes = {n["id"]: n for n in graph["nodes"]}
    adj: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for e in graph["edges"]:
        adj[e["source"]].append(e)
        adj[e["target"]].append(e)

    def other(e: dict[str, Any], nid: str) -> str:
        return e["target"] if e["source"] == nid else e["source"]

    tables: dict[str, Table] = {}
    used_names: set[str] = set()

    # 1. entities
    for n in graph["nodes"]:
        if n["shape"] != "rect":
            continue
        lines = n["label"].splitlines() or ["Entity"]
        name = table_name(lines[0])
        if name in used_names:
            warnings.append(f"Two entities are named '{lines[0]}'; the second was renamed.")
            name += "_2"
        used_names.add(name)
        t = Table(name, n["id"])
        for line in lines[1:]:
            a = parse_attribute(line)
            if a:
                if t.has(a["name"]):
                    warnings.append(f"Duplicate column '{a['name']}' in '{t.name}' was skipped.")
                else:
                    t.add({**a, "nullable": not (a["pk"] or a["required"])})
        tables[n["id"]] = t

    # 2. attribute ellipses attached to entities
    for n in graph["nodes"]:
        if n["shape"] != "ellipse":
            continue
        owners = [other(e, n["id"]) for e in adj[n["id"]] if nodes[other(e, n["id"])]["shape"] in {"rect", "diamond"}]
        a = parse_attribute(n["label"])
        if not a:
            continue
        rect_owner = next((o for o in owners if nodes[o]["shape"] == "rect"), None)
        if rect_owner:
            tables[rect_owner].add({**a, "nullable": not (a["pk"] or a["required"])})
        elif not owners:
            warnings.append(f"Attribute '{n['label']}' is not connected to any entity and was ignored.")

    # 3. give every entity a primary key
    for t in tables.values():
        if not t.pk:
            if t.has("id"):
                for c in t.columns:
                    if c["name"] == "id":
                        c["pk"], c["nullable"] = True, False
            else:
                t.columns.insert(0, {"name": f"{t.name}_id", "type": "INTEGER", "pk": True,
                                     "unique": False, "nullable": False, "synthetic": True})
                warnings.append(f"'{t.name}' had no key marked; added surrogate key {t.name}_id. "
                                "Mark one with (PK) to choose your own.")
        for c in t.columns:
            if c["pk"]:
                c["nullable"] = False

    # 4. relationships
    ordered: list[Table] = list(tables.values())
    for n in graph["nodes"]:
        if n["shape"] != "diamond":
            continue
        rel_name = snake(n["label"]) if n["label"].strip() else ""
        legs = []
        for e in adj[n["id"]]:
            o = other(e, n["id"])
            if o in tables:
                legs.append((tables[o], e["label"]))
        rel_attrs = []
        for e in adj[n["id"]]:
            o = other(e, n["id"])
            if nodes[o]["shape"] == "ellipse":
                a = parse_attribute(nodes[o]["label"])
                if a:
                    rel_attrs.append({**a, "pk": False, "nullable": True})
        if not legs:
            warnings.append(f"Relationship '{n['label'] or '(unnamed)'}' is not connected to an entity.")
            continue
        if len(legs) == 1:
            legs = [legs[0], legs[0]]  # recursive relationship
        _apply_relationship(ordered, legs, rel_name, rel_attrs, warnings)

    # 5. direct entity-to-entity lines (e.g. Crow's-foot / imported schema diagrams without diamonds)
    for e in graph["edges"]:
        s_id, t_id = e["source"], e["target"]
        if s_id not in tables or t_id not in tables:
            continue
        ta, tb = tables[s_id], tables[t_id]
        lbl = e["label"].strip()
        la, lb = "", ""
        if ":" in lbl:
            la, lb = [p.strip() for p in lbl.split(":", 1)]
        elif lbl:
            la, lb = "1", lbl
        else:
            # Infer parent -> child direction when one table already declares a FK column matching the other's PK.
            ta_pks = {c["name"] for c in ta.pk}
            tb_pks = {c["name"] for c in tb.pk}
            if any(c["name"] in ta_pks and not c["pk"] for c in tb.columns):
                la, lb = "1", "N"
            elif any(c["name"] in tb_pks and not c["pk"] for c in ta.columns):
                la, lb = "N", "1"
        _apply_relationship(ordered, [(ta, la), (tb, lb)], "", [], warnings)

    # 6. flag isolated multi-table schemas or empty tables
    if len(ordered) > 1 and not any(t.fks for t in ordered):
        warnings.append(
            f"Generated {len(ordered)} independent tables ({', '.join(t.name for t in ordered[:4])}) with no foreign keys — connect relationships between entities."
        )
    for t in ordered:
        if len(t.columns) == 1 and t.columns[0].get("synthetic"):
            warnings.append(f"Table '{t.name}' has no attributes defined besides surrogate key {t.columns[0]['name']}.")

    return ordered, warnings


def _fk_columns(parent: Table, prefix: str, taken: set[str] | None = None) -> list[dict[str, Any]]:
    """Foreign-key columns referencing `parent`.

    Reuses the parent's own key name (course.dept_id -> department.dept_id), which is what a person
    would write. The prefix is only added when that name is already taken in the child table.
    """
    taken = taken or set()
    cols = []
    for pk in parent.pk:
        nm = pk["name"]
        if nm == "id":                       # a bare "id" is meaningless in another table
            nm = f"{prefix}_id"
        if nm in taken:
            nm = f"{prefix}_{pk['name']}" if not pk["name"].startswith(prefix) else f"{prefix}_ref_{pk['name']}"
        cols.append({"name": nm, "type": pk["type"], "pk": False, "unique": False,
                     "nullable": True, "ref": (parent.name, pk["name"])})
    return cols


def _attach_fk(child: Table, parent: Table, prefix: str, *, unique: bool, required: bool = False) -> None:
    cols = _fk_columns(parent, prefix, {c['name'] for c in child.columns})
    # If the child table already declared this non-PK column explicitly (e.g. "user_id (FK)"), bind it directly.
    if len(cols) == 1:
        pk_name = cols[0]["ref"][1]
        existing_name = next(
            (n for n in (pk_name, f"{prefix}_{pk_name}") if child.has(n) and not any(c["name"] == n and c["pk"] for c in child.columns)),
            None,
        )
        if existing_name:
            if not any(f["cols"] == [existing_name] and f["ref_table"] == parent.name for f in child.fks):
                child.fks.append({"cols": [existing_name], "ref_table": parent.name, "ref_cols": [pk_name]})
            return
    for c in cols:
        while child.has(c["name"]):
            c["name"] += "_2"
        c["unique"] = unique and len(cols) == 1
        c["nullable"] = not required
        child.columns.append(c)
    child.fks.append({"cols": [c["name"] for c in cols], "ref_table": parent.name,
                      "ref_cols": [c["ref"][1] for c in cols]})


def _apply_relationship(tables: list[Table], legs: list[tuple[Table, str]], rel_name: str,
                        rel_attrs: list[dict[str, Any]], warnings: list[str]) -> None:
    label = rel_name or "relationship"
    if len(legs) > 2:
        _junction(tables, [t for t, _ in legs], rel_name or "_".join(t.name for t, _ in legs), rel_attrs)
        warnings.append(f"'{label}' joins {len(legs)} entities; created one junction table for it.")
        return

    (a, la), (b, lb) = legs
    a_many, b_many = is_many(la), is_many(lb)
    a_one, b_one = is_one(la), is_one(lb)

    if a is b:  # recursive
        if a_many and b_many:
            _junction(tables, [a, a], rel_name or f"{a.name}_link", rel_attrs, self_ref=True)
        else:
            _attach_fk(a, a, rel_name or "parent", unique=False)
            for c in rel_attrs:
                a.add(c)
        return

    if a_many and b_many:
        _junction(tables, [a, b], rel_name or f"{a.name}_{b.name}", rel_attrs)
        return

    if not (la.strip() or lb.strip()):
        warnings.append(f"Relationship '{label}' between '{a.name}' and '{b.name}' has no cardinality labels. "
                        f"Assumed one {a.name} to many {b.name}. Label the connectors 1 / N to change this.")
        a_one, b_many = True, True
    elif a_one and b_many or (a_one and not lb.strip()):
        b_many = True
    elif b_one and a_many or (b_one and not la.strip()):
        a_many = True
    elif a_many and not lb.strip():
        b_one = True
    elif b_many and not la.strip():
        a_one = True

    if a_one and b_many:
        parent, child = a, b
    elif b_one and a_many:
        parent, child = b, a
    elif a_one and b_one:
        parent, child = a, b
        _attach_fk(child, parent, parent.name, unique=True)
        for c in rel_attrs:
            child.add(c)
        return
    else:
        warnings.append(f"Could not read the cardinality of '{label}'; assumed one {a.name} to many {b.name}.")
        parent, child = a, b
    _attach_fk(child, parent, parent.name, unique=False)
    for c in rel_attrs:
        child.add(c)


def _junction(tables: list[Table], parents: list[Table], name: str,
              rel_attrs: list[dict[str, Any]], self_ref: bool = False) -> None:
    t = Table(table_name(name))
    taken = {x.name for x in tables}
    while t.name in taken:
        t.name += "_x"
    seen: dict[str, int] = defaultdict(int)
    for p in parents:
        seen[p.name] += 1
        prefix = p.name
        cols = _fk_columns(p, prefix, {c['name'] for c in t.columns})
        for c in cols:
            if self_ref:   # both ends are the same table: tell them apart as <key>_a and <key>_b
                c["name"] = f"{c['ref'][1]}_{'a' if seen[p.name] == 1 else 'b'}"
            c["pk"], c["nullable"] = True, False
            t.columns.append(c)
        t.fks.append({"cols": [c["name"] for c in cols], "ref_table": p.name,
                      "ref_cols": [c["ref"][1] for c in cols]})
    for c in rel_attrs:
        t.add(c)
    tables.append(t)


def _order(tables: list[Table]) -> list[Table]:
    by_name = {t.name: t for t in tables}
    done: list[Table] = []
    state: dict[str, int] = {}

    def visit(t: Table) -> None:
        if state.get(t.name) == 2:
            return
        if state.get(t.name) == 1:
            return
        state[t.name] = 1
        for fk in t.fks:
            if fk["ref_table"] != t.name and fk["ref_table"] in by_name:
                visit(by_name[fk["ref_table"]])
        state[t.name] = 2
        done.append(t)

    for t in tables:
        visit(t)
    return done


def tables_to_sql(tables: list[Table], dialect: str = "postgresql") -> str:
    out: list[str] = []
    deferred: list[str] = []
    positions = {t.name: i for i, t in enumerate(_order(tables))}
    for t in _order(tables):
        lines = []
        for c in t.columns:
            ty = dialect_type(c["type"], dialect)
            auto = ""
            if c["pk"] and len(t.pk) == 1 and c["type"] == "INTEGER" and not c.get("ref"):
                if dialect == "postgresql":
                    ty = "SERIAL"
                elif dialect == "mysql":
                    auto = " AUTO_INCREMENT"
            piece = f"  {c['name']} {ty}{auto}"
            if not c["nullable"]:
                piece += " NOT NULL"
            if c["unique"] and not c["pk"]:
                piece += " UNIQUE"
            lines.append(piece)
        if t.pk:
            lines.append(f"  PRIMARY KEY ({', '.join(c['name'] for c in t.pk)})")
        for fk in t.fks:
            cname = f"fk_{t.name}_{fk['cols'][0]}"
            clause = (f"  CONSTRAINT {cname} FOREIGN KEY ({', '.join(fk['cols'])}) "
                      f"REFERENCES {fk['ref_table']} ({', '.join(fk['ref_cols'])})")
            if positions.get(fk["ref_table"], -1) > positions[t.name]:
                deferred.append(f"ALTER TABLE {t.name} ADD {clause.strip()};")
            else:
                lines.append(clause)
        out.append(f"CREATE TABLE {t.name} (\n" + ",\n".join(lines) + "\n);")
    out.extend(deferred)
    return "\n\n".join(out) + "\n"


def tables_to_mermaid(tables: list[Table]) -> str:
    """Mermaid erDiagram: one block per table, one line per foreign key."""
    out = ["erDiagram"]
    for t in _order(tables):
        out.append(f"  {t.name} {{")
        fk_cols = {c for fk in t.fks for c in fk["cols"]}
        for c in t.columns:
            base = re.match(r"[A-Za-z]+", c["type"]).group(0).lower()
            tags = ", ".join(x for x, on in (("PK", c["pk"]), ("FK", c["name"] in fk_cols), ("UK", c["unique"] and not c["pk"])) if on)
            out.append(f"    {base} {c['name']}{' ' + tags if tags else ''}")
        out.append("  }")
    by_name = {t.name: t for t in tables}
    for t in _order(tables):
        for fk in t.fks:
            child_cols = [c for c in t.columns if c["name"] in fk["cols"]]
            in_pk = all(c["pk"] for c in child_cols)       # junction leg: each parent has many rows here
            one_to_one = len(child_cols) == 1 and child_cols[0]["unique"]
            optional = any(c["nullable"] for c in child_cols)
            right = "o|" if one_to_one and optional else "||" if one_to_one else "o{" if True else ""
            left = "o|" if optional and not in_pk else "||"
            out.append(f'  {fk["ref_table"]} {left}--{right} {t.name} : "{fk["cols"][0]}"')
    return "\n".join(out) + "\n"


def er_to_mermaid(graph: dict[str, Any]) -> tuple[str, list[str]]:
    tables, warnings = er_to_tables(graph)
    if not tables:
        return "erDiagram\n", ["No entity rectangles were found on the board."]
    return tables_to_mermaid(tables), warnings


def er_to_sql(graph: dict[str, Any], dialect: str = "postgresql") -> tuple[str, list[str]]:
    tables, warnings = er_to_tables(graph)
    if not tables:
        return "-- No entities found. Draw rectangles for entities and connect them through diamonds.\n", \
            ["No entity rectangles were found on the board."]
    return tables_to_sql(tables, dialect), warnings


# ----------------------------------------------------------------- flowcharts
def _fc_indexes(graph: dict[str, Any]):
    nodes = {n["id"]: n for n in graph["nodes"]}
    out: dict[str, list[dict[str, Any]]] = defaultdict(list)
    inc: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for e in graph["edges"]:
        out[e["source"]].append(e)
        inc[e["target"]].append(e)
    return nodes, out, inc


def flowchart_to_mermaid(graph: dict[str, Any], direction: str = "TD") -> str:
    ids = {n["id"]: f"n{i + 1}" for i, n in enumerate(graph["nodes"])}

    def esc(t: str) -> str:
        return (t.replace('"', "'").replace("\n", "<br/>")) or " "

    lines = [f"flowchart {direction}"]
    for n in graph["nodes"]:
        i, t = ids[n["id"]], esc(n["label"])
        shape = {"terminator": f'{i}(["{t}"])', "diamond": f'{i}{{"{t}"}}',
                 "connector": f'{i}(("{t}"))', "ellipse": f'{i}(["{t}"])'}.get(n["shape"], f'{i}["{t}"]')
        lines.append("  " + shape)
    for e in graph["edges"]:
        s, t = ids[e["source"]], ids[e["target"]]
        arrow = "-->" if e["directed"] else "---"
        lines.append(f"  {s} {arrow}|{esc(e['label'])}| {t}" if e["label"] else f"  {s} {arrow} {t}")
    return "\n".join(lines) + "\n"


def flowchart_to_pseudocode(graph: dict[str, Any]) -> tuple[str, list[str]]:
    nodes, out, inc = _fc_indexes(graph)
    warnings: list[str] = []
    if not nodes:
        return "// Nothing to translate yet.\n", ["The board has no flowchart shapes."]

    starts = [n for n in graph["nodes"] if n["shape"] == "terminator"
              and re.match(r"(start|begin)", n["label"].strip(), re.I)]
    if not starts:
        starts = [n for n in graph["nodes"] if not inc[n["id"]]]
    if not starts:
        starts = [graph["nodes"][0]]
    if len(starts) > 1:
        warnings.append("More than one possible start; used the first.")
    start = starts[0]["id"]

    def reach(frm: str, target: str) -> bool:
        seen, q = set(), deque([frm])
        while q:
            x = q.popleft()
            if x == target:
                return True
            if x in seen:
                continue
            seen.add(x)
            q.extend(e["target"] for e in out[x])
        return False

    def first_common(a: str, b: str) -> str | None:
        def order(x: str) -> list[str]:
            seen, q, res = set(), deque([x]), []
            while q:
                y = q.popleft()
                if y in seen:
                    continue
                seen.add(y)
                res.append(y)
                q.extend(e["target"] for e in out[y])
            return res
        sb = set(order(b))
        for y in order(a):
            if y in sb:
                return y
        return None

    lines: list[str] = []
    emitted: set[str] = set()

    def cond(label: str) -> str:
        return label.strip().rstrip("?").strip() or "condition"

    def branch(d: str, words: set[str]) -> dict[str, Any] | None:
        for e in out[d]:
            if e["label"].strip().lower() in words:
                return e
        return None

    def emit(nid: str | None, indent: int, stop: str | None) -> None:
        pad = "  " * indent
        while nid and nid != stop:
            n = nodes[nid]
            if nid in emitted and n["shape"] != "terminator":
                lines.append(f"{pad}GOTO \"{n['label'].splitlines()[0] if n['label'] else nid}\"")
                return
            emitted.add(nid)
            label = n["label"].replace("\n", " ").strip()
            if n["shape"] == "terminator":
                lines.append(f"{pad}{'START' if re.match(r'(start|begin)', label, re.I) else 'END' if re.match(r'(end|stop|finish)', label, re.I) else label.upper()}")
                if not out[nid]:
                    return
                nid = out[nid][0]["target"]
                continue
            if n["shape"] == "diamond":
                yes = branch(nid, {"yes", "y", "true", "t"})
                no = branch(nid, {"no", "false", "f"})
                outs = out[nid]
                if not yes and not no and len(outs) >= 2:
                    yes, no = outs[0], outs[1]
                elif yes and not no and len(outs) > 1:
                    no = next(e for e in outs if e is not yes)
                elif no and not yes and len(outs) > 1:
                    yes = next(e for e in outs if e is not no)
                if not yes and not no:
                    lines.append(f"{pad}// decision '{label}' has no outgoing branches")
                    return
                yt = yes["target"] if yes else None
                nt = no["target"] if no else None
                y_loops = bool(yt) and reach(yt, nid)
                n_loops = bool(nt) and reach(nt, nid)
                if y_loops != n_loops and yt and nt:
                    body, exit_, positive = (yt, nt, True) if y_loops else (nt, yt, False)
                    lines.append(f"{pad}WHILE {'' if positive else 'NOT '}({cond(label)}) DO")
                    emit(body, indent + 1, nid)
                    lines.append(f"{pad}END WHILE")
                    nid = exit_
                    continue
                join = first_common(yt, nt) if yt and nt else None
                lines.append(f"{pad}IF {cond(label)} THEN")
                emit(yt, indent + 1, join)
                if nt and nt != join:
                    lines.append(f"{pad}ELSE")
                    emit(nt, indent + 1, join)
                lines.append(f"{pad}END IF")
                nid = join
                continue
            lines.append(f"{pad}{label}")
            nid = out[nid][0]["target"] if out[nid] else None
            if len(out[n["id"]]) > 1:
                warnings.append(f"'{label}' has several outgoing arrows; followed only the first.")

    emit(start, 0, None)
    unseen = [n["label"] for n in graph["nodes"] if n["id"] not in emitted]
    if unseen:
        warnings.append("Not reachable from the start: " + ", ".join(f"'{u}'" for u in unseen[:5]))
    return "\n".join(lines) + "\n", warnings
