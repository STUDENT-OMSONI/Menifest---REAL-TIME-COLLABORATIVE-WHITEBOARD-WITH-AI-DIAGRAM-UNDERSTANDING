"""Database configuration, engine management, and SQLite/PostgreSQL routing."""
from __future__ import annotations

import os
import socket
import sqlite3
import struct
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

from sqlalchemy import Engine, create_engine, event, text
from sqlalchemy.orm import Session, sessionmaker

ROOT = Path(__file__).resolve().parents[2]
BACKEND_DIR = ROOT / "backend"


_ENV_MTIMES: dict[Path, int] = {}


def load_env() -> None:
    """Load environment variables from backend/.env then root .env without overriding host env."""
    for env_file in (BACKEND_DIR / ".env", ROOT / ".env"):
        try:
            mtime = env_file.stat().st_mtime_ns
        except OSError:
            continue
        if _ENV_MTIMES.get(env_file) == mtime:
            continue
        _ENV_MTIMES[env_file] = mtime
        for raw in env_file.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            os.environ.setdefault(key.strip(), val.strip().strip('"').strip("'"))


def default_sqlite_path() -> Path:
    load_env()
    data_dir = Path(os.environ.get("MANIFEST_DATA", ROOT / "data"))
    data_dir.mkdir(parents=True, exist_ok=True)
    return data_dir / "users.db"


def normalize_postgres_url(raw_url: str) -> str:
    """Convert postgresql:// or postgres:// URLs to Psycopg 3 dialect and enforce SSL."""
    url = raw_url.strip()
    if url.startswith("postgres://"):
        url = "postgresql+psycopg://" + url[len("postgres://"):]
    elif url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url[len("postgresql://"):]

    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    is_local = host in ("localhost", "127.0.0.1", "::1", "")
    params = dict(parse_qsl(parsed.query, keep_blank_values=True))
    if not is_local and "sslmode" not in params:
        params["sslmode"] = "require"
    rebuilt = parsed._replace(query=urlencode(params))
    return urlunparse(rebuilt)


def is_production() -> bool:
    return bool(
        os.environ.get("RENDER", "").strip()
        or os.environ.get("MANIFEST_ENV", "").strip().lower() == "production"
        or os.environ.get("ENVIRONMENT", "").strip().lower() == "production"
    )


def get_configured_database_url() -> str:
    """Resolve explicit database selection: production requires PostgreSQL; local dev defaults to SQLite."""
    load_env()
    raw = os.environ.get("DATABASE_URL", "").strip()
    if is_production():
        if not raw:
            raise RuntimeError("DATABASE_URL must be configured in production deployment.")
        if not raw.startswith(("postgres://", "postgresql://", "postgresql+psycopg://")):
            raise RuntimeError("Production DATABASE_URL must be a PostgreSQL connection string.")
        return normalize_postgres_url(raw)
    if raw:
        return normalize_postgres_url(raw)
    return ""


def resolve_database_url(target: Path | str | None = None) -> str:
    """Resolve explicit SQLite Path, explicit URL string, or configured default backend."""
    if isinstance(target, Path):
        target.parent.mkdir(parents=True, exist_ok=True)
        return f"sqlite:///{target.resolve().as_posix()}"
    if isinstance(target, str) and target.strip():
        s = target.strip()
        if s.startswith(("postgres://", "postgresql://", "postgresql+psycopg://")):
            return normalize_postgres_url(s)
        return s
    pg_url = get_configured_database_url()
    if pg_url:
        return pg_url
    db_file = default_sqlite_path()
    db_file.parent.mkdir(parents=True, exist_ok=True)
    return f"sqlite:///{db_file.resolve().as_posix()}"


_ENGINES: dict[str, Engine] = {}
_SESSION_FACTORIES: dict[str, sessionmaker[Session]] = {}
_INITIALIZED_SQLITE: set[str] = set()


def _sqlite_pragma_listener(dbapi_conn: Any, _connection_record: Any) -> None:
    if isinstance(dbapi_conn, sqlite3.Connection):
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA busy_timeout=5000")
        cur.execute("PRAGMA foreign_keys=ON")
        if cur.execute("PRAGMA journal_mode").fetchone()[0].lower() != "wal":
            cur.execute("PRAGMA journal_mode=WAL")
        cur.execute("PRAGMA synchronous=NORMAL")
        cur.execute("PRAGMA temp_store=MEMORY")
        cur.close()


def _query_public_dns_a(hostname: str, server: str = "8.8.8.8", timeout: float = 2.0) -> str | None:
    """Resolve an IPv4 A record via public DNS when local router/ISP DNS refuses a CNAME."""
    tx_id = os.urandom(2)
    qname = b"".join(bytes([len(p)]) + p.encode("ascii") for p in hostname.rstrip(".").split(".")) + b"\x00"
    packet = tx_id + b"\x01\x00\x00\x01\x00\x00\x00\x00\x00\x00" + qname + b"\x00\x01\x00\x01"
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.settimeout(timeout)
        sock.sendto(packet, (server, 53))
        resp, _ = sock.recvfrom(1024)
    if len(resp) < 12 or resp[:2] != tx_id:
        return None
    qdcount, ancount = struct.unpack("!HH", resp[4:8])
    offset = 12
    for _ in range(qdcount):
        while offset < len(resp):
            ln = resp[offset]
            offset += 1
            if ln == 0:
                break
            if (ln & 0xC0) == 0xC0:
                offset += 1
                break
            offset += ln
        offset += 4
    for _ in range(ancount):
        if offset >= len(resp):
            break
        if (resp[offset] & 0xC0) == 0xC0:
            offset += 2
        else:
            while offset < len(resp) and resp[offset] != 0:
                offset += 1 + resp[offset]
            offset += 1
        if offset + 10 > len(resp):
            break
        rtype, _rclass, _ttl, rdlen = struct.unpack("!HHIH", resp[offset : offset + 10])
        offset += 10
        if rtype == 1 and rdlen == 4 and offset + 4 <= len(resp):
            return socket.inet_ntoa(resp[offset : offset + 4])
        offset += rdlen
    return None


def _postgres_connect_args(url: str) -> dict[str, Any]:
    parsed = urlparse(url)
    host = parsed.hostname or ""
    port = parsed.port or 5432
    params = dict(parse_qsl(parsed.query, keep_blank_values=True))
    if not host or host in ("localhost", "127.0.0.1", "::1") or "hostaddr" in params:
        return {}
    try:
        socket.getaddrinfo(host, port)
        return {}
    except OSError:
        for dns_ip in ("8.8.8.8", "1.1.1.1", "8.8.4.4", "1.0.0.1"):
            try:
                ip = _query_public_dns_a(host, dns_ip, timeout=2.5)
                if ip:
                    return {"hostaddr": ip}
            except OSError:
                continue
        return {}


def get_engine(target: Path | str | None = None) -> Engine:
    url = resolve_database_url(target)
    engine = _ENGINES.get(url)
    if engine is not None:
        return engine

    if url.startswith("sqlite:"):
        engine = create_engine(
            url,
            connect_args={"check_same_thread": False},
            pool_pre_ping=True,
            future=True,
        )
        event.listen(engine, "connect", _sqlite_pragma_listener)
    else:
        # Neon pooled PostgreSQL engine with pre-ping, recycle, and DNS resilience
        connect_args = _postgres_connect_args(url)
        engine = create_engine(
            url,
            connect_args=connect_args,
            pool_pre_ping=True,
            pool_recycle=300,
            pool_size=5,
            max_overflow=10,
            future=True,
        )

    _ENGINES[url] = engine
    _SESSION_FACTORIES[url] = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False, future=True)
    return engine


def ensure_sqlite_schema(target: Path | str | None = None) -> Engine:
    """Auto-create schema for SQLite targets; PostgreSQL schema is managed via Alembic migrations."""
    engine = get_engine(target)
    url = str(engine.url)
    if engine.dialect.name == "sqlite" and url not in _INITIALIZED_SQLITE:
        from .models import Base

        Base.metadata.create_all(bind=engine)
        _INITIALIZED_SQLITE.add(url)
    return engine


def ensure_postgres_migrations(target: Path | str | None = None) -> None:
    """Run Alembic upgrade head only when the PostgreSQL schema is not already at head."""
    engine = get_engine(target)
    if engine.dialect.name != "postgresql":
        return

    from alembic import command
    from alembic.config import Config
    from alembic.script import ScriptDirectory
    from sqlalchemy.exc import SQLAlchemyError

    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    expected_heads = set(ScriptDirectory.from_config(cfg).get_heads())
    if not expected_heads:
        return

    current_heads: set[str] = set()
    try:
        with engine.connect() as conn:
            rows = conn.execute(text("SELECT version_num FROM alembic_version")).fetchall()
            current_heads = {row[0] for row in rows if row and row[0]}
    except SQLAlchemyError:
        current_heads = set()

    if current_heads != expected_heads:
        command.upgrade(cfg, "head")


@contextmanager
def session_scope(target: Path | str | None = None) -> Iterator[Session]:
    url = resolve_database_url(target)
    ensure_sqlite_schema(url)
    factory = _SESSION_FACTORIES[url]
    session = factory()
    try:
        yield session
        session.commit()
    except Exception:
        session.rollback()
        raise
    finally:
        session.close()


@contextmanager
def read_session_scope(target: Path | str | None = None) -> Iterator[Session]:
    """Lightweight read-only session that avoids extra COMMIT roundtrips."""
    url = resolve_database_url(target)
    ensure_sqlite_schema(url)
    factory = _SESSION_FACTORIES[url]
    session = factory()
    try:
        yield session
    finally:
        session.close()


def check_database_connection(target: Path | str | None = None) -> str:
    """Verify live database connectivity and return the active dialect ('postgresql' or 'sqlite')."""
    engine = get_engine(target)
    with engine.connect() as conn:
        conn.execute(text("SELECT 1"))
    return engine.dialect.name


def dispose_engines() -> None:
    for engine in _ENGINES.values():
        engine.dispose()
    _ENGINES.clear()
    _SESSION_FACTORIES.clear()
    _INITIALIZED_SQLITE.clear()
