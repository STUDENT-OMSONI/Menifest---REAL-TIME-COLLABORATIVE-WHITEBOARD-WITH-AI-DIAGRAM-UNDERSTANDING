"""Tests for explicit SQLite (local) vs PostgreSQL (production) selection and failure safety."""
from __future__ import annotations

import os
import secrets
from concurrent.futures import ThreadPoolExecutor

import pytest
from sqlalchemy import delete, inspect, text
from sqlalchemy.exc import OperationalError

from app import auth, db
from app.models import BoardShare, SavedBoard, User


def test_local_sqlite_default_and_production_selection(monkeypatch, tmp_path):
    monkeypatch.delenv("RENDER", raising=False)
    monkeypatch.delenv("MANIFEST_ENV", raising=False)
    monkeypatch.delenv("ENVIRONMENT", raising=False)
    monkeypatch.setenv("DATABASE_URL", "")
    monkeypatch.setenv("MANIFEST_DATA", str(tmp_path))

    # Local dev defaults strictly to SQLite
    assert db.get_configured_database_url() == ""
    resolved_local = db.resolve_database_url(None)
    assert resolved_local.startswith("sqlite:///")
    assert db.check_database_connection(None) == "sqlite"

    # Production requires PostgreSQL DATABASE_URL and normalizes to psycopg3 + SSL
    monkeypatch.setenv("MANIFEST_ENV", "production")
    with pytest.raises(RuntimeError, match="DATABASE_URL"):
        db.get_configured_database_url()

    monkeypatch.setenv("DATABASE_URL", "postgres://user:pass@ep-demo-pooler.us-east-2.aws.neon.tech/neondb")
    prod_url = db.get_configured_database_url()
    assert prod_url.startswith("postgresql+psycopg://")
    assert "sslmode=require" in prod_url


def test_production_never_falls_back_to_sqlite_on_connection_error(monkeypatch):
    monkeypatch.setenv("MANIFEST_ENV", "production")
    monkeypatch.setenv("DATABASE_URL", "postgresql://user:pass@127.0.0.1:1/unreachable_db?sslmode=disable")
    db.dispose_engines()
    try:
        with pytest.raises(OperationalError):
            db.check_database_connection(None)
    finally:
        db.dispose_engines()


def test_optional_live_postgres_integration(monkeypatch):
    pg_url = os.environ.get("MANIFEST_TEST_DATABASE_URL", "").strip()
    if not pg_url:
        pytest.skip("Set MANIFEST_TEST_DATABASE_URL to run live PostgreSQL integration checks.")
    monkeypatch.setenv("MANIFEST_ENV", "production")
    monkeypatch.setenv("DATABASE_URL", pg_url)
    db.dispose_engines()

    assert db.check_database_connection(None) == "postgresql"
    engine = db.get_engine(None)
    insp = inspect(engine)
    assert {"users", "sessions", "saved_boards", "board_shares"}.issubset(set(insp.get_table_names()))

    suffix = secrets.token_hex(4)
    email = f"pg-opt-{suffix}@example.com"
    room = f"pg-opt-{suffix}"
    try:
        u = auth.register_user(None, "PG Opt", email, "secret123")
        shapes = [{"id": "s1", "type": "rect", "text": "Item"}]

        def save_fn(i: int) -> str:
            return auth.save_user_board(None, u["user"]["id"], room, f"Opt {i}", shapes)["title"]

        with ThreadPoolExecutor(max_workers=3) as pool:
            res = list(pool.map(save_fn, range(4)))
        assert len(res) == 4
    finally:
        with db.session_scope(None) as s:
            s.execute(delete(BoardShare).where(BoardShare.room == room))
            s.execute(delete(SavedBoard).where(SavedBoard.room == room))
            s.execute(delete(User).where(User.email == email))
        with engine.begin() as conn:
            conn.execute(text(
                "SELECT setval(pg_get_serial_sequence('users', 'id'), COALESCE((SELECT MAX(id) FROM users), 1), (SELECT COUNT(*) > 0 FROM users))"
            ))
            conn.execute(text(
                "SELECT setval(pg_get_serial_sequence('saved_boards', 'id'), COALESCE((SELECT MAX(id) FROM saved_boards), 1), (SELECT COUNT(*) > 0 FROM saved_boards))"
            ))
        db.dispose_engines()
