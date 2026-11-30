"""The lesson shows itself being written; a dropped question is asked for again (broken code too, not only missing
information); a test that isn't submitted can be written again. Nothing here goes to the network."""
from __future__ import annotations

import asyncio
import json

from app import bus, codecheck, db, llm, main, tests_eod
from conftest import set_now
from test_custom_plan import H, _draft_and_approve, client  # noqa: F401


def _q(i, **kw):
    return {"id": f"q{i}", "type": "short", "topic": "Python", "prompt": f"Question {i}?", "math": "", "lang": "",
            "code": "", "choices": [], "answer": "1", "accept": [], "answer_format": "", "explanation": "", **kw}


def test_a_lesson_streams_its_progress(client, monkeypatch):
    _draft_and_approve(client, monkeypatch)
    set_now("2026-11-25T09:00")
    events = []
    monkeypatch.setattr(bus, "publish", lambda kind, data=None: events.append((kind, json.loads(json.dumps(data)))))

    async def stream(**kw):
        yield "model", "Test model"
        for part in ["## The idea\nA limit ", "is where it heads.\n", "## Definitions\n- limit\n"]:
            yield "text", part
        yield "final", type("R", (), {"content": [type("B", (), {"type": "text", "text": "## The idea\nA limit is where it heads.\n## Definitions\n- limit"})()]})()
    monkeypatch.setattr(llm, "stream", stream)
    read = db.q1("SELECT id FROM tasks WHERE date='2026-11-25' AND kind='read' LIMIT 1")
    r = client.post(f"/api/tasks/{read['id']}/lesson", headers=H).json()
    assert r["lesson"].startswith("## The idea")
    prog = [d for k, d in events if k == "lesson_progress"]
    assert prog[0]["task_id"] == read["id"]
    assert [p["phase"] for p in prog][-1] == "ready"
    steps = [l["text"] for l in prog[-1]["log"]]
    assert any("Asking Test model" in s for s in steps)
    assert [l["text"] for l in prog[-1]["log"] if l["kind"] == "q"] == ["The idea", "Definitions"]   # sections as written
    assert any(p["phase"] == "writing" and p["text"] and p["text"] != r["lesson"] for p in prog)    # the text arrives in parts
    assert client.get(f"/api/tasks/{read['id']}/lesson/live", headers=H).json()["live"]["phase"] == "ready"


def test_broken_code_questions_are_replaced(client, monkeypatch):
    _draft_and_approve(client, monkeypatch)
    if not codecheck.RUNNERS.get("python") or not codecheck.SANDBOX:
        import pytest
        pytest.skip("python can't run here")
    tid = tests_eod.create_practice({"topics": "Python", "topic_list": [], "count": 3, "level": "easy"})
    broken = _q(2, type="output", lang="python", code="print(nme)", answer="x")

    async def live(system, prompt, schema, on, effort="medium", max_tokens=16000):
        return {"questions": [_q(1), broken, _q(3)]}
    asked = []

    async def structured(system, prompt, schema, effort="medium", max_tokens=16000, role="main"):
        if "missing" in schema.get("properties", {}):
            return {"missing": []}
        asked.append(prompt)
        return {"questions": [_q(9, type="output", lang="python", code="x = 2\nprint(x * 3)", answer="6", prompt="New one?")]}
    monkeypatch.setattr(llm, "structured_live", live)
    monkeypatch.setattr(llm, "structured", structured)
    asyncio.run(tests_eod.fill(tid))
    t = db.q1("SELECT * FROM tests WHERE id=?", (tid,))
    qs = json.loads(t["questions"])
    assert t["status"] == "ready" and len(qs) == 3                       # not a question short
    assert "New one?" in [q["prompt"] for q in qs]
    assert asked and ("does not compile" in asked[0] or "fails when run" in asked[0])
    assert "print(nme)" in asked[0]                                        # told what was wrong with which code


def test_a_test_can_be_written_again_until_it_is_submitted(client, monkeypatch):
    _draft_and_approve(client, monkeypatch)
    monkeypatch.setattr(main, "spawn", lambda coro: coro.close())
    tid = tests_eod.create_practice({"topics": "Python", "topic_list": [], "count": 2, "level": "easy"})
    db.ex("UPDATE tests SET status='ready', used_sec=120, answers=?, questions=? WHERE id=?",
          (json.dumps({"q1": "1"}), json.dumps([_q(1, prompt="Old A?"), _q(2, prompt="Old B?")]), tid))
    assert client.post(f"/api/tests/{tid}/rewrite", headers=H).status_code == 200
    t = db.q1("SELECT * FROM tests WHERE id=?", (tid,))
    assert (t["status"], t["questions"], t["answers"], t["used_sec"]) == ("generating", "[]", "{}", 0)
    seen = []

    async def live(system, prompt, schema, on, effort="medium", max_tokens=16000):
        seen.append(prompt)
        return {"questions": [_q(1, prompt="Fresh A?"), _q(2, prompt="Fresh B?")]}

    async def structured(system, prompt, schema, effort="medium", max_tokens=16000, role="main"):
        return {"missing": []}
    monkeypatch.setattr(llm, "structured_live", live)
    monkeypatch.setattr(llm, "structured", structured)
    asyncio.run(tests_eod.fill(tid))
    assert "Old A?" in seen[0] and "write different ones" in seen[0]
    assert db.q1("SELECT status FROM tests WHERE id=?", (tid,))["status"] == "ready"
    tests_eod.start(tid)
    asyncio.run(tests_eod.submit(tid, {"q1": "1"}))
    assert client.post(f"/api/tests/{tid}/rewrite", headers=H).status_code == 409   # a score is history
