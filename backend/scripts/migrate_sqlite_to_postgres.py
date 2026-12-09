"""Idempotent, non-destructive SQLite -> PostgreSQL data migration for Manifest.

Usage:
    python backend/scripts/migrate_sqlite_to_postgres.py
"""
from __future__ import annotations

import argparse
import json
import sqlite3
import sys
import time
from pathlib import Path

from sqlalchemy import text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

BACKEND_DIR = Path(__file__).resolve().parents[1]
ROOT = BACKEND_DIR.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import db  # noqa: E402
from app.models import BoardShare, OAuthCode, OAuthState, SavedBoard, User, UserSession  # noqa: E402


def create_sqlite_backup(sqlite_path: Path) -> Path:
    stamp = time.strftime("%Y%m%d-%H%M%S")
    backup_path = sqlite_path.with_name(f"{sqlite_path.name}.backup-{stamp}")
    src = sqlite3.connect(f"file:{sqlite_path.resolve().as_posix()}?mode=ro", uri=True)
    dst = sqlite3.connect(backup_path)
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
    return backup_path


def _table_exists(con: sqlite3.Connection, table: str) -> bool:
    row = con.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (table,)
    ).fetchone()
    return row is not None


def _parse_json(raw: object, default: object) -> object:
    if isinstance(raw, str):
        try:
            return json.loads(raw)
        except ValueError:
            return default
    return raw if raw is not None else default


def _sync_sequence(session: Session, table: str, col: str = "id") -> None:
    session.execute(
        text(
            f"SELECT setval(pg_get_serial_sequence(:tbl, :col), "
            f"COALESCE((SELECT MAX({col}) FROM {table}), 1), "
            f"(SELECT COUNT(*) > 0 FROM {table}))"
        ),
        {"tbl": table, "col": col},
    )


def _count(session: Session, table: str) -> int:
    return int(session.execute(text(f"SELECT COUNT(*) FROM {table}")).scalar() or 0)


def migrate(sqlite_path: Path) -> dict[str, dict[str, int]]:
    if not sqlite_path.is_file():
        raise FileNotFoundError(f"SQLite file not found: {sqlite_path}")

    engine = db.get_engine(None)
    if engine.dialect.name != "postgresql":
        raise RuntimeError("DATABASE_URL must point to PostgreSQL before running data migration.")

    backup_path = create_sqlite_backup(sqlite_path)
    print(f"Created read-only SQLite backup: {backup_path}")

    src = sqlite3.connect(f"file:{sqlite_path.resolve().as_posix()}?mode=ro", uri=True)
    src.row_factory = sqlite3.Row
    stats: dict[str, dict[str, int]] = {}
    now = int(time.time())

    try:
        with Session(engine, future=True) as session:
            user_id_map: dict[int, int] = {}

            # 1. Users
            u_before = _count(session, "users")
            u_src = src.execute(
                "SELECT id, name, email, color, password_hash, google_sub, created_at FROM users ORDER BY id"
            ).fetchall() if _table_exists(src, "users") else []
            for r in u_src:
                session.execute(
                    pg_insert(User)
                    .values(
                        id=r["id"],
                        name=r["name"],
                        email=r["email"].strip().lower(),
                        color=r["color"],
                        password_hash=r["password_hash"] or "",
                        google_sub=r["google_sub"],
                        created_at=r["created_at"],
                    )
                    .on_conflict_do_nothing()
                )
                target_id = session.execute(
                    text("SELECT id FROM users WHERE email = :email"),
                    {"email": r["email"].strip().lower()},
                ).scalar_one()
                user_id_map[int(r["id"])] = int(target_id)
            _sync_sequence(session, "users")
            stats["users"] = {"source": len(u_src), "inserted": _count(session, "users") - u_before}

            # 2. Sessions (active only)
            s_before = _count(session, "sessions")
            s_src = src.execute(
                "SELECT token, user_id, expires_at FROM sessions WHERE expires_at >= ?", (now,)
            ).fetchall() if _table_exists(src, "sessions") else []
            for r in s_src:
                uid = user_id_map.get(int(r["user_id"]))
                if uid is None:
                    continue
                session.execute(
                    pg_insert(UserSession)
                    .values(token=r["token"], user_id=uid, expires_at=r["expires_at"])
                    .on_conflict_do_nothing(index_elements=[UserSession.token])
                )
            stats["sessions"] = {"source_active": len(s_src), "inserted": _count(session, "sessions") - s_before}

            # 3. Saved boards
            b_before = _count(session, "saved_boards")
            b_src = src.execute(
                "SELECT id, user_id, room, title, shapes_json, last_query, last_target, last_dialect, updated_at "
                "FROM saved_boards ORDER BY id"
            ).fetchall() if _table_exists(src, "saved_boards") else []
            for r in b_src:
                uid = user_id_map.get(int(r["user_id"]))
                if uid is None:
                    continue
                shapes = _parse_json(r["shapes_json"], [])
                session.execute(
                    pg_insert(SavedBoard)
                    .values(
                        id=r["id"],
                        user_id=uid,
                        room=r["room"],
                        title=r["title"],
                        shapes_json=shapes if isinstance(shapes, list) else [],
                        last_query=r["last_query"] or "",
                        last_target=r["last_target"] or "",
                        last_dialect=r["last_dialect"] or "",
                        updated_at=r["updated_at"],
                    )
                    .on_conflict_do_nothing()
                )
            _sync_sequence(session, "saved_boards")
            stats["saved_boards"] = {"source": len(b_src), "inserted": _count(session, "saved_boards") - b_before}

            # 4. Board shares
            sh_before = _count(session, "board_shares")
            sh_src = src.execute(
                "SELECT room, owner_id, access_mode, link_role, updated_at FROM board_shares"
            ).fetchall() if _table_exists(src, "board_shares") else []
            for r in sh_src:
                owner_id = user_id_map.get(int(r["owner_id"]))
                if owner_id is None:
                    continue
                session.execute(
                    pg_insert(BoardShare)
                    .values(
                        room=r["room"],
                        owner_id=owner_id,
                        access_mode=r["access_mode"],
                        link_role=r["link_role"],
                        updated_at=r["updated_at"],
                    )
                    .on_conflict_do_nothing(index_elements=[BoardShare.room])
                )
            stats["board_shares"] = {"source": len(sh_src), "inserted": _count(session, "board_shares") - sh_before}

            # 5. OAuth states & codes (non-expired)
            st_before = _count(session, "oauth_states")
            st_src = src.execute(
                "SELECT state, redirect_uri, origin, next_hash, expires_at FROM oauth_states WHERE expires_at >= ?",
                (now,),
            ).fetchall() if _table_exists(src, "oauth_states") else []
            for r in st_src:
                session.execute(
                    pg_insert(OAuthState)
                    .values(
                        state=r["state"],
                        redirect_uri=r["redirect_uri"],
                        origin=r["origin"],
                        next_hash=r["next_hash"] or "",
                        expires_at=r["expires_at"],
                    )
                    .on_conflict_do_nothing(index_elements=[OAuthState.state])
                )
            stats["oauth_states"] = {"source_active": len(st_src), "inserted": _count(session, "oauth_states") - st_before}

            cd_before = _count(session, "oauth_codes")
            cd_src = src.execute(
                "SELECT code, payload_json, expires_at FROM oauth_codes WHERE expires_at >= ?", (now,)
            ).fetchall() if _table_exists(src, "oauth_codes") else []
            for r in cd_src:
                payload = _parse_json(r["payload_json"], {})
                session.execute(
                    pg_insert(OAuthCode)
                    .values(
                        code=r["code"],
                        payload_json=payload if isinstance(payload, dict) else {},
                        expires_at=r["expires_at"],
                    )
                    .on_conflict_do_nothing(index_elements=[OAuthCode.code])
                )
            stats["oauth_codes"] = {"source_active": len(cd_src), "inserted": _count(session, "oauth_codes") - cd_before}

            session.commit()
    finally:
        src.close()

    return stats


def main() -> None:
    parser = argparse.ArgumentParser(description="Migrate Manifest data from SQLite to PostgreSQL.")
    parser.add_argument(
        "--sqlite-path",
        type=Path,
        default=ROOT / "data" / "users.db",
        help="Path to source SQLite users.db (read-only).",
    )
    args = parser.parse_args()
    stats = migrate(args.sqlite_path)
    print("Migration complete:")
    for table, info in stats.items():
        print(f"  {table}: {info}")


if __name__ == "__main__":
    main()
