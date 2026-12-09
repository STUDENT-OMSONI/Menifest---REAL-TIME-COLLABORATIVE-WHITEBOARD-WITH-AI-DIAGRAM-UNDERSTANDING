"""Execute generated DDL to prove it runs, and read the resulting schema back."""
from __future__ import annotations

import re
import sqlite3
from typing import Any


def _to_sqlite(sql: str) -> str:
    """Normalise other dialects just enough for SQLite to parse the structure."""
    sql = re.sub(r"\bSERIAL\b", "INTEGER", sql, flags=re.I)
    sql = re.sub(r"\bAUTO_INCREMENT\b", "", sql, flags=re.I)
    sql = re.sub(r"\)\s*ENGINE\s*=\s*\w+[^;]*;", ");", sql, flags=re.I)
    sql = sql.replace("`", '"')
    return sql


def validate_sql(sql: str) -> dict[str, Any]:
    """Return {valid, error, schema}. Schema lists tables, columns and foreign keys."""
    conn = sqlite3.connect(":memory:")
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        # ALTER TABLE ADD CONSTRAINT is not supported by SQLite, so cyclic references
        # are checked by dropping those statements after confirming they are well-formed.
        statements = [s.strip() for s in _split(sql) if s.strip()]
        alters = [s for s in statements if re.match(r"ALTER\s+TABLE", s, re.I)]
        for s in statements:
            if s in alters:
                if not re.match(r"ALTER\s+TABLE\s+\w+\s+ADD\s+CONSTRAINT\s+\w+\s+FOREIGN KEY", s, re.I):
                    raise sqlite3.Error(f"Unsupported statement: {s[:60]}")
                continue
            conn.execute(_to_sqlite(s))
        schema = _read_schema(conn)
        return {"valid": True, "error": None, "schema": schema}
    except sqlite3.Error as exc:
        return {"valid": False, "error": str(exc), "schema": []}
    finally:
        conn.close()


def _split(sql: str) -> list[str]:
    # strip -- comments, then split on semicolons (no procedural bodies expected)
    no_comments = "\n".join(l for l in sql.splitlines() if not l.strip().startswith("--"))
    return no_comments.split(";")


def _read_schema(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    tables = [r[0] for r in conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid")]
    schema = []
    for t in tables:
        cols = []
        fk_by_col = {}
        for fk in conn.execute(f'PRAGMA foreign_key_list("{t}")'):
            fk_by_col[fk[3]] = {"table": fk[2], "column": fk[4]}
        for cid, name, ctype, notnull, _d, pk in conn.execute(f'PRAGMA table_info("{t}")'):
            cols.append({"name": name, "type": ctype, "notnull": bool(notnull),
                         "pk": bool(pk), "fk": fk_by_col.get(name)})
        schema.append({"name": t, "columns": cols})
    return schema


def validate_mermaid(text: str) -> tuple[bool, str | None]:
    body = text.strip()
    if body.startswith("erDiagram"):
        lines = [l.strip() for l in body.splitlines()]
        balanced = sum(l.endswith("{") and "--" not in l for l in lines) == sum(l == "}" for l in lines)
        return balanced, None if balanced else "Unbalanced braces in Mermaid ER output."
    if not re.match(r"(flowchart|graph)\s+(TD|TB|BT|LR|RL)\b", body):
        return False, "Mermaid output must start with 'flowchart TD' (or LR/RL/BT)."
    if body.count("[") != body.count("]") or body.count("(") != body.count(")") or body.count("{") != body.count("}"):
        return False, "Unbalanced brackets in Mermaid output."
    return True, None


def validate_query(schema_sql: str, query_sql: str) -> dict[str, Any]:
    """Validate a custom SQL query (SELECT/JOIN/INSERT/UPDATE/DELETE) against generated DDL in :memory:."""
    q = (query_sql or "").strip()
    if not q:
        return {"valid": False, "error": "Empty SQL query.", "columns": []}
    conn = sqlite3.connect(":memory:")
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        for stmt in (s.strip() for s in _split(schema_sql) if s.strip()):
            if re.match(r"ALTER\s+TABLE\s+\w+\s+ADD\s+CONSTRAINT\s+\w+\s+FOREIGN KEY", stmt, re.I):
                continue
            conn.execute(_to_sqlite(stmt))
        statements = [s.strip() for s in _split(_to_sqlite(q)) if s.strip()]
        if not statements:
            return {"valid": False, "error": "Empty SQL query.", "columns": []}
        columns: list[str] = []
        for stmt in statements:
            cur = conn.execute(stmt)
            if cur.description:
                columns = [d[0] for d in cur.description]
        return {"valid": True, "error": None, "columns": columns}
    except sqlite3.Error as exc:
        return {"valid": False, "error": str(exc), "columns": []}
    finally:
        conn.close()
