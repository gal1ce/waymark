"""Files on chat messages (screenshots, PDFs, code files), and the closed book holding when a graded test is left part
way. Nothing here goes to the network."""
from __future__ import annotations

import asyncio
import base64
import json
import struct
import zlib
from types import SimpleNamespace

import pytest

from app import agent, attach, cli, coach, db, llm, oai, prompts, state
from conftest import set_now
from test_closed_book import _block, _sent
from test_custom_plan import H, client  # noqa: F401


def _png(w=4, h=4) -> bytes:
    raw = b"".join(b"\x00" + b"\xff\x00\x00" * w for _ in range(h))

    def ch(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xffffffff)
    return b"\x89PNG\r\n\x1a\n" + ch(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + ch(b"IDAT", zlib.compress(raw)) + ch(b"IEND", b"")


def _b64(b: bytes) -> str:
    return base64.b64encode(b).decode()


def _fake(seen, reply="Okay."):
    async def stream(*, system, messages, tools=None, **kw):
        seen.append({"tools": tools, "messages": json.loads(json.dumps(messages))})
        yield "text", reply
        yield "final", SimpleNamespace(content=[_block(reply)], stop_reason="end_turn")
    return stream


def _run(text, cid, closed, files=None):
    async def go():
        return [ev async for ev in agent.chat_events(text, cid, closed, files)]
    return asyncio.run(go())


# ------------------------------------------------------------------ files

def test_a_file_is_known_by_its_bytes_not_by_what_the_browser_says(seeded):
    m = attach.save("shot.txt", "text/plain", _b64(_png()))
    assert (m["kind"], m["mime"]) == ("image", "image/png")
    assert attach.save("again.png", "image/png", _b64(_png()))["id"] == m["id"]    # same bytes, one copy
    assert attach.save("a.py", "", _b64(b"print(1)\n"))["kind"] == "text"
    assert attach.save("x.pdf", "", _b64(b"%PDF-1.4 ..."))["kind"] == "pdf"
    with pytest.raises(state.Refused):
        attach.save("a.exe", "application/octet-stream", _b64(b"MZ\x90\x00"))
    with pytest.raises(state.Refused):
        attach.save("big.png", "image/png", _b64(b"\x89PNG\r\n\x1a\n" + b"0" * (attach.MAX_IMAGE + 1)))
    with pytest.raises(state.Refused):
        attach.resolve(["0" * 32])          # never uploaded
    assert attach.path("../../etc/passwd") is None and attach.info("../x") is None


def test_a_screenshot_reaches_the_model_and_the_thread_shows_it(seeded, monkeypatch):
    set_now("2026-11-23T14:00")
    seen = []
    monkeypatch.setattr(llm, "stream", _fake(seen))
    img = attach.save("error.png", "image/png", _b64(_png()))
    code = attach.save("main.c", "", _b64(b"int main(void) { return 0; }\n"))
    cid = agent.prepare(None, False)
    evs = _run("Why does this fail?", cid, False, attach.resolve([img["id"], code["id"]]))
    assert evs[-1]["type"] == "done"
    blocks = [b for m in seen[0]["messages"] if isinstance(m["content"], list) for b in m["content"]]
    pics = [b for b in blocks if b["type"] == "image"]
    assert len(pics) == 1 and pics[0]["source"]["media_type"] == "image/png"
    assert base64.b64decode(pics[0]["source"]["data"]) == _png()
    assert any(b["type"] == "text" and '<file name="main.c">' in b["text"] and "int main" in b["text"] for b in blocks)
    shown = [m for m in coach.messages(cid) if m["role"] == "user"]
    assert [f["name"] for f in shown[-1]["files"]] == ["error.png", "main.c"]

    # a later turn sends the picture again (it is among the last few), and stored rows stay plain text
    seen.clear()
    _run("And now?", cid, False)
    assert any(b.get("type") == "image" for m in seen[0]["messages"] if isinstance(m["content"], list) for b in m["content"])
    row = db.q1("SELECT content FROM chat WHERE convo_id=? AND role='user' AND display<>'' ORDER BY id LIMIT 1", (cid,))
    assert json.loads(row["content"]) == "Why does this fail?"


def test_only_the_last_few_turns_resend_their_pictures(seeded, monkeypatch):
    set_now("2026-11-23T14:00")
    seen = []
    monkeypatch.setattr(llm, "stream", _fake(seen))
    cid = agent.prepare(None, True)
    for i in range(attach.FULL_TURNS + 2):
        f = attach.save(f"s{i}.png", "image/png", _b64(_png(4 + i)))
        _run(f"look {i}", cid, False, attach.resolve([f["id"]]))
    blocks = [b for m in seen[-1]["messages"] if isinstance(m["content"], list) for b in m["content"]]
    assert sum(b["type"] == "image" for b in blocks) == attach.FULL_TURNS
    assert sum("not sent again" in b.get("text", "") for b in blocks) == 2


def test_a_message_can_be_only_a_file(client, monkeypatch):  # noqa: F811
    seen = []
    monkeypatch.setattr(llm, "stream", _fake(seen))
    monkeypatch.setattr("app.main.has_api_key", lambda: True)
    r = client.post("/api/chat/files", json={"name": "shot.png", "mime": "image/png", "data": _b64(_png())}, headers=H)
    assert r.status_code == 200, r.text
    fid = r.json()["id"]
    got = client.get(f"/api/chat/files/{fid}")
    assert got.status_code == 200 and got.content == _png() and got.headers["content-type"] == "image/png"
    assert client.get("/api/chat/files/" + "f" * 32).status_code == 404
    r = client.post("/api/chat", json={"text": "", "files": [fid]}, headers=H)
    assert r.status_code == 200, r.text
    assert "only the attached file" in _sent({"messages": [seen[0]["messages"][-1]]}) or any(
        "only the attached file" in (b.get("text") or "") for m in seen[0]["messages"] if isinstance(m["content"], list) for b in m["content"])
    assert client.post("/api/chat", json={"text": "  "}, headers=H).status_code == 409


def test_providers_get_pictures_in_their_own_shape(seeded):
    img = attach.save("a.png", "image/png", _b64(_png()))
    content = [{"type": "text", "text": "what is this"}, *attach.blocks([img], True)]
    msgs = oai.to_openai("sys", [{"role": "user", "content": content}])
    parts = msgs[-1]["content"]
    assert any(p["type"] == "image_url" and p["image_url"]["url"].startswith("data:image/png;base64,") for p in parts)
    # Claude Code: a picture goes in as a content block of one stream-json message, in place in the transcript
    bl = cli.prompt_blocks([{"role": "user", "content": "hi"}, {"role": "assistant", "content": "hello"},
                            {"role": "user", "content": content}])
    kinds = [b["type"] for b in bl]
    assert kinds.count("image") == 1 and kinds[0] == "text"
    i = kinds.index("image")
    assert "### User" in bl[i - 1]["text"] and "what is this" in bl[i - 1]["text"]


# ------------------------------------------------------------------ closed book

def _graded(status, used=0, kind="eod", day="2026-11-23"):
    q = [{"id": "q1", "type": "short", "prompt": "Solve 3x + 4 = 19.", "answer": "5", "topic": "Linear equations"}]
    return db.ex("INSERT INTO tests(date,kind,status,created_at,questions,answers,time_limit_min,used_sec) "
                 "VALUES(?,?,?,'x',?,'{}',30,?)", (day, kind, status, json.dumps(q), used))


def test_a_graded_test_left_part_way_keeps_the_book_closed(seeded):
    set_now("2026-11-23T21:30")
    tid = _graded("ready", used=120)
    assert agent.closed_book(False)
    # not started, a practice test, or one from another day: open
    db.ex("UPDATE tests SET used_sec=0 WHERE id=?", (tid,))
    assert not agent.closed_book(False)
    db.ex("UPDATE tests SET used_sec=120, kind='practice' WHERE id=?", (tid,))
    assert not agent.closed_book(False)
    db.ex("UPDATE tests SET kind='eod', date='2026-11-22' WHERE id=?", (tid,))
    assert not agent.closed_book(False)


def test_the_coach_never_sees_a_graded_question_before_it_is_handed_in(seeded):
    set_now("2026-11-23T14:00")
    tid = _graded("ready")
    assert "3x + 4" not in agent.test_detail(tid) and "Linear equations" in agent.test_detail(tid)
    db.ex("UPDATE tests SET kind='practice' WHERE id=?", (tid,))
    assert "3x + 4" in agent.test_detail(tid)    # a practice test is for learning


def test_closed_book_holds_back_code_whatever_the_model_writes(seeded, monkeypatch):
    set_now("2026-11-23T14:00")
    seen = []
    monkeypatch.setattr(llm, "stream", _fake(seen, "Here:\n```c\nint f(int x) {\n  return x * 2;\n}\n```\nDone."))
    _graded("ready", used=60)
    cid = agent.prepare(None, False, closed=True)
    evs = _run("write it", cid, True)
    reply = evs[-1]["reply"]
    assert "return x * 2" not in reply and "code removed" in reply
    assert "[PAUSED TEST]" in _sent(seen[0]) and prompts.CLOSED_BOOK in _sent(seen[0])


def test_a_learning_task_may_show_example_code(seeded, monkeypatch):
    """Code that teaches is allowed while a learning task runs (the prompt keeps it off the user's own exercise);
    only a graded test holds code back."""
    from app import state
    set_now("2026-11-23T14:00")
    t = db.q1("SELECT id FROM tasks WHERE learning=1 AND date='2026-11-23' LIMIT 1") or db.q1("SELECT id FROM tasks WHERE learning=1 LIMIT 1")
    db.ex("UPDATE tasks SET date='2026-11-23' WHERE id=?", (t["id"],))
    state.start_task(t["id"])
    seen = []
    code = "A loop, for example:\n```python\nfor x in [1, 2, 3]:\n    total = x * 2\n    print(total)\n```"
    monkeypatch.setattr(llm, "stream", _fake(seen, code))
    reply = _run("show me a loop", agent.prepare(None, True), False)[-1]["reply"]
    assert "print(total)" in reply and "code removed" not in reply
    assert "example code that teaches is fine" in _sent(seen[0])


def test_a_reply_marked_down_is_named_in_the_next_turn(client, monkeypatch):  # noqa: F811
    seen = []
    monkeypatch.setattr(llm, "stream", _fake(seen))
    cid = agent.prepare(None, True)
    _run("explain sets", cid, False)
    rid = [m for m in coach.messages(cid) if m["role"] == "assistant"][-1]["id"]
    assert client.put(f"/api/chat/{rid}/rating", json={"rating": -1}, headers=H).status_code == 200
    assert [m for m in coach.messages(cid) if m["id"] == rid][0]["rating"] == -1
    _run("again", cid, False)
    assert "[FEEDBACK]" in _sent(seen[-1])
    client.put(f"/api/chat/{rid}/rating", json={"rating": 0}, headers=H)
    assert "rating" not in [m for m in coach.messages(cid) if m["id"] == rid][0]
    uid = [m for m in coach.messages(cid) if m["role"] == "user"][0]["id"]
    assert client.put(f"/api/chat/{uid}/rating", json={"rating": 1}, headers=H).status_code == 409
