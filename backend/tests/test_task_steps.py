"""A task's steps: the planner writes them, the day view ticks them off, and they travel with a carried-over task."""
from __future__ import annotations

import json

from app import db, planner, prompts
from conftest import set_now
from test_app import client  # noqa: F401
from test_custom_plan import H


def test_the_planners_steps_and_tip_go_into_the_tasks_meta():
    m = planner.steps_meta({"steps": ["  Odd exercises §1.1 ", "", "Check   each"], "tip": " Stuck?  Note where. "})
    assert m == {"steps": ["Odd exercises §1.1", "Check each"], "tip": "Stuck? Note where."}
    assert planner.steps_meta({"steps": ["Only one"], "tip": ""}) == {}    # one step is no checklist
    assert planner.steps_meta({}) == {}
    assert "steps:" in prompts.planner_system() and "tip:" in prompts.planner_system()


def test_steps_are_ticked_on_an_open_day_only(client):  # noqa: F811
    set_now("2026-11-23T10:00")
    t = db.q1("SELECT id, meta FROM tasks WHERE date='2026-11-23' ORDER BY id LIMIT 1")
    meta = json.loads(t["meta"] or "{}") | {"steps": ["a", "b", "c"]}
    db.ex("UPDATE tasks SET meta=? WHERE id=?", (json.dumps(meta), t["id"]))
    r = client.put(f"/api/tasks/{t['id']}/steps", json={"done": [2, 0, 0, 9, -1]}, headers=H)
    assert r.status_code == 200 and r.json()["steps_done"] == [0, 2]
    assert json.loads(db.q1("SELECT meta FROM tasks WHERE id=?", (t["id"],))["meta"])["steps_done"] == [0, 2]
    old = db.q1("SELECT id FROM tasks WHERE date<'2026-11-23' ORDER BY id LIMIT 1")
    if old:
        assert client.put(f"/api/tasks/{old['id']}/steps", json={"done": [0]}, headers=H).status_code == 409


def test_a_carried_over_task_keeps_its_steps_and_its_text(client):  # noqa: F811
    set_now("2026-11-23T10:00")
    t = db.q1("SELECT * FROM tasks WHERE date='2026-11-23' ORDER BY id LIMIT 1")
    blk = db.q1("SELECT id, date FROM blocks WHERE date>'2026-11-23' ORDER BY date LIMIT 1")
    meta = json.loads(t["meta"] or "{}") | {"steps": ["a", "b"], "steps_done": [0]}
    planner._move({**t, "meta": json.dumps(meta)}, blk, 99, "2026-11-23")
    moved = db.q1("SELECT detail, meta FROM tasks WHERE block_id=? AND ord=99", (blk["id"],))
    m = json.loads(moved["meta"])
    assert moved["detail"] == t["detail"] and m["carried_from"] == "2026-11-23"
    assert m["steps"] == ["a", "b"] and m["steps_done"] == [0]
