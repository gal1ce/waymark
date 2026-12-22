"""HTTP API + SSE stream. Run: uv run uvicorn app.main:app --port 8723"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import secrets
import subprocess
from contextlib import asynccontextmanager
from datetime import date, timedelta
from pathlib import Path
from urllib.parse import quote

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from starlette.background import BackgroundTask

from . import (account, agent, attach, backup, beej, bus, codecheck, coach, config, db, explainers, health, insights, khan, library, llm, lessons, monitor, notes, notices, projects, tikz,
               lan, onboarding, planlog, planner, practice, profile, providers, reset, seed, state, tests_eod, tracks, updates, xp)
from .config import (APP_ROOT, COACH_MD, DATA_DIR, DB_PATH, FAKE_CLOCK, KINTSUGI, STUDY_REPO, has_api_key,
                     now, today)

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("ctu.main")

_bg: set[asyncio.Task] = set()


def _done(t: asyncio.Task) -> None:
    _bg.discard(t)
    if not t.cancelled() and t.exception():
        log.error("background task %s failed", t.get_name(), exc_info=t.exception())
        health.warn(f"bg_{t.get_name()}", f"Background job '{t.get_name()}' failed: {t.exception()!r}"[:300])


def spawn(coro, name: str | None = None) -> None:
    t = asyncio.create_task(coro, name=name or getattr(coro, "__name__", "task"))
    _bg.add(t)
    t.add_done_callback(_done)


# background jobs that only plan days: a start over, an account delete or a restore stops them instead of waiting
# minutes for the model (each one is spawned on its own, so cancelling it stops nothing else)
PLANNING_JOBS = ("horizon", "resume_closes", "close_")
PLANNING_WAIT_SEC = 20   # for planning a request or the minute tick is doing; those are not cancelled


@asynccontextmanager
async def _planning_stopped():
    """Holds the planner's lock while the database is swapped. Planning running in the background is cancelled: the
    days it would write belong to the database that is going away. Nothing is half-written by the cancel, since every
    write happens in one transaction after the model has answered."""
    for t in list(_bg):
        if not t.done() and t.get_name().startswith(PLANNING_JOBS):
            t.cancel()
    try:
        await asyncio.wait_for(planner._lock.acquire(), PLANNING_WAIT_SEC)
    except TimeoutError:
        raise state.Refused("The app is planning days right now. Try again in a minute.") from None
    planner.held_for_swap = True
    try:
        yield
    finally:
        planner.held_for_swap = False
        planner._lock.release()


def _startup_backup() -> None:
    last = db.kv_get("last_backup")
    if not last or last["ts"][:10] < today().isoformat():
        try:
            db.backup(f"{today().isoformat()}-start")
        except Exception:  # noqa: BLE001
            log.exception("startup backup failed")
            health.warn("backup", "The startup backup of the database failed; see the server log.")


@asynccontextmanager
async def lifespan(app: FastAPI):
    db.allow_default_db()
    providers.migrate_legacy_key()
    bus.bind_loop(asyncio.get_running_loop())
    seed.seed_if_empty()
    backup.cleanup()
    db.drop_temporary()   # a temporary chat lasts only while it is open; the last run's are gone
    # Before anything is served: a stopped server leaves timers running and tests half-written, and a day
    # left open overnight is closed here, so the morning auto-close can't race the user's first task.
    state.pause_all("server start")
    n = tests_eod.fail_interrupted()
    if n:
        log.info("%d test generation(s) interrupted by the last shutdown marked failed", n)
    closed = planner.close_overdue_now()
    for ds in closed:
        await planner._run_steps(ds, only_fast=True)
    _startup_backup()
    library.resume()
    spawn(monitor.watch_repo(), "watcher")
    spawn(monitor.tick_loop(planner.close_day), "tick")
    spawn(planner.resume_closes(force=True), "resume_closes")
    spawn(planner.ensure_horizon(), "horizon")
    if profile.has("khan"):
        khan.prefetch()
    planlog.write()
    if lan.settings()["on"]:
        await lan.start(app)     # a tablet paired earlier can reach the app again
    yield
    await lan.stop()
    for t in list(_bg):
        t.cancel()
    await asyncio.gather(*_bg, return_exceptions=True)
    db.checkpoint()


app = FastAPI(lifespan=lifespan)

# ------------------------------------------------------------------ request guard
# The API binds to 127.0.0.1, but any web page in the browser can still send requests to it. Only requests
# addressed to this machine by name (no DNS rebinding) and coming from the app's own pages get through.
LOCAL_HOSTS = {"127.0.0.1", "localhost", "[::1]"}
DEV_ORIGINS = {"http://localhost:5173", "http://127.0.0.1:5173"}   # vite dev server proxy
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}


def _hostname(host: str) -> str:
    return host.split("]")[0] + "]" if host.startswith("[") else host.rsplit(":", 1)[0]


# Open to a device on the network that isn't paired yet: the app page itself (it shows how to pair) and pairing.
LAN_OPEN = ("/assets/", "/api/lan/pair", "/pair")
LAN_PUBLIC_FILES = {"/", "/index.html", "/favicon.svg", "/manifest.webmanifest", "/waymark-light.svg", "/waymark-dark.svg",
                    "/icon-192.png", "/icon-512.png", "/icon-maskable.png", "/apple-touch-icon.png"}


def _on_lan(request: Request) -> bool:
    """The request came in on the network listener (lan.py), not on the computer's own 127.0.0.1 one."""
    p = lan.port()
    server = request.scope.get("server") or (None, None)
    return p is not None and server[1] == p


@app.middleware("http")
async def guard(request: Request, call_next):
    host = request.headers.get("host", "")
    path = request.url.path
    on_lan = _on_lan(request)
    if on_lan:
        # a paired tablet or phone: addressed by IP (or this computer's name), and carrying its device cookie
        if not lan.is_lan_host(_hostname(host)):
            return JSONResponse({"error": "Unknown host."}, status_code=421)
        device = lan.device_for(request.cookies.get(lan.COOKIE))
        if device is None and not (path.startswith(LAN_OPEN) or path in LAN_PUBLIC_FILES or not path.startswith("/api/")):
            return JSONResponse({"error": "This device isn't paired with the computer yet.", "pair": True}, status_code=401)
        if device is not None and path.startswith(lan.LOCAL_ONLY) and not path.startswith("/api/lan/pair"):
            return JSONResponse({"error": "This can only be done on the computer Waymark runs on."}, status_code=403)
        request.state.device = device
    elif _hostname(host) not in LOCAL_HOSTS:
        return JSONResponse({"error": "Unknown host."}, status_code=421)
    origin = request.headers.get("origin")
    if origin is not None and origin not in {f"http://{host}"} | DEV_ORIGINS:
        return JSONResponse({"error": "Cross-site request refused."}, status_code=403)
    if request.method not in SAFE_METHODS:
        site = request.headers.get("sec-fetch-site")
        if site not in (None, "same-origin", "none") and origin not in DEV_ORIGINS:
            return JSONResponse({"error": "Cross-site request refused."}, status_code=403)
        # a custom header can't be sent by a plain form or a no-cors fetch from another site
        if request.url.path.startswith("/api/") and request.headers.get("x-ctu") != "1":
            return JSONResponse({"error": "Missing X-CTU header."}, status_code=403)
    return await call_next(request)


@app.exception_handler(state.Refused)
async def refused(_: Request, e: state.Refused):
    return JSONResponse({"error": str(e)}, status_code=409)


# ------------------------------------------------------------------ read
@app.get("/api/meta")
def meta():
    return {"has_api_key": has_api_key(), "model": _active_model(), "repo": str(STUDY_REPO), "start_date": config.start_date().isoformat(),
            "coach_name": coach.settings()["name"], "coach_avatar": _avatar_url(), "coach_mascot": coach.mascot(), "today": today().isoformat(), "now": now().isoformat(timespec="seconds"),
            "thresholds": profile.thresholds(), "warnings": health.warnings(), "fake_clock": FAKE_CLOCK,
            "plan": {"key": profile.key(), "ready": profile.ready(), "label": profile.active().get("label", ""),
                     "modules": profile.modules(), "tracks": [t["key"] for t in profile.tracks() if t.get("key")]},
            "ai_primary": providers.primary()}


def _avatar_url() -> str | None:
    name = coach.avatar()
    return f"/api/coach/avatar/{name}" if name else None


def _paths() -> dict:
    """The folders and files the active plan uses (a custom plan has no COACH.md, Kintsugi or Khan content)."""
    out = {}
    if profile.is_ctu() or profile.has("repo") or STUDY_REPO.is_dir():
        out["study repo"] = {"path": str(STUDY_REPO), "ok": STUDY_REPO.is_dir()}
    if profile.is_ctu():
        out["COACH.md"] = {"path": str(COACH_MD), "ok": COACH_MD.is_file()}
        out["Kintsugi"] = {"path": str(KINTSUGI), "ok": KINTSUGI.is_dir()}
    out["data folder"] = {"path": str(DATA_DIR), "ok": DATA_DIR.is_dir()}
    out["database"] = {"path": str(DB_PATH), "ok": DB_PATH.is_file()}
    if profile.key() == "custom":
        out["PLAN.md"] = {"path": str(planlog.path()), "ok": planlog.path().is_file()}
    if profile.has("khan"):
        out["Kolibri (Khan content)"] = {"path": str(khan.KOLIBRI_HOME), "ok": khan.channel_db().exists()}
    return out


@app.get("/api/health")
def health_view():
    """Everything that can silently go wrong, in one place (the Health panel on the Profile page)."""
    last = db.kv_get("last_backup")
    writes = db.q("SELECT ts, data FROM events WHERE type='external_write' ORDER BY id DESC LIMIT 15")
    return {
        "api_key": has_api_key(), "fake_clock": FAKE_CLOCK, "now": now().isoformat(timespec="seconds"),
        "paths": _paths(),
        "watcher": monitor.WATCH, "sandbox": codecheck.SANDBOX,
        "last_backup": last, "backups": len(list(db.backup_dir().glob("ctu-*.db"))) if db.backup_dir().exists() else 0,
        "close_jobs": planner.close_jobs(), "runway": planner.check_runway(), "phases": planner.phases(),
        "schema_version": db.schema_version(), "warnings": health.warnings(),
        "external_writes": [{"ts": w["ts"], **json.loads(w["data"])} for w in writes],
    }


@app.post("/api/health/retry")
async def health_retry():
    """Run unfinished close steps now instead of waiting for the next retry."""
    await planner.resume_closes(force=True)
    return health_view()


@app.get("/api/phases")
def phases_list():
    """Next phases of the curriculum; each changes the plan only after the user approves it."""
    return {"phases": planner.phases(), "runway": planner.check_runway()}


@app.post("/api/phases/{key}/approve")
def phase_approve(key: str):
    return {"phases": planner.set_phase(key, True), "runway": planner.check_runway()}


@app.delete("/api/phases/{key}/approve")
def phase_withdraw(key: str):
    return {"phases": planner.set_phase(key, False), "runway": planner.check_runway()}


@app.delete("/api/health/warnings/{key}")
def warning_dismiss(key: str):
    health.clear(key)
    return {"warnings": health.warnings()}


@app.get("/api/overview")
def overview():
    return state.overview()


def _day_view(ds: str) -> dict:
    """A day; one not written yet while the planner is at work is 'planning' (it fills in when the planner is done),
    not 'no plan for this day'."""
    d = state.get_day(ds)
    return d | {"planning": not d.get("exists") and planner._lock.locked() and not planner.held_for_swap}


@app.get("/api/day/{ds}")
def day(ds: str):
    return _day_view(ds)


@app.get("/api/today")
def today_view():
    return _day_view(today().isoformat()) | {"now": now().isoformat(timespec="seconds"),
                                                 "current": state.current_task()}


# ------------------------------------------------------------------ tasks
class Score(BaseModel):
    percent: float


@app.post("/api/tasks/{tid}/score")
def task_score(tid: int, body: Score):
    return state.record_khan_score(tid, body.percent)


class ResultIn(BaseModel):
    value: float


@app.post("/api/tasks/{tid}/result")
def task_result(tid: int, body: ResultIn):
    """The number a task keeps (a drill's score), entered on its card."""
    return state.record_result(tid, body.value)


@app.post("/api/tasks/{tid}/compile")
async def task_compile(tid: int):
    t = state.get_task(tid)
    state.require_active(t["date"])
    return {"results": await monitor.compile_task(tid)}


PRACTICE_KINDS = ("practice", "review")   # tasks whose problems the app can write and check itself


@app.post("/api/tasks/{tid}/practice")
async def task_practice(tid: int):
    """A problem task's practice set: original problems of the kind the task asks for, on the Tests page. One open set per
    task: asking again while one is unfinished returns it."""
    task = db.decode(state.get_task(tid))
    if task["kind"] not in PRACTICE_KINDS:
        raise state.Refused("Practice sets belong to problem and review tasks.")
    if task["date"] > today().isoformat():
        raise state.Refused("That day hasn't started yet.")
    open_ = db.q1("SELECT id FROM tests WHERE kind='practice' AND task_id=? AND cancelled=0 "
                  "AND status IN ('generating','ready','in_progress') ORDER BY id DESC LIMIT 1", (tid,))
    if open_:
        return {"id": open_["id"], "existing": True}
    meta = task.get("meta") or {}
    tr = profile.track(meta.get("track", "")) if meta.get("track") else None
    units = (tr or {}).get("units") or []
    unit = units[meta["unit"]] if isinstance(meta.get("unit"), int) and meta["unit"] < len(units) else None
    topic = unit["title"] if unit else re.sub(r"\s*·\s*problems.*$", "", task["title"]).strip() or task["title"]
    if task["kind"] == "review":
        # a review task is about a sticking point: its open ones say what went wrong, so the set aims there
        stuck = db.q("SELECT summary, detail FROM stuck WHERE resolved=0 AND (task_id=? OR date>=?) ORDER BY id DESC LIMIT 6",
                     (tid, (today() - timedelta(days=7)).isoformat()))
        if stuck:
            task["detail"] = (task.get("detail") or "") + "\n\nOpen sticking points: " + "; ".join(
                s["summary"] + (f" ({s['detail']})" if s["detail"] else "") for s in stuck)
    ask = (task.get("detail") or "").split("\n\nWrite full solutions")[0].strip()
    text = "\n".join(x for x in (f"Task: {task['title']}", f"Course: {tr['label']}" if tr else "",
                                 f"Unit objective: {unit.get('objective', '')}" if unit else "", f"It asks for: {ask}" if ask else "") if x)
    spec = practice.resolve(practice.Intent(topics=practice.topics_in(topic), label=topic, count=6), None) | {"task": text}
    test_id = tests_eod.create_practice(spec, tid)
    spawn(tests_eod.fill(test_id))
    return {"id": test_id, "existing": False}


@app.post("/api/tasks/{tid}/lesson")
async def task_lesson(tid: int):
    """A short in-app lesson for a study task of a custom plan: the idea, a worked example of a different problem,
    common mistakes and where to read on. Written once, kept on the task."""
    task = db.decode(state.get_task(tid))
    meta = task.get("meta") or {}
    if meta.get("lesson"):
        return {"lesson": meta["lesson"]}
    tr = profile.track(meta.get("track") or "")
    if task["kind"] != "read" or not tr:
        raise state.Refused("Lessons belong to study tasks of your plan.")
    if task["date"] > today().isoformat():
        raise state.Refused("That day hasn't started yet.")
    job = _lesson_jobs.get(tid)
    if job is None:   # a second click, or another device, waits for the same lesson instead of writing another
        job = _lesson_jobs[tid] = asyncio.ensure_future(_write_lesson(tid, task, tr))
        job.add_done_callback(lambda _: _lesson_jobs.pop(tid, None))
    return {"lesson": await asyncio.shield(job)}


_lesson_jobs: dict[int, asyncio.Future] = {}


async def _write_lesson(tid: int, task: dict, tr: dict) -> str:
    lv = lessons.Live(tid)
    m = task.get("meta") or {}
    units = tr.get("units") or []
    unit = units[m["unit"]].get("title") if isinstance(m.get("unit"), int) and m["unit"] < len(units) else None
    lv.log(f"Read the unit{': ' + unit if unit else ''} ({tr.get('label', 'your track')})")
    try:
        text = await lessons.write(task, tr, lv.on)
    except Exception as e:
        lv.log(f"Failed: {e}", "err")
        lv.phase("failed")
        raise
    meta = db.decode(state.get_task(tid)).get("meta") or {}   # re-read: the task may have changed while it was written
    meta["lesson"] = text
    db.ex("UPDATE tasks SET meta=? WHERE id=?", (json.dumps(meta, ensure_ascii=False), tid))
    state.log_event("lesson_written", tid, {})
    lv.d["text"] = text
    lv.log(f"Ready in {lv.elapsed():.1f} s", "done")
    lv.phase("ready")
    return text


@app.get("/api/tasks/{tid}/lesson/live")
def task_lesson_live(tid: int):
    """The lesson being written for this task right now, if any (a page opened mid-way)."""
    return {"live": lessons.live(tid)}


@app.post("/api/tasks/{tid}/explain-now")
def task_explain_now(tid: int):
    """The user asks for concept explanations before the task's first 30 minutes are up. They open for this task
    (never the solution or the code), and the coach is told it was the user's choice and when."""
    task = db.decode(state.get_task(tid))
    state.require_active(task["date"])
    meta = task.get("meta") or {}
    if not meta.get("explain_early"):
        mins = state.minutes_on_task(tid)
        meta["explain_early"] = max(0, mins)
        db.ex("UPDATE tasks SET meta=? WHERE id=?", (json.dumps(meta, ensure_ascii=False), tid))
        state.log_event("explain_now", tid, {"minutes": mins})
        bus.publish("task", {"id": tid})
    return {"ok": True, "explain_early": meta["explain_early"]}


class StepsIn(BaseModel):
    done: list[int]   # the indexes of the steps ticked off


@app.put("/api/tasks/{tid}/steps")
def task_steps(tid: int, body: StepsIn):
    """Ticks on a task's steps: the user's own progress inside the task; the task is finished with Done."""
    task = db.decode(state.get_task(tid))
    state.require_active(task["date"])
    meta = task.get("meta") or {}
    n = len(meta.get("steps") or [])
    meta["steps_done"] = sorted({i for i in body.done if 0 <= i < n})
    db.ex("UPDATE tasks SET meta=? WHERE id=?", (json.dumps(meta, ensure_ascii=False), tid))
    bus.publish("task", {"id": tid})
    return {"ok": True, "steps_done": meta["steps_done"]}


@app.post("/api/tasks/{tid}/{action}")
def task_action(tid: int, action: str):
    if action == "start":
        state.start_task(tid)
    elif action == "pause":
        state.pause_task(tid)
    elif action == "done":
        return state.complete_task(tid)
    elif action == "reopen":
        state.reopen_task(tid)
    else:
        raise HTTPException(404)
    return {"ok": True}


class StuckIn(BaseModel):
    summary: str
    task_id: int | None = None


@app.post("/api/stuck")
def stuck_add(body: StuckIn):
    tid = body.task_id or (state.current_task() or {}).get("id")
    sid = state.add_stuck("manual", body.summary.strip()[:300], tid, dedupe_min=0)
    return {"id": sid}


@app.post("/api/stuck/{sid}/resolve")
def stuck_resolve(sid: int):
    state.resolve_stuck(sid)
    return {"ok": True}


class Heartbeat(BaseModel):
    input: bool = False
    view: str = ""
    kintsugi_file: str = ""


@app.post("/api/heartbeat")
def heartbeat(body: Heartbeat):
    db.kv_set("last_seen", db.ts())   # the app is open: running timers keep counting
    if body.input:
        db.kv_set("last_site_input", db.ts())
        if body.kintsugi_file:
            cur = state.current_task()
            if cur and cur["kind"] == "kintsugi_read":
                state.log_event("reader_activity", cur["id"], {"file": body.kintsugi_file})
    return {"ok": True}


# ------------------------------------------------------------------ day
class CloseIn(BaseModel):
    confirm: bool = False


def close_checklist(ds: str) -> list[dict]:
    """What is still open before closing; the UI shows it, and closing with open items needs confirm=true."""
    test = db.q1("SELECT status FROM tests WHERE date=? AND kind='eod' ORDER BY id DESC LIMIT 1", (ds,))
    running = db.q1("SELECT title FROM tasks WHERE date=? AND status='doing' LIMIT 1", (ds,))
    day = db.q1("SELECT summary FROM days WHERE date=?", (ds,))
    return [
        {"key": "test", "ok": bool(test and test["status"] == "submitted"),
         "label": "End-of-day test submitted" if test and test["status"] == "submitted"
         else f"End-of-day test is {'not started' if not test else test['status'].replace('_', ' ')}"},
        {"key": "timer", "ok": not running, "label": "No timer running" if not running
         else f"'{running['title']}' is still running (it will be stopped)"},
        {"key": "notes", "ok": bool(day and day["summary"]), "label": "Day notes written" if day and day["summary"]
         else "No day notes (optional)", "optional": True},
    ]


@app.get("/api/day/{ds}/close")
def close_check(ds: str):
    return {"checklist": close_checklist(ds), "job": planner.close_jobs().get(ds)}


@app.post("/api/day/{ds}/close")
async def close(ds: str, body: CloseIn | None = None):
    if state.day_status(ds) != "active":
        raise state.Refused("Only today can be closed.")
    open_items = [c for c in close_checklist(ds) if not c["ok"] and not c.get("optional")]
    if open_items and not (body and body.confirm):
        raise state.Refused("Not everything is finished: " + "; ".join(c["label"] for c in open_items) + ".")
    spawn(planner.close_day(ds), f"close_{ds}")
    return {"ok": True}


class NotesIn(BaseModel):
    text: str


@app.put("/api/day/{ds}/notes")
def day_notes(ds: str, body: NotesIn):
    state.set_day_notes(ds, body.text)
    return {"ok": True}


# ------------------------------------------------------------------ chat
@app.get("/api/chat")
def chat_get():
    return agent.chat_log(today().isoformat())


class ChatIn(BaseModel):
    text: str
    convo_id: int | None = None
    new: bool = False
    exam: bool = False   # asked from a graded test that is open: closed book (see agent.closed_book)
    project_id: int | None = None   # a new conversation starts inside this project
    temporary: bool = False         # a new conversation that is kept only while it is open (never listed or backed up)
    files: list[str] = []           # ids from POST /api/chat/files: screenshots, photos, PDFs, text or code files


def _chat_checks(body: ChatIn) -> tuple[str, int, bool, list[dict]]:
    if not has_api_key():
        raise state.Refused("The agent needs ANTHROPIC_API_KEY: add it to ctu-app/.env and restart the server.")
    text = body.text.strip()
    files = attach.resolve(body.files)
    if not text and not files:
        raise state.Refused("Empty message.")
    closed = agent.closed_book(body.exam)
    return text[:4000], agent.prepare(body.convo_id, body.new, closed, body.project_id, body.temporary), closed, files


class FileIn(BaseModel):
    name: str
    mime: str = ""
    data: str   # base64


@app.post("/api/chat/files")
def chat_file_add(body: FileIn):
    """A file for the next message: stored by its content, so adding the same screenshot twice keeps one copy."""
    return attach.save(body.name, body.mime, body.data)


@app.get("/api/chat/files/{fid}")
def chat_file_get(fid: str):
    p, m = attach.path(fid), attach.info(fid)
    if not p or not m:
        raise HTTPException(404, "No such file.")
    # a text file is shown as text, never run as a page; a picture or PDF as itself
    mime = "text/plain; charset=utf-8" if m["kind"] == "text" else m["mime"]
    return FileResponse(p, media_type=mime, headers={"Cache-Control": "private, max-age=31536000, immutable",
                                                     "X-Content-Type-Options": "nosniff",
                                                     "Content-Disposition": f"inline; filename*=UTF-8''{quote(m['name'])}"})


async def _name_convo(cid: int, text: str, reply: str) -> None:
    """The model names a conversation after its first reply (coach.name_convo); the sidebar picks it up."""
    if await coach.name_convo(cid, text, reply):
        bus.publish("chat", {"state": "renamed", "convo": cid})


def _after_turn(cid: int, text: str, ev: dict) -> None:
    c = coach.convo(cid)
    if c and c["auto_title"] and not c["temporary"]:
        spawn(_name_convo(cid, text, ev.get("reply") or ""), "name_convo")


@app.post("/api/chat")
async def chat_post(body: ChatIn):
    """Non-streaming fallback."""
    text, cid, closed, files = _chat_checks(body)
    try:
        reply = await agent.chat(text, cid, closed, files)
    except Exception as e:
        raise HTTPException(502, f"Agent error: {e}")
    _after_turn(cid, text, {"reply": reply})
    return {"reply": reply, "convo_id": cid}


@app.post("/api/chat/stream")
async def chat_stream(body: ChatIn):
    text, cid, closed, files = _chat_checks(body)

    async def gen():
        async for ev in agent.chat_events(text, cid, closed, files):
            if ev["type"] == "done":
                _after_turn(cid, text, ev)
            yield f"data: {json.dumps(ev, ensure_ascii=False)}\n\n"

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


class RateIn(BaseModel):
    rating: int   # 1 up, -1 down, 0 neither


@app.put("/api/chat/{mid}/rating")
def chat_rate(mid: int, body: RateIn):
    coach.rate_message(mid, body.rating)
    return {"ok": True}


@app.delete("/api/chat/{mid}")
def chat_delete(mid: int):
    coach.delete_message(mid)
    bus.publish("chat", {"state": "deleted"})
    return {"ok": True}


# ------------------------------------------------------------------ conversations
class ConvoIn(BaseModel):
    title: str = ""
    project_id: int | None = None


class ConvoPatch(BaseModel):
    title: str | None = None
    pinned: bool | None = None
    project_id: int | None = None    # 0 takes it out of its project
    move: bool = False               # project_id is meant (None alone can't say "leave it")


@app.get("/api/convos")
def convos_list():
    return {"convos": coach.convos(), "default": coach.default_convo(), "today": today().isoformat()}


@app.post("/api/convos")
def convos_create(body: ConvoIn):
    return coach.convo(coach.create_convo(body.title, body.project_id))


@app.get("/api/convos/{cid}")
def convo_get(cid: int):
    c = coach.convo(cid)
    if not c:
        raise HTTPException(404, "No such conversation.")
    return {**c, "messages": coach.messages(cid)}


@app.patch("/api/convos/{cid}")
def convo_patch(cid: int, body: ConvoPatch):
    if body.title is not None:
        coach.rename_convo(cid, body.title)
    if body.pinned is not None:
        coach.pin_convo(cid, body.pinned)
    if body.move:
        coach.move_convo(cid, body.project_id)
    bus.publish("chat", {"state": "renamed"})
    return coach.convo(cid)


# ------------------------------------------------------------------ projects
class ProjectIn(BaseModel):
    name: str
    description: str = ""


class ProjectPatch(BaseModel):
    name: str | None = None
    description: str | None = None
    instructions: str | None = None
    pinned: bool | None = None
    archived: bool | None = None
    account_memory: bool | None = None


class TextDocIn(BaseModel):
    name: str = ""
    text: str


class ProjectNoteIn(BaseModel):
    text: str


def _project_view(pid: int) -> dict:
    return {**projects.need(pid), "files": projects.files(pid), "memory": coach.memory(pid),
            "convos": coach.convos(project_id=pid)}


@app.get("/api/projects")
def projects_list(archived: bool = False):
    return {"projects": projects.all_projects(archived)}


@app.post("/api/projects")
def projects_create(body: ProjectIn):
    pid = projects.create(body.name, body.description)
    bus.publish("projects", {})
    return _project_view(pid)


@app.get("/api/projects/{pid}")
def project_get(pid: int):
    return _project_view(pid)


@app.patch("/api/projects/{pid}")
def project_patch(pid: int, body: ProjectPatch):
    projects.update(pid, **body.model_dump())
    bus.publish("projects", {})
    return _project_view(pid)


@app.delete("/api/projects/{pid}")
def project_delete(pid: int):
    projects.delete(pid)
    bus.publish("projects", {})
    bus.publish("chat", {"state": "deleted"})
    return {"ok": True}


@app.post("/api/projects/{pid}/files")
async def project_upload(pid: int, request: Request):
    """The file is the body; its name comes in the x-name header (URL-encoded)."""
    from urllib.parse import unquote
    if int(request.headers.get("content-length") or 0) > projects.MAX_FILE_BYTES:
        raise state.Refused(f"The file is larger than {projects.MAX_FILE_BYTES // (1024 * 1024)} MB.")
    name = unquote(request.headers.get("x-name", "")) or "Document"
    data = await request.body()
    r = await asyncio.to_thread(projects.add_upload, pid, name, data, request.headers.get("content-type", ""))
    bus.publish("projects", {})
    return {**_project_view(pid), "added": r}


@app.post("/api/projects/{pid}/texts")
def project_text(pid: int, body: TextDocIn):
    r = projects.add_text(pid, body.name, body.text)
    bus.publish("projects", {})
    return {**_project_view(pid), "added": r}


@app.get("/api/projects/{pid}/files/{fid}")
def project_file(pid: int, fid: int):
    return projects.file_text(pid, fid)


@app.delete("/api/projects/{pid}/files/{fid}")
def project_file_delete(pid: int, fid: int):
    projects.remove_file(pid, fid)
    bus.publish("projects", {})
    return _project_view(pid)


# ------------------------------------------------------------------ the library (app/library.py)
class LibTextIn(BaseModel):
    name: str = ""
    text: str
    kind: str = ""
    note: str = ""


class LibEditIn(BaseModel):
    name: str | None = None
    kind: str | None = None
    note: str | None = None


class LibTestIn(BaseModel):
    ids: list[int]
    count: int = 0
    difficulty: str = "auto"


class LibReviewIn(BaseModel):
    lang: str = "en"


def _library_view() -> dict:
    return {"docs": library.all_docs(), "kinds": list(library.KINDS), "max_docs": library.MAX_DOCS,
            "max_mb": library.MAX_BYTES // (1024 * 1024), "review": library.review_state()}


@app.get("/api/library")
def library_list():
    return _library_view()


@app.post("/api/library/files")
async def library_upload(request: Request):
    """The file is the body; its name, kind and note come in x-name, x-kind and x-note (URL-encoded)."""
    from urllib.parse import unquote
    if int(request.headers.get("content-length") or 0) > library.MAX_BYTES:
        raise state.Refused(f"The file is larger than {library.MAX_BYTES // (1024 * 1024)} MB.")
    h = request.headers
    data = await request.body()
    doc = await asyncio.to_thread(library.add_upload, unquote(h.get("x-name", "")) or "Document", data,
                                  h.get("content-type", ""), unquote(h.get("x-kind", "")), unquote(h.get("x-note", "")))
    library.start(doc["id"])
    bus.publish("library", {"id": doc["id"]})
    return {**_library_view(), "added": doc}


@app.post("/api/library/texts")
async def library_text(body: LibTextIn):
    doc = library.add_text(body.name, body.text, body.kind, body.note)
    library.start(doc["id"])
    bus.publish("library", {"id": doc["id"]})
    return {**_library_view(), "added": doc}


@app.get("/api/library/{did}")
def library_doc(did: int):
    return library.view(did)


@app.put("/api/library/{did}")
def library_edit(did: int, body: LibEditIn):
    library.update(did, body.name, body.kind, body.note)
    bus.publish("library", {"id": did})
    return _library_view()


@app.delete("/api/library/{did}")
def library_delete(did: int):
    library.remove(did)
    bus.publish("library", {"id": did})
    return _library_view()


@app.post("/api/library/{did}/retry")
async def library_retry(did: int):
    library.retry(did)
    return _library_view()


@app.post("/api/library/review")
async def library_review(body: LibReviewIn):
    """What the user's material shows against their goal, and what is missing (one model call, on request)."""
    if not has_api_key():
        raise state.Refused("The review needs an AI provider (Settings → AI providers).")
    try:
        await library.review(body.lang)
    except RuntimeError as e:   # no provider answered, a refusal, a reply that wasn't the JSON asked for
        raise state.Refused(str(e)) from None
    return _library_view()


@app.post("/api/library/test")
async def library_test(body: LibTestIn):
    """A practice test written from these documents (an exam paper among them sets the style of the questions)."""
    from . import agent
    ids = list(dict.fromkeys(i for i in body.ids if i))[:8]
    docs = [library.get(i) for i in ids]
    if not docs or not any(d["text"] for d in docs):
        raise state.Refused("Pick documents whose text has been read.")
    if not has_api_key():
        raise state.Refused("Tests from documents need an AI provider (Settings → AI providers).")
    diff = body.difficulty if body.difficulty in practice.LEVELS else None
    it = practice.Intent(label="From " + ", ".join(d["name"] for d in docs)[:160], count=body.count or None, level=diff)
    spec = {**practice.resolve(it, None), "documents": ids}
    tid = agent.make_practice_test(spec)
    return {"id": tid}


@app.post("/api/projects/{pid}/memory")
def project_memory_add(pid: int, body: ProjectNoteIn):
    projects.need(pid)
    coach.add_memory(body.text, pid)
    return _project_view(pid)


@app.delete("/api/projects/{pid}/memory/{mid}")
def project_memory_delete(pid: int, mid: int):
    db.ex("DELETE FROM coach_memory WHERE id=? AND project_id=?", (mid, pid))
    return _project_view(pid)


@app.delete("/api/convos/{cid}")
def convo_delete(cid: int):
    c = coach.convo(cid)
    if c and c["temporary"] and cid in agent.LIVE:
        agent.DROP.add(cid)   # left mid-reply: it goes when the reply ends
        return {"ok": True}
    coach.delete_convo(cid)
    bus.publish("chat", {"state": "deleted"})
    return {"ok": True}


# ------------------------------------------------------------------ coach settings
class CoachIn(BaseModel):
    name: str
    personality: str = ""
    verbosity: int = 2
    effort: str = "low"
    model: str = ""
    language: str = "auto"


class NoteIn(BaseModel):
    text: str


def _coach_view():
    pid = providers.primary()
    s = providers.settings()
    # for the composer's model menu: which provider answers, the models it would use, the efforts it takes, and the
    # other providers that are ready (picking one puts it first)
    return {**coach.settings(), "memory": coach.memory(), "verbosity_labels": coach.VERBOSITY, "effort_labels": coach.EFFORTS,
            "language_labels": coach.LANGUAGES, "model_active": coach.chat_model(), "provider": coach.provider(),
            "provider_id": pid or "", "effort_levels": providers.EFFORT_LEVELS.get(pid, []) if pid else [],
            "models_known": ({"main": s["models"][pid]["main"], "chat": s["models"][pid]["chat"],
                              "default_main": providers.PROVIDERS[pid].main, "default_chat": providers.PROVIDERS[pid].chat}
                             if pid else None),
            "ready": [{"id": p, "label": providers.PROVIDERS[p].label} for p in s["order"] if providers.ready(p, s)]}


@app.get("/api/coach")
def coach_get():
    return _coach_view()


@app.put("/api/coach")
def coach_put(body: CoachIn):
    coach.save_settings(body.name, body.personality, body.verbosity, body.effort, body.model, body.language)
    bus.publish("coach", {})
    return _coach_view()


class MascotIn(BaseModel):
    mascot: str


@app.put("/api/coach/mascot")
def coach_mascot_put(body: MascotIn):
    coach.save_mascot(body.mascot)
    bus.publish("coach", {})
    return {"coach_mascot": coach.mascot()}


@app.post("/api/coach/avatar")
async def coach_avatar_put(request: Request):
    if int(request.headers.get("content-length") or 0) > coach.AVATAR_MAX:
        raise state.Refused("The picture is larger than 2 MB.")
    coach.save_avatar(await request.body(), request.headers.get("content-type", ""))
    bus.publish("coach", {})
    return {"coach_avatar": _avatar_url()}


@app.delete("/api/coach/avatar")
def coach_avatar_delete():
    coach.clear_avatar()
    bus.publish("coach", {})
    return {"coach_avatar": None}


@app.get("/api/coach/avatar/{name}")
def coach_avatar_get(name: str):
    return FileResponse(coach.avatar_path(name), headers={"Cache-Control": "private, max-age=31536000, immutable",
                                                          "X-Content-Type-Options": "nosniff"})


@app.post("/api/coach/memory")
def memory_add(body: NoteIn):
    coach.add_memory(body.text)
    return _coach_view()


@app.put("/api/coach/memory/{mid}")
def memory_edit(mid: int, body: NoteIn):
    coach.update_memory(mid, body.text)
    return _coach_view()


@app.delete("/api/coach/memory/{mid}")
def memory_delete(mid: int):
    coach.delete_memory(mid)
    return _coach_view()


# ------------------------------------------------------------------ tests
class GenIn(BaseModel):
    kind: str = "eod"
    task_id: int | None = None


@app.post("/api/tests/generate")
async def test_generate(body: GenIn):
    if body.kind not in ("eod", "c_quiz", "unit_quiz"):
        raise state.Refused("Unknown kind of test.")
    chapters = ""
    if body.kind == "c_quiz" and body.task_id:
        chapters = db.decode(state.get_task(body.task_id))["meta"].get("chapters", "")
    if body.kind == "unit_quiz":
        task = state.get_task(body.task_id) if body.task_id else None
        if not task or task["kind"] != "unit_quiz":
            raise state.Refused("A unit check belongs to its unit-check task.")
    tid = tests_eod.create(today().isoformat(), body.kind, body.task_id)
    spawn(tests_eod.fill(tid, chapters))
    return {"id": tid}


@app.post("/api/tests/{tid}/retry")
async def test_retry(tid: int):
    t = db.q1("SELECT * FROM tests WHERE id=?", (tid,))
    stuck = t and t["status"] == "generating" and not tests_eod.is_running(tid)
    if not t or (t["status"] != "failed" and not stuck):
        raise state.Refused("Only a failed generation can be retried.")
    db.ex("UPDATE tests SET status='generating', error=NULL WHERE id=?", (tid,))
    chapters = ""
    if t["task_id"]:
        chapters = db.decode(state.get_task(t["task_id"]))["meta"].get("chapters", "")
    spawn(tests_eod.fill(tid, chapters))
    return {"id": tid}


@app.post("/api/tests/{tid}/rewrite")
async def test_rewrite(tid: int):
    """New questions for a test that isn't submitted yet (ready, paused, half answered or failed)."""
    t = tests_eod.rewrite(tid)
    chapters = ""
    if t["kind"] == "c_quiz" and t["task_id"]:
        chapters = db.decode(state.get_task(t["task_id"]))["meta"].get("chapters", "")
    spawn(tests_eod.fill(tid, chapters))
    return {"id": tid}


@app.get("/api/tests")
def tests_list():
    """Every test (up to tests_eod.LIST_MAX), hidden ones too: the page decides what it shows."""
    return tests_eod.listing()


class HiddenIn(BaseModel):
    hidden: bool


@app.post("/api/tests/{tid}/hidden")
def test_hidden(tid: int, body: HiddenIn):
    """Hide a test from the Tests list (or show it again); its score and sticking points stay."""
    tests_eod.set_hidden(tid, body.hidden)
    return {"ok": True, "hidden": body.hidden}


@app.delete("/api/tests/{tid}")
def test_delete(tid: int):
    """A test taken away for good, with its sticking points and score (app/tests_eod.py delete)."""
    tests_eod.delete(tid)
    return {"ok": True}


@app.get("/api/explainers/{eid}")
def explainer_get(eid: int):
    e = explainers.get(eid)
    if not e:
        raise HTTPException(404, "No such explanation.")
    return e


@app.get("/api/tests/{tid}")
def test_get(tid: int):
    return tests_eod.public_view(tid)


@app.post("/api/tests/{tid}/start")
def test_start(tid: int):
    tests_eod.start(tid)
    return tests_eod.public_view(tid)


class Answers(BaseModel):
    answers: dict[str, str]
    # how each question went, as the page saw it: {qid: {sec, visits, changes}}
    trace: dict[str, dict[str, int]] | None = None


@app.put("/api/tests/{tid}/answers")
def test_answers(tid: int, body: Answers):
    tests_eod.save_answers(tid, body.answers, body.trace)
    return {"ok": True}


@app.post("/api/tests/{tid}/exit")
def test_exit(tid: int, body: Answers):
    return tests_eod.leave(tid, body.answers, body.trace)


@app.post("/api/tests/{tid}/submit")
async def test_submit(tid: int, body: Answers):
    return await tests_eod.submit(tid, body.answers, trace=body.trace)


class VoidIn(BaseModel):
    why: str = ""


@app.post("/api/tests/{tid}/questions/{qid}/void")
def test_void(tid: int, qid: str, body: VoidIn):
    return tests_eod.void_question(tid, qid, body.why)


# ------------------------------------------------------------------ files
@app.get("/api/kintsugi/file")
def kintsugi_file(path: str):
    p = (KINTSUGI / path).resolve()
    if KINTSUGI.resolve() not in p.parents or not p.is_file():
        raise HTTPException(404)
    return {"path": path, "content": p.read_text(errors="replace")}


# Beej's Guide to C, read in the app (app/beej.py); fetched from beej.us once, then served from the cache
def _beej(fn, *a):
    try:
        return fn(*a)
    except beej.NotFound:
        raise HTTPException(404)
    except OSError as e:
        raise state.Refused(f"Couldn't reach beej.us to load this chapter ({e}). It opens offline once it has loaded once.")


@app.get("/api/beej/contents")
def beej_contents():
    return _beej(beej.contents)


@app.get("/api/beej/page/{page}")
def beej_page(page: str):
    return _beej(beej.chapter, page)


@app.post("/api/beej/page/{page}/short")
async def beej_short(page: str, lang: str = "en"):
    """The coach's short version of a chapter: a few points per section; the code stays Beej's. Written once."""
    from . import llm
    try:
        return await beej.short(page, lang)
    except beej.NotFound:
        raise HTTPException(404)
    except llm.NoKey:
        raise state.Refused("The short version is written by the coach, and it needs an AI provider (Settings → AI providers). The full text works without one.")
    except OSError as e:
        raise state.Refused(f"Couldn't reach beej.us to load this chapter ({e}).")
    except (RuntimeError, ValueError) as e:  # the model was busy, refused, or sent something unreadable
        raise state.Refused(f"The short version couldn't be written: {e}")


@app.get("/api/beej/asset/{name:path}")
def beej_asset(name: str):
    from fastapi.responses import Response
    data = _beej(beej.asset, name)
    ctype = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif", "svg": "image/svg+xml"}[name.rsplit(".", 1)[1]]
    return Response(data, media_type=ctype, headers=_KHAN_FILE_HEADERS | {
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox"})


class OpenIn(BaseModel):
    path: str


@app.post("/api/open")
def open_path(body: OpenIn):
    p = (STUDY_REPO / body.path).resolve()
    if STUDY_REPO.resolve() not in (p, *p.parents):
        raise state.Refused("Path is outside the repo.")
    # opens the nearest folder that exists; the app doesn't create anything in the repo
    target = p
    while not target.exists() and target != STUDY_REPO.resolve():
        target = target.parent
    subprocess.Popen(["xdg-open", str(target)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return {"opened": str(target), "exists": p.exists()}


# ------------------------------------------------------------------ insights (read only)
@app.get("/api/dashboard")
def get_dashboard():
    return insights.dashboard()


@app.get("/api/activity")
def get_activity():
    return insights.activity()


@app.get("/api/calendar/{month}")
def get_calendar(month: str):
    if not re.fullmatch(r"\d{4}-\d{2}", month):
        raise HTTPException(400, "month=YYYY-MM")
    return insights.calendar(month)


@app.get("/api/progress")
def get_progress():
    return insights.progress()


@app.get("/api/history")
def get_history(days: int = 30, before: str | None = None):
    return insights.history(max(1, min(days, 120)), before)


@app.get("/api/profile")
def get_profile():
    return insights.profile()


# ------------------------------------------------------------------ the local account
class MeName(BaseModel):
    name: str


class MeGithub(BaseModel):
    github: str


@app.get("/api/me")
def me_get():
    return account.get()


@app.put("/api/me")
def me_put(body: MeName):
    out = account.save_name(body.name)
    bus.publish("me", {})
    return out


@app.put("/api/me/github")
def me_github(body: MeGithub):
    out = account.set_github(body.github)
    bus.publish("me", {})
    return out


@app.post("/api/me/photo")
async def me_photo_put(request: Request):
    if int(request.headers.get("content-length") or 0) > account.PHOTO_MAX:
        raise state.Refused("The picture is larger than 2 MB.")
    out = account.save_photo(await request.body(), request.headers.get("content-type", ""))
    bus.publish("me", {})
    return out


@app.delete("/api/me/photo")
def me_photo_delete():
    out = account.clear_photo()
    bus.publish("me", {})
    return out


@app.get("/api/me/photo/{name}")
def me_photo(name: str):
    return FileResponse(account.photo_path(name), headers={"Cache-Control": "private, max-age=31536000, immutable",
                                                           "X-Content-Type-Options": "nosniff"})


# ------------------------------------------------------------------ backup file (export / restore)
def _scratch() -> Path:
    d = DATA_DIR / ".transfer"
    d.mkdir(parents=True, exist_ok=True)
    return d


@app.post("/api/backup/export")
def backup_export():
    """The whole install as one zip. POST (with X-CTU), so another site can't make the browser fetch it."""
    name = backup.file_name()
    out = backup.export(_scratch() / f"{secrets.token_hex(8)}.zip")
    return FileResponse(out, media_type="application/zip", filename=name,
                        background=BackgroundTask(out.unlink, missing_ok=True))


@app.post("/api/backup/restore")
async def backup_restore(request: Request):
    if int(request.headers.get("content-length") or 0) > backup.MAX_UPLOAD:
        raise state.Refused("This backup is too large to restore.")
    src = _scratch() / f"{secrets.token_hex(8)}.zip"
    try:
        size = 0
        with open(src, "wb") as f:
            async for chunk in request.stream():
                size += len(chunk)
                if size > backup.MAX_UPLOAD:
                    raise state.Refused("This backup is too large to restore.")
                f.write(chunk)
        # runs on the event loop on purpose: nothing else touches the database while it is swapped
        async with _planning_stopped():
            out = backup.restore(src)
    finally:
        src.unlink(missing_ok=True)
    # the backup may have been taken mid-task or mid-test: settle it the way a server start does
    state.pause_all("restore")
    tests_eod.fail_interrupted()
    spawn(planner.ensure_horizon(), "horizon")
    planlog.write()
    bus.publish("restored", {})
    return out


class ResetIn(BaseModel):
    confirm: bool = False   # the page sends it once the user typed the confirming word; without it, refused
    keys: bool = False      # delete only: take the AI keys out of .env too


@app.post("/api/account/start-over")
async def account_start_over(body: ResetIn):
    """The plan and everything done under it go; the account and the settings stay (app/reset.py). A backup file of
    the whole install is written to backups/ first."""
    if not body.confirm:
        raise state.Refused("Starting over needs confirming.")
    async with _planning_stopped():   # on the event loop, like a restore
        out = reset.start_over()
    bus.publish("restored", {})
    return out


@app.post("/api/account/delete")
async def account_delete(body: ResetIn):
    """Everything this install recorded goes, automatic backups included (app/reset.py)."""
    if not body.confirm:
        raise state.Refused("Deleting the account needs confirming.")
    async with _planning_stopped():
        out = reset.delete_account(body.keys)
    bus.publish("restored", {})
    return out


# ------------------------------------------------------------------ the plan and onboarding
@app.get("/api/plan")
def plan_get():
    """The active plan as the app runs it (Settings → Plan shows it)."""
    p = profile.active()
    return {"key": profile.key(), "ready": profile.ready(), "engine": profile.engine(), "label": p.get("label", ""),
            "summary": p.get("summary", ""), "start_date": p.get("start_date"), "study_weekdays": p.get("study_weekdays", []),
            "week": p.get("week", []), "tracks": p.get("tracks", []), "goals": p.get("goals", []),
            "thresholds": p.get("thresholds", {}), "roadmap": insights.roadmap(), "modules": p.get("modules", []),
            "approved_at": p.get("approved_at"), "plan_md": str(planlog.path()) if planlog.path().is_file() else None,
            "progress": tracks.progress() if profile.key() == "custom" else [],
            "answers": p.get("answers", {}), "deadline": p.get("deadline") or None, "end_date": p.get("end_date") or None,
            "projected_end": tracks.projection().get("projected_end") if profile.key() == "custom" else None,
            "track_ends": tracks.projection().get("track_ends", {}) if profile.key() == "custom" else {}}


class ExamsIn(BaseModel):
    dates: dict[str, str]


@app.put("/api/plan/exams")
async def plan_exams(body: ExamsIn):
    """Exam dates per course on the approved plan ('' removes one)."""
    out = onboarding.set_exams(body.dates)
    spawn(planner.ensure_horizon(), "horizon")
    return out


class UnitIn(BaseModel):
    track: str
    unit: int
    on: bool


@app.put("/api/plan/unit")
async def plan_unit(body: UnitIn):
    """A unit taken out of the approved plan (on=false) or put back; the days not started yet are planned again."""
    return await planner.set_unit(body.track, body.unit, body.on)


class ExtraDayIn(BaseModel):
    like: int | None = None


def _day(ds: str) -> str:
    try:
        return date.fromisoformat(ds).isoformat()
    except ValueError:
        raise state.Refused("Not a date.") from None


@app.post("/api/day/{ds}/extra")
async def extra_day_add(ds: str, body: ExtraDayIn):
    """Study on a day the plan has off (that date only), with the blocks of one of the plan's study weekdays."""
    return await planner.add_extra_day(_day(ds), body.like)


@app.delete("/api/day/{ds}/extra")
async def extra_day_remove(ds: str):
    return await planner.remove_extra_day(_day(ds))


@app.post("/api/plan/start-now")
async def plan_start_now():
    """A plan that starts on a later day starts today instead."""
    return await planner.start_now()


@app.get("/api/plan/file")
def plan_file():
    p = planlog.write()
    if not p:
        raise state.Refused("Only a custom plan has a PLAN.md.")
    return FileResponse(p, media_type="text/markdown; charset=utf-8", filename="PLAN.md")


class DraftIn(BaseModel):
    answers: dict


class ChangeIn(BaseModel):
    change: str


class ApproveIn(BaseModel):
    confirm: bool = False
    clean: bool = False     # also delete the old plan's history: its days, tests, scores and sticking points


@app.get("/api/onboarding")
def onboarding_get():
    return onboarding.status()


@app.post("/api/onboarding/draft")
async def onboarding_draft(body: DraftIn):
    out = onboarding.start(body.answers)
    spawn(onboarding.run(), "onboarding")
    return out


@app.post("/api/onboarding/change")
async def onboarding_change(body: ChangeIn):
    out = onboarding.start({}, change=body.change)
    spawn(onboarding.run(), "onboarding")
    return out


class ClarifyAnswer(BaseModel):
    id: int
    answer: str = ""


class ClarifyIn(BaseModel):
    answers: list[ClarifyAnswer] = []


@app.post("/api/onboarding/clarify")
async def onboarding_clarify(body: ClarifyIn):
    """The answers to the model's questions before the draft (none: skipped); the draft is written next."""
    out = onboarding.clarify([x.model_dump() for x in body.answers])
    spawn(onboarding.run(), "onboarding")
    return out


@app.put("/api/onboarding/unit")
def onboarding_unit(body: UnitIn):
    """A unit taken out of the draft under review (on=false) or put back."""
    return onboarding.set_draft_unit(body.track, body.unit, body.on)


@app.post("/api/onboarding/discard")
def onboarding_discard():
    return onboarding.discard()


@app.post("/api/onboarding/approve")
async def onboarding_approve(body: ApproveIn):
    out = onboarding.approve(body.confirm, body.clean)
    spawn(planner.ensure_horizon(), "horizon")
    return out


# ------------------------------------------------------------------ AI providers and their keys (app/providers.py)
class KeyIn(BaseModel):
    key: str


class AiIn(BaseModel):
    order: list[str] | None = None
    fallback: bool | None = None
    models: dict[str, dict[str, str]] | None = None
    local_url: str | None = None
    local_on: bool | None = None
    cli_on: dict[str, bool] | None = None
    effort: dict[str, str] | None = None
    web: dict[str, bool] | None = None


def _active_model() -> str:
    pid = providers.primary()
    try:
        return providers.model(pid) if pid else ""
    except providers.SetupError:
        return ""


def _provider(pid: str):
    if pid not in providers.PROVIDERS:
        raise HTTPException(404)
    return providers.PROVIDERS[pid]


def _refuse_setup(fn):
    try:
        return fn()
    except providers.SetupError as e:
        raise state.Refused(str(e))


@app.get("/api/ai")
def ai_get():
    return providers.view()


@app.put("/api/ai")
def ai_put(body: AiIn):
    _refuse_setup(lambda: providers.save_settings(body.order, body.fallback, body.models, body.local_url, body.local_on,
                                                      body.cli_on, body.effort, body.web))
    llm._clients.clear()
    bus.publish("meta", {})
    return providers.view()


@app.post("/api/ai/{pid}/keys")
async def ai_key_add(pid: str, body: KeyIn):
    """Check the key with the provider (it must be able to list models), then add it to the end of its .env line."""
    p = _provider(pid)
    k = body.key.strip()
    if not k or len(k) > 400 or any(c in k for c in ",\n\r \t\"'#"):
        raise state.Refused("That doesn't look like an API key (no spaces, commas or quotes).")
    if k in providers.keys(pid):
        raise state.Refused(f"That key is already saved for {p.label}.")
    try:
        found = await llm.list_models(pid, k)
    except llm.CallError as e:
        raise state.Refused(f"{p.label} didn't accept the key: {e}.")
    except providers.SetupError as e:
        raise state.Refused(str(e))
    _refuse_setup(lambda: providers.add_key(pid, k))
    providers.mark_ok(pid, k)
    bus.publish("meta", {})
    return {**providers.view(), "models_found": found}


@app.delete("/api/ai/{pid}/keys/{index}")
def ai_key_remove(pid: str, index: int):
    _provider(pid)
    _refuse_setup(lambda: providers.remove_key(pid, index))
    bus.publish("meta", {})
    return providers.view()


@app.get("/api/ai/{pid}/models")
async def ai_models(pid: str, fresh: bool = False):
    """The models this provider offers (cards: id, name, context, free/price, chat), asked with its keys in turn until
    one answers."""
    p = _provider(pid)
    errors = []
    for k in (providers.try_order(pid) or [""]):
        try:
            return {"models": await llm.catalog(pid, k, fresh=fresh)}
        except llm.CallError as e:
            errors.append(f"{providers.hint(k) if k else 'no key'}: {e}")
        except providers.SetupError as e:
            raise state.Refused(str(e))
    raise state.Refused(f"Couldn't get {p.label}'s model list (" + "; ".join(errors) + ").")


@app.post("/api/ai/{pid}/test")
async def ai_test(pid: str):
    """Ask every key of this provider for a one-word reply; the result says, per key, whether it works and why not."""
    p = _provider(pid)
    model = _refuse_setup(lambda: providers.model(pid, "chat"))
    out = []
    for i, k in enumerate(providers.keys(pid) or ([""] if not p.needs_key else [])):
        try:
            await llm.ask_one(pid, k, model)
            providers.mark_ok(pid, k)
            out.append({"index": i, "hint": providers.hint(k) if k else "", "ok": True, "reason": ""})
        except llm.CallError as e:
            if k:
                providers.mark_bad(k, e.kind, str(e))
            out.append({"index": i, "hint": providers.hint(k) if k else "", "ok": False, "reason": str(e)})
    return {"model": model, "results": out, **providers.view()}


@app.get("/api/xp")
def get_xp():
    return xp.summary()


# ------------------------------------------------------------------ notebook (the user's own pages)
class NewPage(BaseModel):
    title: str = ""
    kind: str = "doc"


class PagePatch(BaseModel):
    title: str | None = None
    body: dict | None = None
    topic: str | None = None


class TikzSrc(BaseModel):
    src: str


@app.post("/api/tikz")
async def tikz_render(body: TikzSrc):
    """A TikZ / pgfplots figure drawn by this computer's LaTeX, as SVG; or what is wrong with it."""
    svg, err = await tikz.render(body.src)
    return {"svg": svg} if svg else {"error": err}


@app.get("/api/notes")
def notes_list():
    return {"pages": notes.pages()}


@app.post("/api/notes")
def notes_create(body: NewPage):
    return notes.create(body.title, body.kind)


@app.get("/api/notes/about")
def notes_about(topic: str = ""):
    return {"pages": notes.about(topic), "choices": notes.topic_choices() if not topic else []}


@app.get("/api/notes/{pid}")
def notes_get(pid: int):
    return notes.get(pid)


@app.put("/api/notes/{pid}")
def notes_save(pid: int, body: PagePatch):
    return notes.save(pid, body.title, body.body, body.topic)


@app.delete("/api/notes/{pid}")
def notes_delete(pid: int):
    notes.delete(pid)
    return {"ok": True}


@app.post("/api/notes-assets")
async def notes_upload(request: Request):
    if int(request.headers.get("content-length") or 0) > notes.MAX_ASSET:
        raise state.Refused("The image is larger than 12 MB.")
    data = await request.body()
    return {"name": notes.save_asset(data, request.headers.get("content-type", ""))}


@app.get("/api/notes-assets/{name}")
def notes_asset(name: str):
    p = notes.asset_path(name)
    return FileResponse(p, headers={"Cache-Control": "private, max-age=31536000, immutable",
                                    "X-Content-Type-Options": "nosniff"})


class Goal(BaseModel):
    label: str
    target: str
    note: str = ""


class Goals(BaseModel):
    goals: list[Goal]


@app.put("/api/goals")
def put_goals(body: Goals):
    """Profile goals are display-only text; thresholds and the plan are not touched here."""
    rows = [g.model_dump() for g in body.goals if g.label.strip()][:12]
    for g in rows:
        # a cap against runaway text, not a length to aim at: a plan's own notes run to a few sentences
        g.update({k: v.strip()[:{"label": 120, "target": 300, "note": 1000}[k]] for k, v in g.items()})
    db.kv_set("goals", rows)
    return {"goals": insights.goals()}


# ------------------------------------------------------------------ live
@app.get("/api/stream")
async def stream(request: Request):
    q = bus.subscribe((request.scope.get("server") or (None, None))[1])

    async def gen():
        try:
            yield "event: hello\ndata: {}\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    msg = await asyncio.wait_for(q.get(), timeout=20)
                    if msg is None:      # the server is stopping
                        break
                    yield f"data: {msg}\n\n"
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
        finally:
            bus.unsubscribe(q)

    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})


# ------------------------------------------------------------------ Khan content (Kolibri)
class KhanCheck(BaseModel):
    item_id: str
    answers: dict = {}


class KhanItem(BaseModel):
    item_id: str


class KhanAnswers(BaseModel):
    answers: dict = {}


class KhanTestIn(BaseModel):
    task_id: int


@app.get("/api/khan/status")
def khan_status():
    return khan.status()


@app.get("/api/khan/unit/{idx}")
def khan_unit_view(idx: int):
    return khan.outline(idx)


@app.post("/api/khan/unit/{idx}/download")
def khan_download(idx: int):
    if not khan.request_download(idx):
        raise state.Refused("Kolibri isn't installed. " + khan.SETUP_HINT)
    return khan.status()


@app.get("/api/khan/video/{node_id}")
def khan_video(node_id: str):
    return khan.video(node_id)


_KHAN_FILE_HEADERS = {"Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff"}


@app.get("/api/khan/file/{name}")
def khan_file(name: str):
    return FileResponse(khan.file_path(name), headers=_KHAN_FILE_HEADERS)


@app.get("/api/khan/img/{ex_id}/{name}")
def khan_img(ex_id: str, name: str):
    from fastapi.responses import Response
    data, ctype = khan.zip_file(ex_id, name)
    # an svg opened on its own must not run anything on this origin
    return Response(data, media_type=ctype, headers=_KHAN_FILE_HEADERS | {
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox"})


@app.get("/api/khan/graphie/{ex_id}/{h}")
def khan_graphie(ex_id: str, h: str):
    return khan.graphie(ex_id, h)


@app.get("/api/khan/exercise/{ex_id}")
def khan_exercise(ex_id: str):
    return khan.next_item(ex_id)


@app.post("/api/khan/exercise/{ex_id}/check")
def khan_check(ex_id: str, body: KhanCheck):
    return khan.check(ex_id, body.item_id, body.answers)


@app.post("/api/khan/exercise/{ex_id}/hint")
def khan_hint(ex_id: str, body: KhanItem):
    return khan.hint(ex_id, body.item_id)


@app.post("/api/khan/exercise/{ex_id}/reveal")
def khan_reveal(ex_id: str, body: KhanItem):
    return khan.reveal(ex_id, body.item_id)


@app.post("/api/khan/tests")
def khan_test_start(body: KhanTestIn):
    return {"id": khan.start_test(body.task_id)}


@app.get("/api/khan/tests/{tid}")
def khan_test_view(tid: int):
    return khan.get_test(tid)


@app.put("/api/khan/tests/{tid}/answers")
def khan_test_answers(tid: int, body: KhanAnswers):
    khan.save_test_answers(tid, body.answers)
    return {"ok": True}


@app.post("/api/khan/tests/{tid}/submit")
def khan_test_submit(tid: int, body: KhanAnswers):
    return khan.submit_test(tid, body.answers)


# ------------------------------------------------------------------ notifications
class NoticeIn(BaseModel):
    title: str
    body: str = ""
    tone: str = "info"
    link: str | None = None


@app.get("/api/notices")
def notices_list(limit: int = 100):
    return notices.listing(limit)


@app.post("/api/notices")
def notices_add(body: NoticeIn):
    if not body.title.strip():
        raise state.Refused("A notice needs a title.")
    return notices.add("client", body.title, body.body, body.tone, body.link, source="client")


@app.post("/api/notices/read")
def notices_read_all():
    notices.mark_read()
    return {"ok": True}


@app.post("/api/notices/{nid}/read")
def notices_read(nid: int):
    notices.mark_read(nid)
    return {"ok": True}


@app.delete("/api/notices")
def notices_clear():
    notices.delete()
    return {"ok": True}


@app.delete("/api/notices/{nid}")
def notices_delete(nid: int):
    notices.delete(nid)
    return {"ok": True}


# ------------------------------------------------------------------ updates (the packaged program, app/updates.py)
class UpdateVersion(BaseModel):
    version: str


class UpdateSettings(BaseModel):
    enabled: bool


@app.get("/api/update")
def update_view(fresh: bool = False):
    """The update screen's question when the app opens: is there a newer release? (fresh: ask GitHub now)"""
    return updates.check(force=fresh)


@app.post("/api/update/apply")
def update_apply():
    try:
        return updates.apply()
    except ValueError as e:
        raise HTTPException(409, str(e)) from None


@app.post("/api/update/later")
def update_later(body: UpdateVersion):
    updates.later(body.version)
    return {"ok": True}


@app.post("/api/update/skip")
def update_skip(body: UpdateVersion):
    updates.skip(body.version)
    return {"ok": True}


@app.put("/api/update/settings")
def update_settings(body: UpdateSettings):
    updates.set_enabled(body.enabled)
    return updates.check()


# ------------------------------------------------------------------ tablet and phone (lan.py)
@app.get("/api/lan")
def lan_status():
    return lan.status()


class LanIn(BaseModel):
    on: bool


@app.put("/api/lan")
async def lan_set(body: LanIn):
    return await lan.set_on(app, body.on)


@app.post("/api/lan/code")
def lan_code():
    lan.new_code()
    return lan.status()


class LanName(BaseModel):
    name: str


@app.put("/api/lan/devices/{did}")
def lan_rename(did: str, body: LanName):
    lan.rename_device(did, body.name)
    return lan.status()


@app.delete("/api/lan/devices/{did}")
def lan_forget(did: str):
    lan.remove_device(did)
    return lan.status()


def _paired(request: Request, resp):
    token = lan.add_device(request.headers.get("user-agent", ""))
    # HttpOnly: page scripts never see it. Lax: it still comes along when the pairing link is opened from the camera.
    resp.set_cookie(lan.COOKIE, token, max_age=400 * 86400, httponly=True, samesite="lax", path="/")
    bus.publish("lan")
    return resp


class PairIn(BaseModel):
    code: str


@app.post("/api/lan/pair")
def lan_pair(body: PairIn, request: Request):
    if not _on_lan(request):
        raise HTTPException(404)
    if not lan.check_pairing(code=body.code):
        return JSONResponse({"error": "That code isn't right, or it ran out. Make a new one on the computer: Settings → Tablet."},
                            status_code=403)
    return _paired(request, JSONResponse({"paired": True}))


@app.get("/api/lan/pair")
def lan_me(request: Request):
    """On the tablet: is this device paired? (The pairing screen asks before it shows itself.)"""
    d = getattr(request.state, "device", None)
    return {"lan": _on_lan(request), "paired": d is not None, "name": d["name"] if d else None}


@app.get("/pair")
def lan_pair_link(request: Request, s: str = ""):
    """The link in the QR code: pairs this device and opens the app."""
    if not _on_lan(request):
        return RedirectResponse("/", status_code=303)
    if getattr(request.state, "device", None) is not None:
        return RedirectResponse("/", status_code=303)
    if not lan.check_pairing(secret=s):
        return RedirectResponse("/?pair=expired", status_code=303)
    return _paired(request, RedirectResponse("/", status_code=303))


# ------------------------------------------------------------------ frontend
DIST = APP_ROOT / "frontend" / "dist"
if DIST.exists():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")
    _DIST_ROOT = DIST.resolve()

    @app.get("/{full_path:path}")
    def spa(full_path: str):
        f = (_DIST_ROOT / full_path).resolve()
        # only files inside frontend/dist; '../' and absolute paths fall back to the app page
        # the app page and its loose files are asked for again on every load (a browser otherwise keeps an old page
        # after a rebuild, and that page loads the old code); the hashed files under /assets never change
        fresh = {"Cache-Control": "no-cache"}
        if full_path and _DIST_ROOT in f.parents and f.is_file():
            return FileResponse(f, headers=fresh)
        return FileResponse(_DIST_ROOT / "index.html", headers=fresh)
