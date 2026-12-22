"""The Tests page's data: every test (not just the last 50) with what it is about, hiding a test without deleting it,
the migration that adds the hidden mark to an existing database, and the calendar and profile fields the redesigned
pages read (each day's tasks with their track, the plan's units, exams and recent study days)."""
from __future__ import annotations

import json
import os
import sqlite3
from pathlib import Path

from app import db, tests_eod
from test_custom_plan import H, _draft_and_approve, client  # noqa: F401  (fixture)


def _test(kind="practice", task_id=None, score=None, mx=None, date="2026-11-24") -> int:
    status = "submitted" if score is not None else "ready"
    return db.ex("INSERT INTO tests (date, kind, task_id, status, source, score, max, created_at) VALUES (?,?,?,?,?,?,?,?)",
                 (date, kind, task_id, status, "agent", score, mx, date + "T10:00"))


def test_old_databases_get_the_hidden_mark_and_keep_their_tests(fresh):
    path = Path(os.environ["CTU_DB"])
    path.parent.mkdir(parents=True, exist_ok=True)
    with db._lock:                       # start from a database file that never met this version of the app
        if db._conn is not None:
            db._conn.close()
        db._conn = None
    for p in (path, Path(str(path) + "-wal"), Path(str(path) + "-shm")):
        p.unlink(missing_ok=True)
    c = sqlite3.connect(path)
    c.executescript(db.SCHEMA)
    have = {r[1] for r in c.execute("PRAGMA table_info(tests)")}
    for col in ("cancelled", "used_sec"):
        if col not in have:
            c.execute(f"ALTER TABLE tests ADD COLUMN {col} INTEGER NOT NULL DEFAULT 0")
    assert "hidden" not in have
    c.execute("INSERT INTO tests (date, kind, status, score, max, created_at) VALUES ('2026-11-20','eod','submitted',7,10,'x')")
    c.execute(f"PRAGMA user_version={len(db.MIGRATIONS) - 1}")   # one step behind: only the hidden mark is missing
    c.commit()
    c.close()
    assert db.schema_version() == len(db.MIGRATIONS)
    assert "hidden" in {r["name"] for r in db.q("PRAGMA table_info(tests)")}
    row = db.q1("SELECT score, max, hidden FROM tests")
    assert (row["score"], row["max"], row["hidden"]) == (7, 10, 0)
    # running the step again changes nothing
    db._m20_test_hidden(db.conn())
    assert db.q1("SELECT COUNT(*) n FROM tests")["n"] == 1


def test_a_test_hides_and_comes_back_with_its_score(client):
    a, b = _test(score=3, mx=4), _test()
    r = client.post(f"/api/tests/{a}/hidden", json={"hidden": True}, headers=H)
    assert r.status_code == 200, r.text
    rows = {t["id"]: t for t in client.get("/api/tests").json()}
    assert rows[a]["hidden"] is True and rows[b]["hidden"] is False
    assert (rows[a]["score"], rows[a]["max"]) == (3, 4)                 # hiding keeps the score
    client.post(f"/api/tests/{a}/hidden", json={"hidden": False}, headers=H)
    assert next(t for t in client.get("/api/tests").json() if t["id"] == a)["hidden"] is False
    assert client.post("/api/tests/99999/hidden", json={"hidden": True}, headers=H).status_code >= 400


def test_the_list_is_not_cut_at_fifty(client):
    for _ in range(60):
        _test()
    assert len(client.get("/api/tests").json()) == 60


def test_each_test_says_what_it_is_about(client, monkeypatch):
    _draft_and_approve(client, monkeypatch)
    task = db.q1("SELECT id, title, meta FROM tasks WHERE json_extract(meta,'$.track')='analysis' ORDER BY id LIMIT 1")
    from_task = _test("unit_quiz", task_id=task["id"], score=4, mx=5)
    eod = _test("eod", score=6, mx=10)
    asked = _test()
    db.kv_set(f"practice_spec_{asked}", {"topics": "Algorithms", "topic_list": ["Algorithms"]})
    loose = _test()
    db.kv_set(f"practice_spec_{loose}", {"topics": "Group theory", "topic_list": ["Group theory"]})
    bare = _test()
    rows = {t["id"]: t for t in client.get("/api/tests").json()}
    assert rows[from_task]["topic"] == {"key": "analysis", "label": "Real analysis"}
    assert rows[from_task]["title"] == task["title"]
    assert rows[eod]["topic"]["key"] == "eod"
    assert rows[asked]["topic"] == {"key": "algo", "label": "Algorithms"}           # the plan track it names
    assert rows[loose]["topic"] == {"key": "practice:group theory", "label": "Group theory"}
    assert rows[loose]["title"] == "Group theory"
    assert rows[bare]["topic"] is None                                             # nothing to tell: no guess


def test_calendar_days_list_their_tasks_with_tracks(client, monkeypatch):
    _draft_and_approve(client, monkeypatch)
    day = db.q1("SELECT date FROM tasks ORDER BY date LIMIT 1")["date"]
    cal = client.get(f"/api/calendar/{day[:7]}").json()
    d = next(x for x in cal["days"] if x["date"] == day)
    want = db.q("SELECT t.title FROM tasks t JOIN blocks b ON b.id=t.block_id WHERE t.date=? AND b.kind<>'break' "
                "ORDER BY b.ord, t.ord", (day,))
    assert [t["title"] for t in d["tasks"]] == [w["title"] for w in want]
    assert len(d["tasks"]) == d["total"]
    keys = {t["track"] for t in d["tasks"]}
    legend = {x["key"]: x["label"] for x in cal["tracks"]}
    assert keys <= set(legend) and legend.get("analysis") == "Real analysis"
    off = next(x for x in cal["days"] if not x["exists"])
    assert off["tasks"] == []


def test_profile_carries_units_exams_and_recent_days(client, monkeypatch):
    _draft_and_approve(client, monkeypatch)
    p = client.get("/api/profile").json()
    tr = {t["key"]: t for t in p["tracks"]}
    assert tr["analysis"]["total"] == 3 and len(tr["analysis"]["units"]) == 3
    assert tr["analysis"]["current"] == "The real numbers"
    assert isinstance(p["exams"], list) and isinstance(p["recent_days"], list)
    for r in p["recent_days"]:
        assert set(r) == {"date", "minutes", "planned"} and r["date"] <= p["today"]
    # the plan's deadline month, or nothing: never a made-up date
    assert p["deadline"] is None or p["deadline"]["days"] >= 0
    assert json.dumps(p)  # serialisable


def test_preset_plan_profile_has_its_tracks(seeded):
    from app import insights
    p = insights.profile()
    keys = [t["key"] for t in p["tracks"]]
    assert keys == ["math", "c"]
    assert all(t["total"] == len(t["units"]) for t in p["tracks"])
    assert p["deadline"] is None                                                   # the preset's goals carry no date


def test_listing_survives_a_deleted_task(client):
    t = _test("unit_quiz", task_id=424242, score=1, mx=5)
    row = next(x for x in tests_eod.listing() if x["id"] == t)
    assert row["topic"] is None and row["title"] is None


def test_days_left_from_a_replaced_plan_show_nowhere(client, monkeypatch):
    """A plan approved over another without starting clean keeps the old plan's days in the database. The calendar shows
    them as before the plan (no tasks, no time, no test) and the profile's totals leave them out."""
    from datetime import date, timedelta

    from app.config import start_date
    _draft_and_approve(client, monkeypatch)
    old = (start_date() - timedelta(days=2)).isoformat()
    before = client.get("/api/profile").json()["totals"]
    db.ex("INSERT OR REPLACE INTO days (date, week, kind, status, created_at) VALUES (?,0,'study','closed','x')", (old,))
    db.ex("INSERT INTO tasks (date, block_id, ord, title, kind, status, spent_sec) VALUES (?,0,0,'Old plan task','read','done',3600)",
          (old,))
    _test(kind="eod", score=5, mx=10, date=old)
    cal = client.get(f"/api/calendar/{old[:7]}").json()
    d = next(x for x in cal["days"] if x["date"] == old)
    assert d["tasks"] == [] and not d["exists"] and d["total"] == 0 and d["minutes"] == 0 and d["test"] is None
    assert d["status"] in ("before", "off")
    after = client.get("/api/profile").json()["totals"]
    assert after == before
    assert date.fromisoformat(old) < start_date()
