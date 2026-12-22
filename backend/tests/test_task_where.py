"""A task card says where its work happens and keeps the number it asks for: a drill on another site (Zetamac) shows
its link apart from the unit's books, gets no Practice set, and its score is typed into the card, not lost."""
from __future__ import annotations

import json

from app import agent, db, profile, state, tracks
from app.config import today
from test_custom_plan import H, _draft_and_approve, client  # noqa: F401

ZETAMAC = [{"label": "Khan Academy: Trigonometry", "kind": "url", "href": "https://www.khanacademy.org/math/trigonometry"},
           {"label": "Axler, Precalculus, chapter 5 (optional second text)", "kind": "ref"},
           {"label": "Zetamac arithmetic game", "kind": "url", "href": "https://arithmetic.zetamac.com/"}]
STEPS = ["Play one 120-second round on default settings", "Log the score in the app"]


def _zetamac(kind: str = "practice", meta: dict | None = None) -> int:
    day = db.q1("SELECT date, block_id FROM tasks ORDER BY date LIMIT 1")
    tid = db.ex("INSERT INTO tasks(date, block_id, ord, title, detail, kind, resources, meta) VALUES(?,?,?,?,?,?,?,?)",
                (today().isoformat(), day["block_id"], 99, "Zetamac warm-up (5 minutes, default settings)",
                 "Daily mental-arithmetic drill.", kind, json.dumps(ZETAMAC),
                 json.dumps(meta or {"track": "math", "steps": STEPS})))
    return tid


def test_an_older_drill_task_shows_its_site_apart_and_keeps_its_score(client, monkeypatch):
    _draft_and_approve(client, monkeypatch)
    tid = _zetamac()
    t = state.task_view(state.get_task(tid))
    use = {r["label"]: r["use"] for r in t["resources"]}
    assert use["Zetamac arithmetic game"] == "do"
    assert use["Khan Academy: Trigonometry"] == "read" and use["Axler, Precalculus, chapter 5 (optional second text)"] == "read"
    assert t["log"] == "Zetamac score" and t["results"] == []

    r = client.post(f"/api/tasks/{tid}/result", json={"value": 24}, headers=H)
    assert r.status_code == 200, r.text
    assert r.json()["results"] == [{"date": today().isoformat(), "value": 24, "mine": True}]
    # typing it again corrects it rather than adding a second one; the "log" step is ticked
    client.post(f"/api/tasks/{tid}/result", json={"value": 27}, headers=H)
    t = state.task_view(state.get_task(tid))
    assert [r["value"] for r in t["results"]] == [27] and t["meta"]["steps_done"] == [1]
    # the coach sees it, and where the drill is done
    line = agent._task_line(t, None)
    assert "keeps a result (Zetamac score): 27 entered" in line and "done on: Zetamac arithmetic game" in line

    # the next day's drill sees the earlier score beside its own
    other = _zetamac()
    seen = state.task_view(state.get_task(other))["results"]
    assert seen == [{"date": today().isoformat(), "value": 27, "mine": False}]


def test_a_task_that_keeps_nothing_refuses_a_result(client, monkeypatch):
    _draft_and_approve(client, monkeypatch)
    tid = _zetamac(meta={"track": "math", "steps": ["Play one round", "Play another"]})
    assert state.task_view(state.get_task(tid))["log"] == ""
    assert client.post(f"/api/tasks/{tid}/result", json={"value": 3}, headers=H).status_code != 200


def test_the_planner_writes_a_site_drill_as_its_own_kind_without_the_unit_books(client, monkeypatch):
    _draft_and_approve(client, monkeypatch)
    tr = profile.tracks()[0]
    t = tracks._to_internal({"title": "Zetamac warm-up", "kind": "practice", "est_min": 5, "detail": "Drill.",
                             "resources": [{"label": "Zetamac arithmetic game", "href": "https://arithmetic.zetamac.com/", "use": "do"}],
                             "learning": True, "unit": 0, "steps": STEPS, "tip": "", "log": "Zetamac score"}, tr)
    assert t["kind"] == "other" and t["meta"]["log"] == "Zetamac score"
    assert t["resources"] == [{"label": "Zetamac arithmetic game", "kind": "url", "href": "https://arithmetic.zetamac.com/", "use": "do"}]
    # a problem task on the unit still gets the unit's sources first
    p = tracks._to_internal({"title": "Problems", "kind": "practice", "est_min": 30, "detail": "x", "resources": [],
                             "learning": True, "unit": 0, "steps": [], "tip": "", "log": ""}, tr)
    assert p["kind"] == "practice" and "log" not in p["meta"]
