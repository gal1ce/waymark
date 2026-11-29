"""Waymark on a tablet or phone: a second listener on the home network, for devices paired with this computer.

The app itself only listens on 127.0.0.1. When the user turns network access on (Settings → Tablet), a second uvicorn
server serves the same app on every interface, on its own port. Nothing on it is open until a device is paired:

- The computer shows a pairing code (6 digits, for typing) and a link with a long secret (for the QR code). Both last
  10 minutes and are used once; five wrong codes in a row throw the code away.
- A paired device gets a long random token in an HttpOnly cookie. Only its hash is kept, with the device's name,
  so a device can be removed (Settings → Tablet) and its cookie stops working at once.

A few things stay on the computer only (see LOCAL_ONLY): pairing and network access themselves, installing an update,
and opening a folder on the computer's screen.
"""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import ipaddress
import logging
import re
import secrets
import socket
import time
from typing import Any

from . import bus, db
from .config import now

log = logging.getLogger("ctu.lan")

KEY = "lan"                     # {"on": bool, "port": int}
DEVICES = "lan_devices"         # [{"id", "name", "hash", "paired", "seen"}]
COOKIE = "wm_device"
DEFAULT_PORT = 8733
CODE_LIFE_S = 600
MAX_TRIES = 5
LOCAL_ONLY = ("/api/lan", "/api/update/apply", "/api/open")

_server: Any = None             # the running uvicorn.Server, if any
_task: asyncio.Task | None = None
_pairing: dict[str, Any] | None = None   # {"code", "secret", "until", "tries"}
_error: str | None = None       # why the listener couldn't start


# ------------------------------------------------------------------ settings
def settings() -> dict:
    s = db.kv_get(KEY) or {}
    return {"on": bool(s.get("on")), "port": int(s.get("port") or DEFAULT_PORT)}


def port() -> int | None:
    """The port the network listener is on, while it runs."""
    return settings()["port"] if running() else None


def running() -> bool:
    return _server is not None and bool(getattr(_server, "started", False)) and not _server.should_exit


# ------------------------------------------------------------------ addresses
def addresses() -> list[str]:
    """This computer's addresses on the local network, the likeliest first (the one the default route uses)."""
    found: list[str] = []
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("10.255.255.255", 1))     # UDP: nothing is sent, it only picks the outgoing interface
            found.append(s.getsockname()[0])
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            found.append(str(info[4][0]))
    except OSError:
        pass
    out: list[str] = []
    for a in found:
        try:
            ip = ipaddress.ip_address(a)
        except ValueError:
            continue
        if ip.is_private and not ip.is_loopback and not ip.is_link_local and a not in out:
            out.append(a)
    return out


def is_lan_host(hostname: str) -> bool:
    """A Host header a tablet on the network may send: an address (never a name another site could point here, so DNS
    rebinding can't reach the app) or this computer's own name."""
    h = hostname.strip("[]")
    try:
        ipaddress.ip_address(h)
        return True
    except ValueError:
        pass
    me = socket.gethostname().lower()
    return h.lower() in {me, f"{me}.local", f"{me.split('.')[0]}.local"}


# ------------------------------------------------------------------ pairing
def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def new_code() -> dict:
    global _pairing
    _pairing = {"code": f"{secrets.randbelow(10**6):06d}", "secret": secrets.token_urlsafe(24),
                "until": time.monotonic() + CODE_LIFE_S, "tries": 0}
    return pairing()


def pairing() -> dict | None:
    """The code on show, for the computer's settings page (None when there is none or it ran out)."""
    if not _pairing or time.monotonic() > _pairing["until"]:
        return None
    return {"code": _pairing["code"], "secret": _pairing["secret"], "left": int(_pairing["until"] - time.monotonic())}


def check_pairing(code: str | None = None, secret: str | None = None) -> bool:
    """True once for the right code or link secret; the code is spent either way after MAX_TRIES wrong ones."""
    global _pairing
    p = _pairing
    if not p or time.monotonic() > p["until"]:
        return False
    ok = (secret is not None and hmac.compare_digest(secret, p["secret"])) or \
         (code is not None and hmac.compare_digest(re.sub(r"\D", "", code), p["code"]))
    if ok:
        _pairing = None
        return True
    p["tries"] += 1
    if p["tries"] >= MAX_TRIES:
        _pairing = None
    return False


def device_name(ua: str) -> str:
    ua = ua or ""
    kind = "iPad" if "iPad" in ua else "iPhone" if "iPhone" in ua else \
        ("Android phone" if "Mobile" in ua else "Android tablet") if "Android" in ua else \
        "Mac" if "Macintosh" in ua else "Windows PC" if "Windows" in ua else "Linux PC" if "Linux" in ua else "Device"
    m = re.search(r"Android [\d.]+; ([^;)]+?)(?: Build/[^;)]*)?\)", ua)
    model = m.group(1).strip() if m and m.group(1).strip() not in ("K", "wv") else ""
    browser = "Firefox" if "Firefox/" in ua else "Edge" if "Edg/" in ua else "Samsung Internet" if "SamsungBrowser" in ua else \
        "Chrome" if "Chrome/" in ua else "Safari" if "Safari/" in ua else ""
    return " · ".join(x for x in (model or kind, browser) if x)


def add_device(ua: str) -> str:
    """Remembers a newly paired device; returns its token (only the hash is kept)."""
    token = secrets.token_urlsafe(32)
    ds = db.kv_get(DEVICES) or []
    stamp = now().isoformat(timespec="seconds")
    ds.append({"id": secrets.token_hex(4), "name": device_name(ua), "hash": _hash(token), "paired": stamp, "seen": stamp})
    db.kv_set(DEVICES, ds)
    return token


_seen: dict[str, float] = {}     # the last time each device's "seen" was written, so not every request writes


def device_for(token: str | None) -> dict | None:
    if not token:
        return None
    h = _hash(token)
    ds = db.kv_get(DEVICES) or []
    for d in ds:
        if hmac.compare_digest(d["hash"], h):
            if time.monotonic() - _seen.get(d["id"], 0) > 60:
                _seen[d["id"]] = time.monotonic()
                d["seen"] = now().isoformat(timespec="seconds")
                db.kv_set(DEVICES, ds)
            return d
    return None


def devices() -> list[dict]:
    return [{k: d[k] for k in ("id", "name", "paired", "seen")} for d in db.kv_get(DEVICES) or []]


def remove_device(did: str) -> None:
    db.kv_set(DEVICES, [d for d in db.kv_get(DEVICES) or [] if d["id"] != did])


def rename_device(did: str, name: str) -> None:
    name = name.strip()[:60]
    if name:
        db.kv_set(DEVICES, [{**d, "name": name} if d["id"] == did else d for d in db.kv_get(DEVICES) or []])


# ------------------------------------------------------------------ the listener
def status() -> dict:
    s = settings()
    return {**s, "running": running(), "error": _error, "addresses": addresses(), "pairing": pairing(),
            "devices": devices()}


async def start(app) -> None:
    """Starts the network listener (from the settings or the app's start). A port in use moves to the next free one and
    is remembered, so a tablet's saved address stays the same from then on."""
    global _server, _task, _error
    if running():
        return
    import uvicorn

    s = settings()
    _error = None
    for p in range(s["port"], s["port"] + 20):
        try:
            sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.bind(("0.0.0.0", p))
        except OSError:
            sock.close()
            continue
        if p != s["port"]:
            db.kv_set(KEY, {**s, "port": p})
        # lifespan "off": the app's start-up already ran on the main listener
        cfg = uvicorn.Config(app, lifespan="off", log_config=None, timeout_graceful_shutdown=2)
        server = bus.server(cfg, p)
        _server = server
        # Server.serve() would take over Ctrl+C from the main listener; _serve() is the same without the signal handlers
        _task = asyncio.create_task(server._serve(sockets=[sock]), name="lan")
        for _ in range(100):
            if server.started or _task.done():
                break
            await asyncio.sleep(0.05)
        if _task.done() and not server.started:
            _server = None
            _error = f"The network listener didn't start: {_task.exception()!r}"[:300]
            log.error(_error)
        else:
            log.info("network access on port %d (%s)", p, ", ".join(addresses()) or "no network address found")
        return
    _error = f"No free port from {s['port']} to {s['port'] + 19}."
    log.error("network access: %s", _error)


async def stop() -> None:
    global _server, _task
    server, task = _server, _task
    _server = _task = None
    if server is None:
        return
    server.should_exit = True
    if task is not None:
        try:
            await asyncio.wait_for(task, 5)
        except Exception:  # noqa: BLE001
            task.cancel()
    log.info("network access off")


async def set_on(app, on: bool) -> dict:
    db.kv_set(KEY, {**settings(), "on": on})
    if on:
        await start(app)
        if running() and not devices() and not pairing():
            new_code()
    else:
        global _pairing
        _pairing = None
        await stop()
    return status()
