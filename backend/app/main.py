"""Manifest API: real-time sync relay + diagram understanding pipeline."""
from __future__ import annotations

import base64
import json
import os
import re
import secrets
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlencode

import anyio
import httpx
from fastapi import Depends, FastAPI, Header, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pycrdt import Doc
from pycrdt.store import SQLiteYStore
from pycrdt.store.base import YDocNotFound
from pycrdt.websocket import WebsocketServer, YRoom
from pydantic import BaseModel, Field

from . import auth, cnn, db
from .graph import build_graph
from .interpret import active_model, build_diagnostic, generate_sql_query, interpret, llm_available, llm_provider
from .samples import SAMPLES

ROOT = Path(__file__).resolve().parents[2]

db.load_env()
DATA = Path(os.environ.get("MANIFEST_DATA", ROOT / "data"))
DATA.mkdir(parents=True, exist_ok=True)
_INITIAL_DATA = DATA
DIST = ROOT / "frontend" / "dist"
ROOM_RE = re.compile(r"^[a-z0-9-]{4,40}$")


def _auth_target() -> Path | None:
    # When unit tests monkeypatch main.DATA, isolate them onto that SQLite path.
    if DATA != _INITIAL_DATA:
        return DATA / "users.db"
    return None


class BoardStore(SQLiteYStore):
    """Every board's CRDT updates live in one SQLite file, keyed by room name."""
    db_path = str(DATA / "boards.db")


class Relay(WebsocketServer):
    """Sync relay that restores a board from disk the first time anyone opens it.

    pycrdt-websocket only *writes* to a store; it never reads one back. So the saved
    updates are replayed into a fresh document first, before the room (and its change
    subscription) exists, which also stops the replay from being written a second time.
    """

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._create = anyio.Lock()

    async def get_room(self, name: str) -> YRoom:
        async with self._create:  # two people opening the same new board must share one room
            if name not in self.rooms:
                ydoc = Doc()
                async with BoardStore(name) as saved:
                    try:
                        await saved.apply_updates(ydoc)
                    except YDocNotFound:
                        pass  # a brand-new board has nothing saved yet
                self.rooms[name] = YRoom(ready=self.rooms_ready, ystore=BoardStore(name), ydoc=ydoc,
                                         exception_handler=self.exception_handler, log=self.log)
            room = self.rooms[name]
            await self.start_room(room)   # inside the lock: starting a room twice at once leaves late joiners unsynced
        return room


relay = Relay(auto_clean_rooms=True)


@asynccontextmanager
async def lifespan(_: FastAPI):
    target = _auth_target()
    dialect = db.check_database_connection(target)
    if dialect == "sqlite":
        db.ensure_sqlite_schema(target)
    elif dialect == "postgresql" and target is None:
        db.ensure_postgres_migrations(target)
    print(f"[manifest] database ready (dialect={dialect})", flush=True)
    async with relay:
        yield


class _StaticCacheMiddleware:
    """Pure ASGI middleware adding optimal Cache-Control headers without BaseHTTPMiddleware overhead."""

    def __init__(self, asgi_app):
        self.app = asgi_app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path = scope.get("path", "")
        if path.startswith("/assets/"):
            cache_val = b"public, max-age=31536000, immutable"
        elif path in ("/", "/index.html"):
            cache_val = b"no-cache"
        else:
            await self.app(scope, receive, send)
            return

        async def send_with_cache(message):
            if message["type"] == "http.response.start" and message.get("status") == 200:
                headers = list(message.get("headers", []))
                if not any(k.lower() == b"cache-control" for k, _ in headers):
                    headers.append((b"cache-control", cache_val))
                    message = {**message, "headers": headers}
            await send(message)

        await self.app(scope, receive, send_with_cache)


app = FastAPI(title="Manifest", lifespan=lifespan)
app.add_middleware(GZipMiddleware, minimum_size=500)
app.add_middleware(_StaticCacheMiddleware)


class SocketChannel:
    """Adapts a Starlette WebSocket to the pycrdt Channel protocol."""

    def __init__(self, ws: WebSocket, path: str, read_only: bool = False):
        self._ws, self._path, self._read_only = ws, path, read_only

    @property
    def path(self) -> str:
        return self._path

    def __aiter__(self):
        return self

    async def __anext__(self) -> bytes:
        try:
            return await self.recv()
        except WebSocketDisconnect:
            raise StopAsyncIteration()

    async def send(self, message: bytes) -> None:
        await self._ws.send_bytes(message)

    async def recv(self) -> bytes:
        while True:
            msg = await self._ws.receive_bytes()
            # Drop Yjs SyncStep2 (1) / Update (2) writes from view-only clients.
            if self._read_only and len(msg) >= 2 and msg[0] == 0 and msg[1] in (1, 2):
                continue
            return msg


@app.websocket("/ws/{room}")
async def sync(ws: WebSocket, room: str):
    if not ROOM_RE.match(room):
        await ws.close(code=4400)
        return
    token = ws.query_params.get("token", "")
    user = auth.get_session_user(_auth_target(), token)
    if not user:
        await ws.close(code=4401)
        return
    access = auth.get_board_access(_auth_target(), room, user["id"], ws.query_params.get("mode", ""))
    if not access["allowed"]:
        await ws.close(code=4403)
        return
    await ws.accept()
    try:
        await relay.serve(SocketChannel(ws, room, read_only=(access["role"] == "view")))
    except WebSocketDisconnect:
        pass


# ------------------------------------------------------------------ REST
class GenerateRequest(BaseModel):
    shapes: list[dict[str, Any]] = Field(default_factory=list)
    target: Literal["auto", "sql", "mermaid", "pseudocode"] = "auto"
    dialect: Literal["postgresql", "mysql", "sqlite"] = "postgresql"
    mode: Literal["auto", "llm", "rules"] = "auto"
    instructions: str = ""


@app.get("/api/ping")
def ping():
    """Zero-overhead readiness/keep-alive probe without waking the database."""
    return {"ok": True}


@app.get("/api/health")
def health():
    info = cnn.net().info if cnn.available() else {}
    try:
        db_dialect = db.check_database_connection(_auth_target())
        db_ok = True
    except Exception:
        db_dialect = "error"
        db_ok = False
    return {"ok": db_ok, "db": db_dialect, "llm": llm_available(), "llm_provider": llm_provider(),
            "model": active_model(), "cnn": cnn.available(),
            "cnn_test_accuracy": info.get("test_accuracy"), "google": _google_enabled()}


class RegisterRequest(BaseModel):
    name: str
    email: str
    password: str
    color: str = auth.DEFAULT_COLOR


class LoginRequest(BaseModel):
    email: str
    password: str


class GoogleExchangeRequest(BaseModel):
    code: str


class SaveBoardRequest(BaseModel):
    room: str
    title: str = "Untitled board"
    shapes: list[dict[str, Any]] = Field(default_factory=list)
    last_query: str = ""
    last_target: str = ""
    last_dialect: str = ""


class BoardShareRequest(BaseModel):
    access_mode: Literal["restricted", "anyone"]
    link_role: Literal["view", "edit"] = "edit"


def _google_creds() -> tuple[str, str]:
    return os.environ.get("GOOGLE_CLIENT_ID", "").strip(), os.environ.get("GOOGLE_CLIENT_SECRET", "").strip()


def _google_enabled() -> bool:
    cid, sec = _google_creds()
    return bool(cid and sec)


def _google_origin(request: Request) -> str:
    scheme = (request.headers.get("x-forwarded-proto") or request.url.scheme or "http").split(",")[0].strip()
    host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc).split(",")[0].strip()
    # Google OAuth client rejects 127.0.0.1 in JS origins; normalize loopback to localhost.
    if host.startswith("127.0.0.1"):
        host = host.replace("127.0.0.1", "localhost", 1)
    return f"{scheme}://{host}"


def _clean_next_hash(raw: str) -> str:
    val = (raw or "").strip()
    if val.startswith("#/") and not val.startswith("#/login") and "google_code=" not in val and "auth_error=" not in val:
        return val[:120]
    return ""


def _bearer(authorization: str | None) -> str:
    if authorization and authorization.lower().startswith("bearer "):
        return authorization.split(" ", 1)[1].strip()
    return ""


def require_user(authorization: str | None = Header(default=None)) -> dict[str, Any]:
    user = auth.get_session_user(_auth_target(), _bearer(authorization))
    if not user:
        raise HTTPException(401, "Sign in required.")
    return user


@app.post("/api/auth/register")
def api_register(req: RegisterRequest):
    try:
        return auth.register_user(_auth_target(), req.name, req.email, req.password, req.color)
    except FileExistsError as exc:
        raise HTTPException(409, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.post("/api/auth/login")
def api_login(req: LoginRequest):
    try:
        return auth.login_user(_auth_target(), req.email, req.password)
    except PermissionError as exc:
        raise HTTPException(401, str(exc)) from exc


@app.get("/api/auth/me")
def api_me(user: dict[str, Any] = Depends(require_user)):
    return {"user": user}


@app.post("/api/auth/logout")
def api_logout(authorization: str | None = Header(default=None)):
    auth.logout_token(_auth_target(), _bearer(authorization))
    return {"ok": True}


@app.get("/api/auth/google/start")
def api_google_start(request: Request, next: str = ""):
    cid, _ = _google_creds()
    if not _google_enabled():
        raise HTTPException(503, "Google sign-in is not configured.")
    origin = _google_origin(request)
    override_redirect = os.environ.get("GOOGLE_REDIRECT_URI", "").strip()
    redirect_uri = override_redirect or f"{origin}/api/auth/google/callback"
    state = secrets.token_urlsafe(24)
    auth.store_oauth_state(_auth_target(), state, redirect_uri, origin, _clean_next_hash(next))
    params = urlencode({
        "client_id": cid,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": "openid email profile",
        "state": state,
        "prompt": "select_account",
    })
    return RedirectResponse(f"https://accounts.google.com/o/oauth2/v2/auth?{params}", status_code=302)


@app.get("/api/auth/google/callback")
def api_google_callback(request: Request, state: str = "", code: str = "", error: str = "", error_description: str = ""):
    entry = auth.pop_oauth_state(_auth_target(), state)
    origin = entry["origin"] if entry else _google_origin(request)
    next_hash = entry["next_hash"] if entry else ""
    if error:
        if error == "access_denied":
            msg = (
                "Google sign-in was denied. If this is a new Google account, check that the OAuth app "
                "is published (or this email is listed under Test users) in Google Cloud Console, or use email sign-in."
            )
        else:
            msg = error_description or f"Google sign-in failed ({error})."
        return RedirectResponse(f"{origin}/#/?{urlencode({'auth_error': msg})}", status_code=302)
    if not entry or not code:
        return RedirectResponse(
            f"{origin}/#/?{urlencode({'auth_error': 'Google sign-in session expired or did not match. Please try again.'})}",
            status_code=302,
        )
    redirect_uri = entry["redirect_uri"]
    cid, sec = _google_creds()
    try:
        tok = httpx.post(
            "https://oauth2.googleapis.com/token",
            data={
                "code": code,
                "client_id": cid,
                "client_secret": sec,
                "redirect_uri": redirect_uri,
                "grant_type": "authorization_code",
            },
            timeout=15.0,
        )
        if tok.status_code != 200:
            raise RuntimeError(f"Token exchange failed ({tok.status_code}): {tok.text[:300]}")
        tok_json = tok.json()
        access_token = tok_json.get("access_token", "")
        id_token = tok_json.get("id_token", "")
        info: dict[str, Any] = {}
        if access_token:
            prof = httpx.get(
                "https://openidconnect.googleapis.com/v1/userinfo",
                headers={"Authorization": f"Bearer {access_token}"},
                timeout=15.0,
            )
            if prof.status_code == 200:
                info = prof.json()
        if (not info or not info.get("email")) and id_token:
            tinfo = httpx.get(
                "https://oauth2.googleapis.com/tokeninfo",
                params={"id_token": id_token},
                timeout=15.0,
            )
            if tinfo.status_code == 200:
                info = tinfo.json()
        if not info.get("email"):
            raise ValueError("Google did not return an email address for this account.")
        ev = info.get("email_verified", True)
        if ev is False or (isinstance(ev, str) and ev.lower() == "false"):
            raise ValueError("Google account email is not verified.")
        session = auth.upsert_google_user(
            _auth_target(),
            info.get("name", ""),
            info.get("email", ""),
            str(info.get("sub", "")),
        )
    except Exception as exc:
        print(f"[google-oauth] callback error: {exc}", flush=True)
        return RedirectResponse(f"{origin}/#/?{urlencode({'auth_error': 'Could not complete Google sign-in. Please try again.'})}", status_code=302)
    ex_code = secrets.token_urlsafe(24)
    auth.store_oauth_code(_auth_target(), ex_code, session)
    q_params: dict[str, str] = {"google_code": ex_code}
    if next_hash:
        q_params["next"] = next_hash
    return RedirectResponse(f"{origin}/#/?{urlencode(q_params)}", status_code=302)


@app.post("/api/auth/google/exchange")
def api_google_exchange(req: GoogleExchangeRequest):
    entry = auth.pop_oauth_code(_auth_target(), req.code)
    if not entry:
        raise HTTPException(401, "Google sign-in session expired. Please try again.")
    return entry


@app.get("/api/boards/saved")
def api_list_saved_boards(user: dict[str, Any] = Depends(require_user)):
    return {"boards": auth.list_user_boards(_auth_target(), user["id"])}


@app.post("/api/boards/save")
def api_save_board(req: SaveBoardRequest, user: dict[str, Any] = Depends(require_user)):
    if not ROOM_RE.match(req.room):
        raise HTTPException(422, "Invalid board code.")
    saved = auth.save_user_board(
        _auth_target(),
        user["id"],
        req.room,
        req.title,
        req.shapes,
        req.last_query,
        req.last_target,
        req.last_dialect,
    )
    return {"ok": True, "board": saved}


@app.delete("/api/boards/saved/{room}")
def api_delete_saved_board(room: str, user: dict[str, Any] = Depends(require_user)):
    auth.delete_user_board(_auth_target(), user["id"], room)
    return {"ok": True}


@app.get("/api/boards/{room}/access")
def api_board_access(room: str, mode: str = "", user: dict[str, Any] = Depends(require_user)):
    if not ROOM_RE.match(room):
        raise HTTPException(422, "Invalid board code.")
    return auth.get_board_access(_auth_target(), room, user["id"], mode)


@app.put("/api/boards/{room}/share")
def api_update_board_share(room: str, req: BoardShareRequest, user: dict[str, Any] = Depends(require_user)):
    if not ROOM_RE.match(room):
        raise HTTPException(422, "Invalid board code.")
    try:
        return auth.update_board_share(_auth_target(), room, user["id"], req.access_mode, req.link_role)
    except PermissionError as exc:
        raise HTTPException(403, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


MAX_POINTS = 6000
LABELS = {"rect", "diamond", "ellipse", "terminator", "line", "ink"}


class Strokes(BaseModel):
    strokes: list[list[list[float]]] = Field(max_length=40)


class Feedback(Strokes):
    label: str
    predicted: str | None = None


def _check_strokes(strokes: list[list[list[float]]]) -> None:
    if sum(len(s) for s in strokes) > MAX_POINTS or any(len(p) != 2 for s in strokes for p in s):
        raise HTTPException(422, "Strokes must be lists of [x, y] points (at most 6000 in total).")


class ExtractDiagramRequest(BaseModel):
    image_data: str = Field(min_length=32, max_length=12_000_000)
    use_ai: bool = False


@app.post("/api/vision/extract-diagram")
def extract_diagram_endpoint(req: ExtractDiagramRequest, _user: dict[str, Any] = Depends(require_user)):
    mime_hint = "image/png"
    if "," in req.image_data:
        hdr, raw_b64 = req.image_data.split(",", 1)
        if "image/jpeg" in hdr or "image/jpg" in hdr:
            mime_hint = "image/jpeg"
        elif "image/webp" in hdr:
            mime_hint = "image/webp"
    else:
        raw_b64 = req.image_data
    try:
        image_bytes = base64.b64decode(raw_b64, validate=True)
    except Exception as exc:
        raise HTTPException(422, "Invalid image data.") from exc
    if len(image_bytes) > 8_000_000:
        raise HTTPException(413, "Image is too large (max 8 MB).")
    from . import vision

    if req.use_ai and llm_provider() == "gemini":
        try:
            ai_res = vision.extract_diagram_ai(image_bytes, mime_hint)
            if ai_res.get("stats", {}).get("nodes", 0) > 0:
                return ai_res
        except Exception as exc:
            print(f"[vision] Gemini Vision fallback to OpenCV ({type(exc).__name__}: {exc})", flush=True)
    try:
        return vision.extract_diagram(image_bytes)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.post("/api/recognize")
def recognize(req: Strokes, _user: dict[str, Any] = Depends(require_user)):
    """Stage 3: classify a freehand drawing (one or more strokes) with the CNN."""
    _check_strokes(req.strokes)
    if not cnn.available():
        raise HTTPException(503, "The shape model has not been trained yet. Run: python -m ml.train")
    return cnn.net().classify(req.strokes)


@app.post("/api/feedback")
def feedback(req: Feedback, _user: dict[str, Any] = Depends(require_user)):
    """Keep sketches whose label a person confirmed or corrected, for retraining and evaluation."""
    _check_strokes(req.strokes)
    if req.label not in LABELS:
        raise HTTPException(422, "Unknown label.")
    row = {"strokes": [[[round(x, 1), round(y, 1)] for x, y in s] for s in req.strokes],
           "label": req.label, "predicted": req.predicted, "at": int(time.time())}
    with open(DATA / "sketches.jsonl", "a") as f:
        f.write(json.dumps(row) + "\n")
    return {"ok": True}


@app.get("/api/samples")
def samples(_user: dict[str, Any] = Depends(require_user)):
    return SAMPLES


@app.post("/api/graph")
def graph(req: GenerateRequest, _user: dict[str, Any] = Depends(require_user)):
    return build_graph(req.shapes)


class GenerateQueryRequest(BaseModel):
    schema_sql: str
    question: str
    dialect: Literal["postgresql", "mysql", "sqlite"] = "postgresql"


@app.post("/api/generate")
def generate(req: GenerateRequest, _user: dict[str, Any] = Depends(require_user)):
    g = build_graph(req.shapes)
    if g["kind"] == "empty":
        raise HTTPException(422, "The board is empty. Draw an ER diagram or a flowchart first.")
    target = req.target
    if target == "auto":
        target = "sql" if g["kind"] == "er" else "pseudocode"
    if target == "sql" and g["kind"] == "flowchart":
        raise HTTPException(422, "This looks like a flowchart. Choose Mermaid or Pseudocode, "
                                 "or add entities and relationship diamonds for SQL.")
    if target == "pseudocode" and g["kind"] == "er":
        raise HTTPException(422, "This looks like an ER diagram. Choose SQL or Mermaid, or use terminator "
                                 "shapes for a flowchart.")
    result = interpret(g, target, req.dialect, req.mode, req.instructions)
    if g["stats"]["dangling"]:
        result["notes"].append(f"{g['stats']['dangling']} connector(s) are not attached to two shapes and were skipped.")
        result["diagnostic"] = build_diagnostic(
            g, target, req.dialect, result["output"], result["valid"],
            result["error"], result["schema"], result["notes"], result["engine"],
        )
    return {"graph": g, **result}


@app.post("/api/generate-query")
def api_generate_query(req: GenerateQueryRequest, _user: dict[str, Any] = Depends(require_user)):
    try:
        return generate_sql_query(req.schema_sql, req.question, req.dialect)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except RuntimeError as exc:
        msg = str(exc)
        status = 503 if "No LLM API key" in msg else 502
        raise HTTPException(status, msg) from exc


# ------------------------------------------------------------------ frontend
if DIST.exists():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    @app.get("/{path:path}")
    def spa(path: str):
        f = DIST / path
        if path and f.is_file():
            return FileResponse(f)
        return FileResponse(DIST / "index.html")
