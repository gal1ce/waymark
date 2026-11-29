"""In-process pub/sub so every change reaches open browser tabs over SSE."""
from __future__ import annotations

import asyncio
import json
from typing import Any

_subs: dict[asyncio.Queue, int | None] = {}   # queue → the port of the listener its stream came in on
_loop: asyncio.AbstractEventLoop | None = None


def bind_loop(loop: asyncio.AbstractEventLoop) -> None:
    global _loop
    _loop = loop


def subscribe(port: int | None = None) -> asyncio.Queue:
    q: asyncio.Queue = asyncio.Queue(maxsize=200)
    _subs[q] = port
    return q


def unsubscribe(q: asyncio.Queue) -> None:
    _subs.pop(q, None)


def close(port: int | None = None) -> None:
    """Ends the open streams (all, or those of one listener) so a server that is stopping isn't kept waiting for them:
    each gets None, which its stream takes as the end. Call on the event loop."""
    for q, p in list(_subs.items()):
        if port is None or p == port:
            while True:
                try:
                    q.put_nowait(None)
                    break
                except asyncio.QueueFull:
                    q.get_nowait()


def server(config, port: int):
    """A uvicorn server that ends the open streams first when it stops, instead of waiting out its grace time on them
    and then cutting them off (which logs a CancelledError)."""
    import uvicorn

    class _Server(uvicorn.Server):
        async def shutdown(self, sockets=None):
            close(port)
            await super().shutdown(sockets)

    return _Server(config)


def publish(kind: str, data: Any = None) -> None:
    """Safe to call from any thread."""
    msg = json.dumps({"kind": kind, "data": data}, ensure_ascii=False)

    def _put() -> None:
        for q in list(_subs):
            try:
                q.put_nowait(msg)
            except asyncio.QueueFull:
                pass

    if _loop is None:
        return
    try:
        running = asyncio.get_running_loop()
    except RuntimeError:
        running = None
    if running is _loop:
        _put()
    else:
        _loop.call_soon_threadsafe(_put)
