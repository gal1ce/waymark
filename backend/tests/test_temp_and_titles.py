"""Temporary chats (kept only while open: never listed, never in a backup, gone at the next start, no memory notes)
and conversation titles the model writes after the first reply. Nothing here goes to the network."""
from __future__ import annotations

import asyncio
import sqlite3
from types import SimpleNamespace

from app import agent, backup, coach, db, llm
from conftest import set_now


def _block(text):
    return SimpleNamespace(type="text", text=text, to_dict=lambda: {"type": "text", "text": text})


def _fake_stream(seen):
    async def stream(*, system, messages, tools=None, **kw):
        seen.append({"tools": tools, "messages": list(messages)})
        yield "text", "The derivative of x^2 is 2x."
        yield "final", SimpleNamespace(content=[_block("The derivative of x^2 is 2x.")], stop_reason="end_turn")
    return stream


def _run(text, cid):
    async def go():
        return [ev async for ev in agent.chat_events(text, cid)]
    return asyncio.run(go())


def test_temporary_chat_is_listed_nowhere_and_has_no_memory_tool(seeded, monkeypatch):
    set_now("2026-11-29T10:00")
    seen = []
    monkeypatch.setattr(llm, "stream", _fake_stream(seen))
    normal = agent.prepare(None, True)
    _run("hello", normal)
    temp = agent.prepare(None, True, temporary=True, project_id=None)
    evs = _run("quick: derivative of x^2?", temp)
    assert evs[-1]["type"] == "done"
    c = coach.convo(temp)
    assert c["temporary"] and not c["auto_title"]
    assert temp not in [x["id"] for x in coach.convos()]
    assert coach.default_convo() == normal
    names = [t["name"] for t in seen[-1]["tools"]]
    assert "remember" not in names and "get_day" in names
    assert "remember" in [t["name"] for t in seen[0]["tools"]]
    # a follow-up stays in it
    assert agent.prepare(temp, False) == temp


def test_temporary_chats_are_dropped_from_backups_and_at_start(seeded, tmp_path):
    set_now("2026-11-29T10:00")
    temp = coach.create_convo(temporary=True)
    agent._save(temp, "user", "secret question", "secret question")
    keep = coach.create_convo("Kept")
    out = backup.export(tmp_path / "b.zip")
    import zipfile
    z = zipfile.ZipFile(out)
    p = tmp_path / "x.db"
    p.write_bytes(z.read(backup.DB_ENTRY))
    c = sqlite3.connect(p)
    assert [r[0] for r in c.execute("SELECT id FROM convos")] == [keep]
    assert c.execute("SELECT COUNT(*) FROM chat WHERE display='secret question'").fetchone()[0] == 0
    c.close()
    copy = db.backup("t")
    c = sqlite3.connect(copy)
    assert c.execute("SELECT COUNT(*) FROM convos WHERE temporary=1").fetchone()[0] == 0
    c.close()
    assert coach.convo(temp)   # the live one stays while it is open
    assert db.drop_temporary() == 1 and coach.convo(temp) is None and coach.convo(keep)


def test_idle_temporary_chats_go_when_a_new_one_starts(seeded):
    set_now("2026-11-29T08:00")
    coach.create_convo(temporary=True)
    set_now("2026-11-29T21:00")
    new = coach.create_convo(temporary=True)
    rows = db.q("SELECT id, created_at FROM convos WHERE temporary=1")
    assert rows == [{"id": new, "created_at": "2026-11-29T21:00:00"}]


def test_the_model_names_a_chat_after_its_first_reply(seeded, monkeypatch):
    asked = []

    async def create(*, system, messages, **kw):
        asked.append((system, messages[0]["content"]))
        return SimpleNamespace(content=[_block('Title: "Derivative of x²."')], stop_reason="end_turn")
    monkeypatch.setattr(llm, "create", create)
    cid = coach.create_convo()
    coach.touch(cid, "what's the derivative of x^2, I keep forgetting")
    assert coach.convo(cid)["auto_title"]
    assert asyncio.run(coach.name_convo(cid, "what's the derivative of x^2", "It is 2x.")) == "Derivative of x²"
    c = coach.convo(cid)
    assert c["title"] == "Derivative of x²" and not c["auto_title"]
    # named once: later turns don't rename it
    assert asyncio.run(coach.name_convo(cid, "and x^3?", "3x^2")) is None and len(asked) == 1


def test_a_chat_renamed_by_hand_is_not_renamed_by_the_model(seeded, monkeypatch):
    async def create(**kw):
        return SimpleNamespace(content=[_block("Something else")], stop_reason="end_turn")
    monkeypatch.setattr(llm, "create", create)
    cid = coach.create_convo()
    coach.rename_convo(cid, "My own name")
    assert asyncio.run(coach.name_convo(cid, "hi", "hello")) is None
    assert coach.convo(cid)["title"] == "My own name"
    # a titled or temporary chat is never named either
    assert not coach.convo(coach.create_convo("Given"))["auto_title"]
    assert asyncio.run(coach.name_convo(coach.create_convo(temporary=True), "hi", "hello")) is None


def test_a_failed_title_call_keeps_the_first_message_title(seeded, monkeypatch):
    async def create(**kw):
        raise RuntimeError("offline")
    monkeypatch.setattr(llm, "create", create)
    cid = coach.create_convo()
    coach.touch(cid, "integration by parts")
    assert asyncio.run(coach.name_convo(cid, "integration by parts", "...")) is None
    c = coach.convo(cid)
    assert c["title"] == "integration by parts" and c["auto_title"]


def test_a_temporary_chat_left_mid_reply_goes_when_the_reply_ends(seeded, monkeypatch):
    from fastapi.testclient import TestClient
    from app import main
    client = TestClient(main.app, base_url="http://127.0.0.1:8723", headers={"x-ctu": "1"})
    monkeypatch.setattr(llm, "stream", _fake_stream([]))
    cid = coach.create_convo(temporary=True)
    agent.LIVE.add(cid)   # a reply is being written
    assert client.delete(f"/api/convos/{cid}").status_code == 200
    assert coach.convo(cid) and cid in agent.DROP
    agent.LIVE.discard(cid)
    _run("hi", cid)       # the turn ends: the conversation and everything it wrote go
    assert coach.convo(cid) is None and cid not in agent.DROP
    assert db.q("SELECT COUNT(*) AS n FROM chat WHERE convo_id=?", (cid,))[0]["n"] == 0
    # a normal chat is deleted at once, reply or not
    other = coach.create_convo("Normal")
    client.delete(f"/api/convos/{other}")
    assert coach.convo(other) is None
