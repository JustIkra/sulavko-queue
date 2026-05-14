"""Электронная очередь — backend.

Endpoints:
- GET  /                    → страница регистрации
- GET  /display             → окно-дисплей (текущий + следующие талоны, озвучка)
- GET  /admin               → панель оператора (вход по ADMIN_PASSWORD)
- POST /api/register        → регистрация в очереди (ФИО, группа) → выдаёт талон
- GET  /api/state           → текущее состояние очереди
- POST /api/admin/login     → вход (cookie-сессия)
- POST /api/admin/logout    → выход
- GET  /api/admin/whoami    → статус сессии
- POST /api/next            → вызвать следующий талон (admin)
- POST /api/recall          → повторно озвучить текущий (admin)
- POST /api/skip            → пропустить текущий (admin)
- POST /api/reset           → сбросить очередь (admin)
- WS   /api/ws              → real-time broadcast состояния
"""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import os
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import aiosqlite
from fastapi import Cookie, FastAPI, HTTPException, Response, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator

MSK = ZoneInfo("Europe/Moscow")
DB_PATH = os.getenv("DB_PATH", "queue.db")
STATIC_DIR = Path(__file__).parent / "static"
ADMIN_PASSWORD = os.getenv("ADMIN_PASSWORD", "")  # пустой = админ открыт (только для dev)
NEXT_PREVIEW = 3  # сколько следующих талонов показывать
SESSION_COOKIE = "queue_admin"
COOKIE_MAX_AGE = 60 * 60 * 8  # 8 часов


def _password_hash(pw: str) -> str:
    """SHA-256 пароля — хранится в cookie вместо самого пароля."""
    return hashlib.sha256(pw.encode("utf-8")).hexdigest()


ADMIN_HASH = _password_hash(ADMIN_PASSWORD) if ADMIN_PASSWORD else ""


def now_msk() -> str:
    return datetime.now(MSK).isoformat(timespec="seconds")


# ---------------------------- DB ----------------------------

SCHEMA = """
CREATE TABLE IF NOT EXISTS tickets (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    number      INTEGER NOT NULL UNIQUE,
    fio         TEXT    NOT NULL,
    grp         TEXT    NOT NULL,
    status      TEXT    NOT NULL CHECK (status IN ('waiting','current','served','skipped')),
    created_at  TEXT    NOT NULL,
    called_at   TEXT,
    closed_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_tickets_status ON tickets(status);
CREATE INDEX IF NOT EXISTS idx_tickets_number ON tickets(number);
"""


async def db_init() -> None:
    async with aiosqlite.connect(DB_PATH) as db:
        db.row_factory = aiosqlite.Row
        await db.executescript(SCHEMA)
        await db.commit()


def db_conn():
    """Async context manager. Внутри `async with` обязательно выставляем row_factory."""
    return aiosqlite.connect(DB_PATH)


# ---------------------------- Models ----------------------------


class RegisterIn(BaseModel):
    fio: str = Field(min_length=2, max_length=200)
    group: str = Field(min_length=1, max_length=50)

    @field_validator("fio", "group")
    @classmethod
    def strip_(cls, v: str) -> str:
        v = " ".join(v.split())  # нормализуем пробелы
        if not v:
            raise ValueError("empty")
        return v


class TicketOut(BaseModel):
    number: int
    fio: str
    group: str
    status: str
    created_at: str


# ---------------------------- WS Hub ----------------------------


class Hub:
    def __init__(self) -> None:
        self._clients: set[WebSocket] = set()
        self._lock = asyncio.Lock()

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        async with self._lock:
            self._clients.add(ws)

    async def disconnect(self, ws: WebSocket) -> None:
        async with self._lock:
            self._clients.discard(ws)

    async def broadcast(self, payload: dict[str, Any]) -> None:
        data = json.dumps(payload, ensure_ascii=False)
        async with self._lock:
            clients = list(self._clients)
        for ws in clients:
            try:
                await ws.send_text(data)
            except Exception:
                await self.disconnect(ws)


hub = Hub()


# ---------------------------- State helpers ----------------------------


async def fetch_state() -> dict[str, Any]:
    async with db_conn() as db:
        db.row_factory = aiosqlite.Row
        cur = await db.execute(
            "SELECT number, fio, grp AS \"group\", status, created_at, called_at "
            "FROM tickets WHERE status = 'current' ORDER BY called_at DESC LIMIT 1"
        )
        current_row = await cur.fetchone()

        cur = await db.execute(
            "SELECT number, fio, grp AS \"group\", status, created_at "
            "FROM tickets WHERE status = 'waiting' ORDER BY number ASC LIMIT ?",
            (NEXT_PREVIEW,),
        )
        next_rows = await cur.fetchall()

        cur = await db.execute("SELECT COUNT(*) AS c FROM tickets WHERE status = 'waiting'")
        total_waiting = (await cur.fetchone())["c"]

    return {
        "current": dict(current_row) if current_row else None,
        "next": [dict(r) for r in next_rows],
        "waiting_count": total_waiting,
        "ts": now_msk(),
    }


async def broadcast_state(event: str = "state") -> dict[str, Any]:
    state = await fetch_state()
    state["event"] = event
    await hub.broadcast(state)
    return state


# ---------------------------- App ----------------------------


@asynccontextmanager
async def lifespan(_: FastAPI):
    await db_init()
    yield


app = FastAPI(title="Электронная очередь", lifespan=lifespan)


# --- pages ---


@app.get("/", include_in_schema=False)
async def page_register() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/display", include_in_schema=False)
async def page_display() -> FileResponse:
    return FileResponse(STATIC_DIR / "display.html")


@app.get("/admin", include_in_schema=False)
async def page_admin() -> FileResponse:
    return FileResponse(STATIC_DIR / "admin.html")


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


# --- API ---


def _is_admin(session: str | None) -> bool:
    """True если в режиме `ADMIN_PASSWORD пуст` (dev) или cookie совпадает с хешем."""
    if not ADMIN_HASH:
        return True
    return bool(session) and hmac.compare_digest(session, ADMIN_HASH)


def _require_admin(session: str | None) -> None:
    if not _is_admin(session):
        raise HTTPException(status_code=401, detail="unauthorized")


class LoginIn(BaseModel):
    password: str = Field(min_length=1, max_length=256)


@app.post("/api/admin/login")
async def admin_login(payload: LoginIn, response: Response) -> dict[str, Any]:
    # если пароль не задан — login не нужен, но эндпоинт всё равно отвечает 200
    if not ADMIN_HASH:
        return {"ok": True, "auth_required": False}
    if not hmac.compare_digest(_password_hash(payload.password), ADMIN_HASH):
        # ~рейт-лимит «бедного человека»: лёгкая пауза против brute-force
        await asyncio.sleep(0.5)
        raise HTTPException(status_code=401, detail="wrong password")
    response.set_cookie(
        key=SESSION_COOKIE,
        value=ADMIN_HASH,
        max_age=COOKIE_MAX_AGE,
        httponly=True,
        samesite="lax",
        secure=False,  # за TLS-прокси cookie всё равно идёт по HTTPS; secure=True ломал бы dev/HTTP
        path="/",
    )
    return {"ok": True, "auth_required": True}


@app.post("/api/admin/logout")
async def admin_logout(response: Response) -> dict[str, Any]:
    response.delete_cookie(SESSION_COOKIE, path="/")
    return {"ok": True}


@app.get("/api/admin/whoami")
async def admin_whoami(queue_admin: str | None = Cookie(default=None)) -> dict[str, Any]:
    return {
        "auth_required": bool(ADMIN_HASH),
        "authenticated": _is_admin(queue_admin),
    }


@app.post("/api/register")
async def api_register(payload: RegisterIn) -> JSONResponse:
    async with db_conn() as db:
        db.row_factory = aiosqlite.Row
        # number = max(number) + 1, начинаем с 1
        cur = await db.execute("SELECT COALESCE(MAX(number), 0) + 1 AS n FROM tickets")
        row = await cur.fetchone()
        number = int(row["n"])

        await db.execute(
            "INSERT INTO tickets (number, fio, grp, status, created_at) "
            "VALUES (?, ?, ?, 'waiting', ?)",
            (number, payload.fio, payload.group, now_msk()),
        )
        await db.commit()

    await broadcast_state("registered")
    return JSONResponse(
        {
            "ok": True,
            "number": number,
            "fio": payload.fio,
            "group": payload.group,
        }
    )


@app.get("/api/state")
async def api_state() -> dict[str, Any]:
    return await fetch_state()


@app.post("/api/next")
async def api_next(queue_admin: str | None = Cookie(default=None)) -> dict[str, Any]:
    _require_admin(queue_admin)
    async with db_conn() as db:
        db.row_factory = aiosqlite.Row
        # закрываем текущий как served
        await db.execute(
            "UPDATE tickets SET status='served', closed_at=? WHERE status='current'",
            (now_msk(),),
        )
        # берём ближайший waiting → делаем current
        cur = await db.execute(
            "SELECT id FROM tickets WHERE status='waiting' ORDER BY number ASC LIMIT 1"
        )
        nxt = await cur.fetchone()
        called = None
        if nxt is not None:
            await db.execute(
                "UPDATE tickets SET status='current', called_at=? WHERE id=?",
                (now_msk(), nxt["id"]),
            )
            cur = await db.execute(
                "SELECT number, fio, grp AS \"group\" FROM tickets WHERE id=?",
                (nxt["id"],),
            )
            called = dict(await cur.fetchone())
        await db.commit()

    state = await broadcast_state("next")
    return {"ok": True, "called": called, "state": state}


@app.post("/api/recall")
async def api_recall(queue_admin: str | None = Cookie(default=None)) -> dict[str, Any]:
    """Повторно «озвучить» текущий талон — просто рассылаем событие."""
    _require_admin(queue_admin)
    state = await broadcast_state("recall")
    return {"ok": True, "state": state}


@app.post("/api/skip")
async def api_skip(queue_admin: str | None = Cookie(default=None)) -> dict[str, Any]:
    """Текущий не явился — помечаем skipped, current очищается. Следующего сами вызовете."""
    _require_admin(queue_admin)
    async with db_conn() as db:
        await db.execute(
            "UPDATE tickets SET status='skipped', closed_at=? WHERE status='current'",
            (now_msk(),),
        )
        await db.commit()
    state = await broadcast_state("skip")
    return {"ok": True, "state": state}


@app.post("/api/reset")
async def api_reset(queue_admin: str | None = Cookie(default=None)) -> dict[str, Any]:
    """Полный сброс очереди (закрывает день)."""
    _require_admin(queue_admin)
    async with db_conn() as db:
        await db.execute("DELETE FROM tickets")
        await db.commit()
    state = await broadcast_state("reset")
    return {"ok": True, "state": state}


@app.websocket("/api/ws")
async def ws_state(ws: WebSocket) -> None:
    await hub.connect(ws)
    try:
        # сразу отправляем актуальный state
        initial = await fetch_state()
        initial["event"] = "init"
        await ws.send_text(json.dumps(initial, ensure_ascii=False))
        while True:
            # клиент молчит, но мы держим соединение и обрабатываем ping/close
            msg = await ws.receive_text()
            if msg == "ping":
                await ws.send_text(json.dumps({"event": "pong"}))
    except WebSocketDisconnect:
        await hub.disconnect(ws)
    except Exception:
        await hub.disconnect(ws)
