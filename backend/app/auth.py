"""SQLAlchemy-backed user accounts, sessions, saved boards, sharing, and OAuth persistence."""
from __future__ import annotations

import hashlib
import hmac
import json
import re
import secrets
import threading
import time
from pathlib import Path
from typing import Any

from sqlalchemy import case, delete, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .db import read_session_scope, session_scope
from .models import BoardShare, OAuthCode, OAuthState, SavedBoard, User, UserSession

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
DEFAULT_COLOR = "#B4441E"
PALETTE = ("#B4441E", "#0F766E", "#A3358B", "#2F6B1F", "#8A5A00", "#B0213F", "#3C4A99")
SESSION_TTL = 60 * 60 * 24 * 30  # 30 days

DBTarget = Path | str | None
_SESSION_CACHE_TTL = 15.0
_SESSION_CACHE_MAX = 512
_SESSION_CACHE: dict[tuple[str, str], tuple[dict[str, Any], int, float]] = {}
_SESSION_CACHE_LOCK = threading.Lock()


def _db_cache_key(db_path: DBTarget) -> str:
    return str(db_path) if db_path is not None else "__default__"


def _evict_session_token(db_path: DBTarget, token: str) -> None:
    if not token:
        return
    key = (_db_cache_key(db_path), token)
    with _SESSION_CACHE_LOCK:
        _SESSION_CACHE.pop(key, None)


def _evict_user_sessions(db_path: DBTarget, user_id: int) -> None:
    db_key = _db_cache_key(db_path)
    with _SESSION_CACHE_LOCK:
        stale = [k for k, (u, _, _) in _SESSION_CACHE.items() if k[0] == db_key and u.get("id") == user_id]
        for k in stale:
            _SESSION_CACHE.pop(k, None)


def _dialect_insert(session: Session, model: Any):
    name = session.get_bind().dialect.name
    return pg_insert(model) if name == "postgresql" else sqlite_insert(model)


def _hash_password(password: str, salt: bytes | None = None) -> str:
    s = salt or secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), s, 120_000)
    return f"{s.hex()}:{dk.hex()}"


def _verify_password(password: str, stored: str) -> bool:
    try:
        salt_hex, dk_hex = stored.split(":", 1)
        expected = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), 120_000)
        return hmac.compare_digest(expected.hex(), dk_hex)
    except ValueError:
        return False


def _user_dict(user: User) -> dict[str, Any]:
    return {"id": user.id, "name": user.name, "email": user.email, "color": user.color}


def _decode_shapes(raw: Any) -> list[dict[str, Any]]:
    if isinstance(raw, str):
        try:
            parsed = json.loads(raw)
            return parsed if isinstance(parsed, list) else []
        except ValueError:
            return []
    return list(raw) if isinstance(raw, list) else []


def _decode_payload(raw: Any) -> dict[str, Any] | None:
    if isinstance(raw, str):
        try:
            parsed = json.loads(raw)
            return parsed if isinstance(parsed, dict) else None
        except ValueError:
            return None
    return dict(raw) if isinstance(raw, dict) else None


def _board_dict(board: SavedBoard) -> dict[str, Any]:
    return {
        "room": board.room,
        "title": board.title,
        "shapes": _decode_shapes(board.shapes_json),
        "last_query": board.last_query or "",
        "last_target": board.last_target or "",
        "last_dialect": board.last_dialect or "",
        "updated_at": board.updated_at,
    }


def _issue_token(session: Session, user_id: int) -> str:
    token = secrets.token_urlsafe(32)
    session.add(UserSession(token=token, user_id=user_id, expires_at=int(time.time()) + SESSION_TTL))
    session.flush()
    return token


def register_user(db_path: DBTarget, name: str, email: str, password: str, color: str = DEFAULT_COLOR) -> dict[str, Any]:
    clean_name = name.strip()
    clean_email = email.strip().lower()
    if len(clean_name) < 2 or len(clean_name) > 40:
        raise ValueError("Please enter a display name (2 to 40 characters).")
    if not EMAIL_RE.match(clean_email):
        raise ValueError("Please enter a valid email address.")
    if len(password) < 6:
        raise ValueError("Password must be at least 6 characters.")
    clean_color = color if COLOR_RE.match(color or "") else DEFAULT_COLOR
    now = int(time.time())

    with session_scope(db_path) as s:
        existing = s.scalar(select(User).where(User.email == clean_email))
        if existing:
            if existing.password_hash:
                raise FileExistsError("An account with this email already exists.")
            # Account was previously created via Google OAuth without a password; set one now.
            existing.name = clean_name
            existing.color = clean_color
            existing.password_hash = _hash_password(password)
            user = existing
            _evict_user_sessions(db_path, user.id)
        else:
            user = User(
                name=clean_name,
                email=clean_email,
                color=clean_color,
                password_hash=_hash_password(password),
                google_sub=None,
                created_at=now,
            )
            s.add(user)
            try:
                s.flush()
            except IntegrityError as exc:
                raise FileExistsError("An account with this email already exists.") from exc
        token = _issue_token(s, user.id)
        return {"token": token, "user": _user_dict(user)}


def login_user(db_path: DBTarget, email: str, password: str) -> dict[str, Any]:
    clean_email = email.strip().lower()
    if not clean_email or not password:
        raise PermissionError("Please enter both your email and password.")
    with session_scope(db_path) as s:
        user = s.scalar(select(User).where(User.email == clean_email))
        if not user:
            raise PermissionError("Incorrect email or password.")
        if not user.password_hash:
            raise PermissionError(
                "This account was created with Google and has no password yet. "
                "Click 'Continue with Google' above, or click below to set this password for email sign-in."
            )
        if not _verify_password(password, user.password_hash):
            raise PermissionError("Incorrect email or password.")
        token = _issue_token(s, user.id)
        return {"token": token, "user": _user_dict(user)}


def get_session_user(db_path: DBTarget, token: str) -> dict[str, Any] | None:
    if not token:
        return None
    cache_key = (_db_cache_key(db_path), token)
    now_wall = int(time.time())
    now_mono = time.monotonic()
    with _SESSION_CACHE_LOCK:
        cached = _SESSION_CACHE.get(cache_key)
        if cached is not None:
            cached_user, cached_exp, cached_until = cached
            if now_mono < cached_until and now_wall <= cached_exp:
                return dict(cached_user)
            _SESSION_CACHE.pop(cache_key, None)

    with read_session_scope(db_path) as s:
        row = s.execute(
            select(User.id, User.name, User.email, User.color, UserSession.expires_at)
            .join(UserSession, User.id == UserSession.user_id)
            .where(UserSession.token == token)
        ).first()
    if not row:
        return None
    uid, uname, uemail, ucolor, expires_at = row
    if expires_at < now_wall:
        with session_scope(db_path) as ws:
            ws.execute(delete(UserSession).where(UserSession.token == token))
        return None
    user_dict = {"id": uid, "name": uname, "email": uemail, "color": ucolor}
    with _SESSION_CACHE_LOCK:
        if len(_SESSION_CACHE) >= _SESSION_CACHE_MAX:
            _SESSION_CACHE.clear()
        _SESSION_CACHE[cache_key] = (user_dict, expires_at, now_mono + _SESSION_CACHE_TTL)
    return dict(user_dict)


def logout_token(db_path: DBTarget, token: str) -> None:
    if not token:
        return
    _evict_session_token(db_path, token)
    with session_scope(db_path) as s:
        s.execute(delete(UserSession).where(UserSession.token == token))


def upsert_google_user(db_path: DBTarget, name: str, email: str, google_sub: str) -> dict[str, Any]:
    """Find or create a user from a verified Google profile and issue a session token."""
    clean_email = email.strip().lower()
    clean_sub = (google_sub or "").strip()
    if not EMAIL_RE.match(clean_email):
        raise ValueError("Google account did not provide a valid email address.")
    clean_name = (name or clean_email.split("@")[0]).strip()[:40] or "Manifest User"

    with session_scope(db_path) as s:
        user = None
        if clean_sub:
            user = s.scalar(select(User).where(User.google_sub == clean_sub))
        if not user:
            user = s.scalar(select(User).where(User.email == clean_email))
        if user:
            if clean_sub and not user.google_sub:
                user.google_sub = clean_sub
            if not (user.name or "").strip():
                user.name = clean_name
            s.flush()
        else:
            color = PALETTE[sum(ord(c) for c in clean_email) % len(PALETTE)]
            user = User(
                name=clean_name,
                email=clean_email,
                color=color,
                password_hash="",
                google_sub=clean_sub or None,
                created_at=int(time.time()),
            )
            s.add(user)
            s.flush()
        token = _issue_token(s, user.id)
        return {"token": token, "user": _user_dict(user)}


def store_oauth_state(
    db_path: DBTarget,
    state: str,
    redirect_uri: str,
    origin: str,
    next_hash: str = "",
    ttl: int = 600,
) -> None:
    now = int(time.time())
    with session_scope(db_path) as s:
        s.execute(delete(OAuthState).where(OAuthState.expires_at < now))
        ins = _dialect_insert(s, OAuthState).values(
            state=state,
            redirect_uri=redirect_uri,
            origin=origin,
            next_hash=next_hash,
            expires_at=now + ttl,
        )
        stmt = ins.on_conflict_do_update(
            index_elements=[OAuthState.state],
            set_={
                "redirect_uri": ins.excluded.redirect_uri,
                "origin": ins.excluded.origin,
                "next_hash": ins.excluded.next_hash,
                "expires_at": ins.excluded.expires_at,
            },
        )
        s.execute(stmt)


def pop_oauth_state(db_path: DBTarget, state: str) -> dict[str, str] | None:
    if not state:
        return None
    now = int(time.time())
    with session_scope(db_path) as s:
        row = s.scalar(
            delete(OAuthState)
            .where(OAuthState.state == state)
            .returning(OAuthState)
        )
        if not row or row.expires_at < now:
            return None
        return {
            "redirect_uri": row.redirect_uri,
            "origin": row.origin,
            "next_hash": row.next_hash,
        }


def store_oauth_code(db_path: DBTarget, code: str, payload: dict[str, Any], ttl: int = 180) -> None:
    now = int(time.time())
    with session_scope(db_path) as s:
        s.execute(delete(OAuthCode).where(OAuthCode.expires_at < now))
        ins = _dialect_insert(s, OAuthCode).values(
            code=code,
            payload_json=payload,
            expires_at=now + ttl,
        )
        stmt = ins.on_conflict_do_update(
            index_elements=[OAuthCode.code],
            set_={
                "payload_json": ins.excluded.payload_json,
                "expires_at": ins.excluded.expires_at,
            },
        )
        s.execute(stmt)


def pop_oauth_code(db_path: DBTarget, code: str) -> dict[str, Any] | None:
    if not code:
        return None
    now = int(time.time())
    with session_scope(db_path) as s:
        row = s.scalar(
            delete(OAuthCode)
            .where(OAuthCode.code == code)
            .returning(OAuthCode)
        )
        if not row or row.expires_at < now:
            return None
        return _decode_payload(row.payload_json)


def save_user_board(
    db_path: DBTarget,
    user_id: int,
    room: str,
    title: str,
    shapes: list[dict[str, Any]],
    last_query: str = "",
    last_target: str = "",
    last_dialect: str = "",
) -> dict[str, Any]:
    now = int(time.time())
    clean_title = (title or "Untitled board").strip()[:60] or "Untitled board"

    with session_scope(db_path) as s:
        ins = _dialect_insert(s, SavedBoard).values(
            user_id=user_id,
            room=room,
            title=clean_title,
            shapes_json=list(shapes),
            last_query=last_query or "",
            last_target=last_target or "",
            last_dialect=last_dialect or "",
            updated_at=now,
        )
        stmt = ins.on_conflict_do_update(
            index_elements=[SavedBoard.user_id, SavedBoard.room],
            set_={
                "title": ins.excluded.title,
                "shapes_json": ins.excluded.shapes_json,
                "last_query": case(
                    (ins.excluded.last_query != "", ins.excluded.last_query),
                    else_=SavedBoard.last_query,
                ),
                "last_target": case(
                    (ins.excluded.last_target != "", ins.excluded.last_target),
                    else_=SavedBoard.last_target,
                ),
                "last_dialect": case(
                    (ins.excluded.last_dialect != "", ins.excluded.last_dialect),
                    else_=SavedBoard.last_dialect,
                ),
                "updated_at": ins.excluded.updated_at,
            },
        ).returning(SavedBoard)
        board = s.scalar(stmt)
        return _board_dict(board)


def list_user_boards(db_path: DBTarget, user_id: int) -> list[dict[str, Any]]:
    with read_session_scope(db_path) as s:
        rows = s.scalars(
            select(SavedBoard)
            .where(SavedBoard.user_id == user_id)
            .order_by(SavedBoard.updated_at.desc())
        ).all()
        return [_board_dict(r) for r in rows]


def delete_user_board(db_path: DBTarget, user_id: int, room: str) -> None:
    with session_scope(db_path) as s:
        s.execute(
            delete(SavedBoard).where(SavedBoard.user_id == user_id, SavedBoard.room == room)
        )


def _ensure_board_share(session: Session, room: str, default_owner_id: int) -> BoardShare:
    share = session.scalar(select(BoardShare).where(BoardShare.room == room))
    if share is not None:
        return share
    saved_owner_id = session.scalar(
        select(SavedBoard.user_id)
        .where(SavedBoard.room == room)
        .order_by(SavedBoard.updated_at.asc())
        .limit(1)
    )
    owner_id = saved_owner_id if saved_owner_id is not None else default_owner_id
    ins = _dialect_insert(session, BoardShare).values(
        room=room,
        owner_id=owner_id,
        access_mode="anyone",
        link_role="edit",
        updated_at=int(time.time()),
    )
    session.execute(ins.on_conflict_do_nothing(index_elements=[BoardShare.room]))
    return session.scalar(select(BoardShare).where(BoardShare.room == room))


def _format_board_access(
    room: str,
    row: BoardShare,
    owner_name: str | None,
    user_id: int,
    requested_mode: str = "",
) -> dict[str, Any]:
    is_owner = row.owner_id == user_id
    access_mode = row.access_mode
    link_role = row.link_role
    if is_owner:
        allowed = True
        role = "view" if requested_mode == "view" else "edit"
    elif access_mode == "restricted":
        allowed = False
        role = "denied"
    else:
        allowed = True
        role = "view" if (link_role == "view" or requested_mode == "view") else "edit"
    return {
        "room": room,
        "access_mode": access_mode,
        "link_role": link_role,
        "is_owner": is_owner,
        "owner_name": owner_name or "the owner",
        "allowed": allowed,
        "role": role,
    }


def get_board_access(db_path: DBTarget, room: str, user_id: int, requested_mode: str = "") -> dict[str, Any]:
    with session_scope(db_path) as s:
        joined = s.execute(
            select(BoardShare, User.name)
            .outerjoin(User, User.id == BoardShare.owner_id)
            .where(BoardShare.room == room)
        ).first()
        if joined:
            row, owner_name = joined
        else:
            row = _ensure_board_share(s, room, user_id)
            owner_name = s.scalar(select(User.name).where(User.id == row.owner_id))
        return _format_board_access(room, row, owner_name, user_id, requested_mode)


def update_board_share(
    db_path: DBTarget,
    room: str,
    user_id: int,
    access_mode: str,
    link_role: str,
) -> dict[str, Any]:
    if access_mode not in ("restricted", "anyone"):
        raise ValueError("Invalid access mode.")
    if link_role not in ("view", "edit"):
        raise ValueError("Invalid link permission.")
    with session_scope(db_path) as s:
        row = _ensure_board_share(s, room, user_id)
        if row.owner_id != user_id:
            raise PermissionError("Only the board owner can change sharing settings.")
        row.access_mode = access_mode
        row.link_role = link_role
        row.updated_at = int(time.time())
        owner_name = s.scalar(select(User.name).where(User.id == row.owner_id))
        return _format_board_access(room, row, owner_name, user_id)
