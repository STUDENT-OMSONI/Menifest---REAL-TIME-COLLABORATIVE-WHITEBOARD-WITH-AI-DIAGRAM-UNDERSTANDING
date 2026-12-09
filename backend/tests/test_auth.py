from pathlib import Path

import pytest

from app.auth import (
    delete_user_board,
    get_board_access,
    get_session_user,
    list_user_boards,
    login_user,
    logout_token,
    pop_oauth_code,
    pop_oauth_state,
    register_user,
    save_user_board,
    store_oauth_code,
    store_oauth_state,
    update_board_share,
    upsert_google_user,
)


def test_register_login_and_logout_flow(tmp_path: Path):
    db = tmp_path / "users.db"
    created = register_user(db, "Om Soni", "om@example.com", "secret123", "#0F766E")
    assert created["user"]["name"] == "Om Soni"
    assert created["user"]["email"] == "om@example.com"
    assert created["user"]["color"] == "#0F766E"
    assert get_session_user(db, created["token"])["email"] == "om@example.com"

    with pytest.raises(FileExistsError):
        register_user(db, "Om Soni", "OM@example.com", "secret123")

    logged = login_user(db, "om@example.com", "secret123")
    assert logged["user"]["id"] == created["user"]["id"]
    assert get_session_user(db, logged["token"])["name"] == "Om Soni"

    with pytest.raises(PermissionError):
        login_user(db, "om@example.com", "wrong-pass")

    logout_token(db, logged["token"])
    assert get_session_user(db, logged["token"]) is None


def test_require_user_dependency(tmp_path: Path, monkeypatch):
    from fastapi import HTTPException
    from app import main

    monkeypatch.setattr(main, "DATA", tmp_path)
    with pytest.raises(HTTPException) as exc:
        main.require_user(None)
    assert exc.value.status_code == 401

    created = register_user(tmp_path / "users.db", "Test User", "test@example.com", "secret123")
    user = main.require_user(f"Bearer {created['token']}")
    assert user["email"] == "test@example.com"


def test_google_user_upsert_and_linking(tmp_path: Path):
    db = tmp_path / "users.db"
    first = upsert_google_user(db, "Om Soni", "om.google@example.com", "sub-123")
    assert first["user"]["name"] == "Om Soni"
    assert get_session_user(db, first["token"])["email"] == "om.google@example.com"

    second = upsert_google_user(db, "Om Soni", "om.google@example.com", "sub-123")
    assert second["user"]["id"] == first["user"]["id"]

    reg = register_user(db, "Vani", "vani@example.com", "secret123")
    linked = upsert_google_user(db, "Vani Google", "vani@example.com", "sub-456")
    assert linked["user"]["id"] == reg["user"]["id"]

    # Google-only account trying password login gets helpful message, then can set password via register_user
    with pytest.raises(PermissionError, match="created with Google"):
        login_user(db, "om.google@example.com", "somepass")
    with_pw = register_user(db, "Om Soni", "om.google@example.com", "newpass123")
    assert with_pw["user"]["id"] == first["user"]["id"]
    assert login_user(db, "om.google@example.com", "newpass123")["user"]["id"] == first["user"]["id"]


def test_saved_boards_per_user(tmp_path: Path):
    db = tmp_path / "users.db"
    u1 = upsert_google_user(db, "Om", "om.gmail@gmail.com", "sub-1")["user"]
    u2 = register_user(db, "Vani", "vani2@example.com", "secret123")["user"]

    saved = save_user_board(
        db,
        u1["id"],
        "slate-bench-101",
        "University ER",
        [{"id": "s1", "type": "rect", "text": "Student"}],
        "CREATE TABLE student (student_id INTEGER PRIMARY KEY);",
        "sql",
        "postgresql",
    )
    assert saved["last_query"].startswith("CREATE TABLE student")
    assert len(list_user_boards(db, u1["id"])) == 1
    assert list_user_boards(db, u2["id"]) == []

    # Re-saving without a new query preserves last_query
    updated = save_user_board(db, u1["id"], "slate-bench-101", "University ER v2", [])
    assert updated["title"] == "University ER v2"
    assert updated["last_query"].startswith("CREATE TABLE student")

    delete_user_board(db, u1["id"], "slate-bench-101")
    assert list_user_boards(db, u1["id"]) == []


def test_board_share_permissions(tmp_path: Path):
    db = tmp_path / "users.db"
    owner = register_user(db, "Om", "om-share@example.com", "secret123")["user"]
    guest = register_user(db, "Vani", "vani-share@example.com", "secret123")["user"]

    # First visitor owns an unsaved board; defaults to anyone + edit.
    a1 = get_board_access(db, "cobalt-easel-222", owner["id"])
    assert a1["is_owner"] is True
    assert a1["allowed"] is True
    assert a1["role"] == "edit"

    # Non-owner cannot change share settings
    with pytest.raises(PermissionError):
        update_board_share(db, "cobalt-easel-222", guest["id"], "restricted", "view")

    # Owner switches to Can view: owner keeps edit, guest gets view
    update_board_share(db, "cobalt-easel-222", owner["id"], "anyone", "view")
    assert get_board_access(db, "cobalt-easel-222", owner["id"])["role"] == "edit"
    g_view = get_board_access(db, "cobalt-easel-222", guest["id"])
    assert g_view["allowed"] is True
    assert g_view["role"] == "view"

    # Owner restricts to Only you: owner allowed, guest denied
    update_board_share(db, "cobalt-easel-222", owner["id"], "restricted", "view")
    assert get_board_access(db, "cobalt-easel-222", owner["id"])["allowed"] is True
    g_denied = get_board_access(db, "cobalt-easel-222", guest["id"])
    assert g_denied["allowed"] is False
    assert g_denied["role"] == "denied"


def test_oauth_persistence_and_routes(tmp_path: Path, monkeypatch):
    from starlette.requests import Request
    from app import main

    db = tmp_path / "users.db"
    store_oauth_state(db, "st-1", "http://localhost:8000/api/auth/google/callback", "http://localhost:8000", "#/b/my-room-1")
    popped = pop_oauth_state(db, "st-1")
    assert popped == {
        "redirect_uri": "http://localhost:8000/api/auth/google/callback",
        "origin": "http://localhost:8000",
        "next_hash": "#/b/my-room-1",
    }
    assert pop_oauth_state(db, "st-1") is None

    store_oauth_code(db, "cd-1", {"token": "tok-1", "user": {"id": 1, "email": "a@b.com"}})
    assert pop_oauth_code(db, "cd-1")["token"] == "tok-1"
    assert pop_oauth_code(db, "cd-1") is None

    # Empty google_sub must not collide across distinct email users
    u1 = upsert_google_user(db, "User One", "one@example.com", "")
    u2 = upsert_google_user(db, "User Two", "two@example.com", "")
    assert u1["user"]["id"] != u2["user"]["id"]

    monkeypatch.setattr(main, "DATA", tmp_path)
    monkeypatch.setenv("GOOGLE_CLIENT_ID", "cid-test")
    monkeypatch.setenv("GOOGLE_CLIENT_SECRET", "sec-test")

    req = Request({"type": "http", "scheme": "http", "path": "/api/auth/google/start", "headers": [(b"host", b"127.0.0.1:8000")]})
    r_start = main.api_google_start(req, next="#/b/slate-bench-1")
    assert r_start.status_code == 302
    loc = r_start.headers["location"]
    assert "accounts.google.com/o/oauth2/v2/auth" in loc
    assert "max_age" not in loc
    state_val = loc.split("state=")[1].split("&")[0]

    # Simulated access_denied (e.g. new user blocked by Google Testing mode) gives clear message
    r_denied = main.api_google_callback(req, state=state_val, error="access_denied")
    assert r_denied.status_code == 302
    assert "Test+users" in r_denied.headers["location"] or "Testing+mode" in r_denied.headers["location"]
