"""Stage 5: semantic interpretation.

Order of preference:
  1. LLM (Gemini via GEMINI_API_KEY, or Anthropic via ANTHROPIC_API_KEY) when mode allows it,
     validated by execution. One repair attempt is made if the output does not run.
  2. Deterministic rules, which always produce something that runs.
"""
from __future__ import annotations

import json
import os
import re
from typing import Any

import httpx

from . import rules
from .validate import validate_mermaid, validate_query, validate_sql

DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite"
GEMINI_FALLBACK_MODELS = ("gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-flash-latest")
DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-5-5"
MODEL = os.environ.get("MANIFEST_MODEL", DEFAULT_ANTHROPIC_MODEL)

SYSTEM = """You convert a semantic graph extracted from a hand-drawn diagram into code.
The graph JSON has nodes (id, shape, label, bbox) and edges (source, target, label, directed).

For ER diagrams: rectangles are entities, ellipses are attributes, diamonds are relationships.
Entity rectangles may list attributes on extra lines. '(PK)' marks a primary key; 'name: type' gives a type.
Edge labels next to a diamond give cardinality (1, N, M).
Produce normalized DDL: every table gets a primary key, one-to-many becomes a foreign key on the many side,
many-to-many becomes a junction table with a composite key, attributes on a relationship move to the junction
(or the many side). Use snake_case. Create tables in dependency order. Output only portable DDL: CREATE TABLE
with PRIMARY KEY and FOREIGN KEY constraints. No INSERT statements, no explanations inside the code.

For flowcharts: terminators are start/end, rectangles are steps, diamonds are decisions with Yes/No edges.
Preserve the control flow exactly, including loops.

Reply with a single fenced code block and then, after it, up to three short bullet lines starting with '- '
listing any assumptions you had to make. Nothing else."""


QUERY_SYSTEM = """You write clean, accurate SQL queries (SELECT, JOIN, aggregate, INSERT, UPDATE, or CTE queries)
against a provided relational DDL schema.
Rules:
1. Use ONLY tables and columns that exist in the given CREATE TABLE schema.
2. Target the requested SQL dialect cleanly, keeping syntax portable where possible.
3. Reply with a single fenced ```sql code block containing the query, followed optionally by one short bullet line starting with '- ' summarizing what the query does. Nothing else."""


def _gemini_key() -> str:
    return os.environ.get("GEMINI_API_KEY", "").strip()


def _anthropic_key() -> str:
    return os.environ.get("ANTHROPIC_API_KEY", "").strip()


def llm_provider() -> str | None:
    if _gemini_key():
        return "gemini"
    if _anthropic_key():
        return "anthropic"
    return None


def active_model() -> str | None:
    prov = llm_provider()
    if prov == "gemini":
        return os.environ.get("GEMINI_MODEL", DEFAULT_GEMINI_MODEL).strip() or DEFAULT_GEMINI_MODEL
    if prov == "anthropic":
        return os.environ.get("MANIFEST_MODEL", MODEL).strip() or DEFAULT_ANTHROPIC_MODEL
    return None


def llm_available() -> bool:
    return llm_provider() is not None


def _extract(text: str) -> tuple[str, list[str]]:
    m = re.search(r"```[a-zA-Z]*\n(.*?)```", text, re.S)
    code = (m.group(1) if m else text).strip() + "\n"
    notes = [l[2:].strip() for l in text.splitlines() if l.startswith("- ")]
    return code, notes


def _call_gemini(system_prompt: str, user_prompt: str) -> str:
    key = _gemini_key()
    configured = os.environ.get("GEMINI_MODEL", "").strip()
    candidates_models = (configured,) if configured else GEMINI_FALLBACK_MODELS
    payload = {
        "systemInstruction": {"parts": [{"text": system_prompt}]},
        "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
        "generationConfig": {"temperature": 0.1, "maxOutputTokens": 4096},
    }
    res = None
    for model in candidates_models:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        res = httpx.post(url, headers={"x-goog-api-key": key, "Content-Type": "application/json"}, json=payload, timeout=30.0)
        if res.status_code != 404 or configured:
            break
    assert res is not None
    if res.status_code != 200:
        raise RuntimeError(f"Gemini API error ({res.status_code}): {res.text[:240]}")
    data = res.json()
    candidates = data.get("candidates") or []
    if not candidates:
        raise RuntimeError("Gemini API returned no candidates.")
    parts = candidates[0].get("content", {}).get("parts") or []
    text = "".join(p.get("text", "") for p in parts if isinstance(p, dict))
    if not text.strip():
        raise RuntimeError("Gemini API returned empty content.")
    return text


def _call_anthropic(system_prompt: str, user_prompt: str) -> str:
    import anthropic  # imported lazily so the app runs without the package configured

    client = anthropic.Anthropic()
    model = os.environ.get("MANIFEST_MODEL", MODEL).strip() or DEFAULT_ANTHROPIC_MODEL
    msg = client.messages.create(
        model=model,
        max_tokens=4000,
        system=system_prompt,
        messages=[{"role": "user", "content": user_prompt}],
    )
    return "".join(b.text for b in msg.content if getattr(b, "type", "") == "text")


def _ask_provider(system_prompt: str, user_prompt: str) -> str:
    prov = llm_provider()
    if prov == "gemini":
        return _call_gemini(system_prompt, user_prompt)
    if prov == "anthropic":
        return _call_anthropic(system_prompt, user_prompt)
    raise RuntimeError("No LLM API key is configured.")


def _ask_llm(graph: dict[str, Any], target: str, dialect: str, extra: str, repair: str | None = None) -> str:
    task = {
        "sql": f"Target: SQL DDL, dialect {dialect}.",
        "mermaid": ("Target: Mermaid 'erDiagram' syntax (tables with typed attributes, PK/FK tags, crow's-foot relationships)."
                    if graph.get("kind") == "er" else "Target: Mermaid 'flowchart TD' syntax."),
        "pseudocode": "Target: structured pseudocode using IF/ELSE/WHILE blocks.",
    }[target]
    content = f"{task}\n"
    if extra.strip():
        content += f"Extra instructions from the user: {extra.strip()}\n"
    content += f"\nGraph:\n{json.dumps({k: graph[k] for k in ('nodes', 'edges')}, indent=1)}"
    if repair:
        content += f"\n\nYour previous attempt failed with this error, fix it:\n{repair}"
    return _ask_provider(SYSTEM, content)


def generate_sql_query(schema_sql: str, question: str, dialect: str = "postgresql") -> dict[str, Any]:
    """Generate and validate a natural-language SQL query against the current schema DDL."""
    prov = llm_provider()
    if not prov:
        raise RuntimeError("No LLM API key configured. Set GEMINI_API_KEY in .env to generate SQL queries.")
    clean_q = (question or "").strip()
    if not clean_q:
        raise ValueError("Please describe the SQL query you want to generate.")
    clean_schema = (schema_sql or "").strip()
    if not clean_schema:
        raise ValueError("Generate a SQL schema first before writing queries.")

    prompt = (
        f"Dialect: {dialect}\n\n"
        f"Schema DDL:\n{clean_schema}\n\n"
        f"User request: {clean_q}"
    )
    raw = _ask_provider(QUERY_SYSTEM, prompt)
    query, notes = _extract(raw)
    check = validate_query(clean_schema, query)
    if not check["valid"] and check["error"]:
        repair_prompt = f"{prompt}\n\nYour previous SQL failed SQLite schema validation with:\n{check['error']}\nFix the query using only valid tables/columns from the schema."
        raw = _ask_provider(QUERY_SYSTEM, repair_prompt)
        query, notes = _extract(raw)
        check = validate_query(clean_schema, query)

    return {
        "query": query,
        "valid": check["valid"],
        "error": check["error"],
        "columns": check["columns"],
        "notes": notes,
        "provider": prov,
        "model": active_model(),
        "dialect": dialect,
    }


def _rules(graph: dict[str, Any], target: str, dialect: str) -> tuple[str, list[str]]:
    if target == "sql":
        return rules.er_to_sql(graph, dialect)
    if target == "mermaid":
        if graph.get("kind") == "er":
            return rules.er_to_mermaid(graph)
        return rules.flowchart_to_mermaid(graph), []
    return rules.flowchart_to_pseudocode(graph)


def _check(target: str, code: str) -> tuple[bool, str | None, list[dict[str, Any]]]:
    if target == "sql":
        r = validate_sql(code)
        return r["valid"], r["error"], r["schema"]
    if target == "mermaid":
        ok, err = validate_mermaid(code)
        return ok, err, []
    return bool(code.strip()), None if code.strip() else "Empty output.", []


def build_diagnostic(
    graph: dict[str, Any],
    target: str,
    dialect: str,
    output: str,
    valid: bool,
    error: str | None,
    schema: list[dict[str, Any]],
    notes: list[str],
    engine: str,
) -> dict[str, Any]:
    """Build a query-specific validation verdict & human diagnostic message."""
    dialect_name = {"postgresql": "PostgreSQL", "mysql": "MySQL", "sqlite": "SQLite"}.get(dialect, dialect)
    by_who = "language model" if engine == "llm" else "built-in rules"
    dangling = graph.get("stats", {}).get("dangling", 0)

    if not valid:
        detail = error or "Generated code could not be validated."
        return {
            "level": "bad",
            "message": f"{target.upper()} query check failed ({dialect_name}): {detail}",
        }

    if target == "sql":
        table_names = [t["name"] for t in schema]
        cols_total = sum(len(t["columns"]) for t in schema)
        fk_links = [
            f"{t['name']}.{c['name']} → {c['fk']['table']}"
            for t in schema
            for c in t["columns"]
            if c.get("fk")
        ]
        preview = ", ".join(table_names[:4]) + ("…" if len(table_names) > 4 else "")

        issues: list[str] = []
        pk_missing = sum(1 for n in notes if "no key marked" in n)
        card_guessed = sum(1 for n in notes if "no cardinality labels" in n or "Could not read the cardinality" in n)
        unconnected = sum(1 for n in notes if "not connected" in n or "no foreign keys" in n)
        dups = sum(1 for n in notes if "Duplicate column" in n)
        empty_tbls = sum(1 for n in notes if "no attributes defined" in n)
        garbled = [
            n["label"].splitlines()[0]
            for n in graph.get("nodes", [])
            if re.match(r"^(Entity\d+|relates|attribute)$", (n.get("label") or "").strip(), re.I)
            or (n.get("shape") == "diamond" and "_" in re.sub(r"[^a-zA-Z_]", "", n.get("label") or "") and len(n.get("label") or "") > 10)
        ]

        if pk_missing:
            issues.append(f"{pk_missing} table{'s' if pk_missing > 1 else ''} missing (PK)")
        if card_guessed:
            issues.append(f"{card_guessed} relationship{'s' if card_guessed > 1 else ''} missing 1/N cardinality")
        if unconnected:
            issues.append("unconnected shape or relationship")
        if dangling:
            issues.append(f"{dangling} unattached connector{'s' if dangling > 1 else ''}")
        if dups:
            issues.append(f"{dups} duplicate column{'s' if dups > 1 else ''}")
        if empty_tbls:
            issues.append(f"{empty_tbls} empty table{'s' if empty_tbls > 1 else ''}")
        if garbled:
            issues.append(f"unclear label ({garbled[0][:24]})")

        if issues or notes:
            summary = "; ".join(issues) if issues else notes[0]
            return {
                "level": "warn",
                "message": (
                    f"{dialect_name} SQL compiled for {preview or 'diagram'} "
                    f"({len(schema)} table{'s' if len(schema) != 1 else ''}, {cols_total} cols, {len(fk_links)} FK), "
                    f"with issues to review: {summary}. Written by {by_who}."
                ),
            }

        fk_text = f"{len(fk_links)} FK ({', '.join(fk_links[:2])}{'…' if len(fk_links) > 2 else ''})" if fk_links else "0 FKs"
        return {
            "level": "ok",
            "message": f"{dialect_name} SQL verified cleanly for {preview}: {cols_total} columns, {fk_text}. Written by {by_who}.",
        }

    if target == "mermaid":
        lines_n = len([l for l in output.splitlines() if l.strip()])
        if notes or dangling:
            return {
                "level": "warn",
                "message": f"Mermaid {graph.get('kind', '')} diagram compiled ({lines_n} lines), with {len(notes)} note(s) to review. Written by {by_who}.",
            }
        return {
            "level": "ok",
            "message": f"Mermaid {graph.get('kind', '')} syntax verified ({lines_n} lines, {len(graph.get('edges', []))} links). Written by {by_who}.",
        }

    loops = len(re.findall(r"\bWHILE\b", output))
    branches = len(re.findall(r"\bIF\b", output))
    if notes or dangling:
        return {
            "level": "warn",
            "message": f"Pseudocode built ({branches} branch{'es' if branches != 1 else ''}, {loops} loop{'s' if loops != 1 else ''}), with {len(notes)} note(s) to check. Written by {by_who}.",
        }
    return {
        "level": "ok",
        "message": f"Pseudocode verified ({len(graph.get('nodes', []))} steps, {branches} branch{'es' if branches != 1 else ''}, {loops} loop{'s' if loops != 1 else ''}). Written by {by_who}.",
    }


def interpret(graph: dict[str, Any], target: str, dialect: str = "postgresql",
              mode: str = "auto", instructions: str = "") -> dict[str, Any]:
    """mode: auto | llm | rules. Always returns a result; never raises for model failures."""
    use_llm = mode == "llm" or (mode == "auto" and llm_available())
    notes: list[str] = []
    engine = "rules"
    code, ok, err, schema = "", False, None, []

    if use_llm:
        if not llm_available():
            notes.append("LLM mode requested but GEMINI_API_KEY / ANTHROPIC_API_KEY is not set; used the built-in rules.")
        else:
            try:
                raw = _ask_llm(graph, target, dialect, instructions)
                code, llm_notes = _extract(raw)
                ok, err, schema = _check(target, code)
                if not ok:
                    raw = _ask_llm(graph, target, dialect, instructions, repair=err)
                    code, llm_notes = _extract(raw)
                    ok, err, schema = _check(target, code)
                if ok:
                    engine, notes = "llm", notes + llm_notes
                else:
                    notes.append(f"Model output did not validate ({err}); fell back to the built-in rules.")
            except Exception as exc:  # network, auth, rate limit
                notes.append(f"Model call failed ({type(exc).__name__}); used the built-in rules.")

    if engine != "llm":
        code, rule_notes = _rules(graph, target, dialect)
        notes += rule_notes
        ok, err, schema = _check(target, code)

    diagnostic = build_diagnostic(graph, target, dialect, code, ok, err, schema, notes, engine)
    return {"engine": engine, "target": target, "dialect": dialect, "output": code,
            "valid": ok, "error": err, "schema": schema, "notes": notes, "diagnostic": diagnostic}
