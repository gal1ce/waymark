"""Teaching boards (make_board): what the coach may store, what it is sent back to fix, and how the notes serve it."""
from __future__ import annotations

import asyncio

import pytest
from fastapi.testclient import TestClient

from app import agent, main, prompts

H = {"x-ctu": "1"}

GOOD = {
    "title": "  Kara delik  ", "subtitle": "Olay ufku nerede?",
    "blocks": [
        {"kind": "scene", "id": "pic", "src": "```scene\nblackhole (0,0,0) 1\n```", "caption": "Disk ve ufuk"},
        {"kind": "formula", "id": "rs", "tex": "$r_s = \\frac{2GM}{c^2}$", "heading": "Schwarzschild yarıçapı",
         "parts": [{"of": "\\frac{2GM}{c^2}", "label": "kütleyle büyür", "color": "blue"}, {"of": "", "label": "boş"}]},
        {"kind": "symbols", "rows": [{"sym": "G", "text": "kütle çekim sabiti"}, {"sym": "", "text": "boş"}]},
        {"kind": "note", "tone": "example", "text": "Güneş için $r_s \\approx 3$ km"},
        {"kind": "note", "tone": "loud", "text": "Ufuk bir yüzey değildir"},
    ],
    "links": [{"from": "rs", "to": "pic", "label": "ufuk"}, {"from": "rs", "to": "nowhere"}],
}


@pytest.fixture
def client(seeded):
    return TestClient(main.app, base_url="http://127.0.0.1:8723")


def _make(args: dict) -> str:
    return asyncio.run(agent.run_tool("make_board", args))


def test_board_is_stored_as_a_plan_on_a_canvas_page(client):
    out = _make(GOOD)
    assert "#/notes/" in out and "5 blocks" in out
    pid = int(out.split("#/notes/")[1].split(")")[0])
    page = client.get(f"/api/notes/{pid}", headers=H).json()
    assert page["kind"] == "canvas" and page["title"] == "Kara delik"
    plan = page["body"]["canvas"]["plan"]
    assert plan["style"] == "ink" and plan["subtitle"] == "Olay ufku nerede?"
    pic, f, sym, ex, warn = plan["blocks"]
    assert pic["src"] == "blackhole (0,0,0) 1"                 # the fence is taken off
    assert f["tex"] == "r_s = \\frac{2GM}{c^2}"                  # and the dollars
    assert f["parts"] == [{"of": "\\frac{2GM}{c^2}", "label": "kütleyle büyür", "color": "blue"}]
    assert sym["rows"] == [{"sym": "G", "text": "kütle çekim sabiti"}]
    assert ex["tone"] == "example" and warn["tone"] == "plain"   # an unknown tone is plain
    assert plan["links"] == [{"from": "rs", "to": "pic", "label": "ufuk"}]


def test_board_is_sent_back_when_it_would_teach_badly(seeded):
    no_title = {**GOOD, "title": " "}
    assert _make(no_title).startswith("Not created")
    no_picture = {**GOOD, "blocks": [b for b in GOOD["blocks"] if b["kind"] != "scene"]}
    assert "picture" in _make(no_picture)
    no_key = {**GOOD, "blocks": [b for b in GOOD["blocks"] if b["kind"] != "symbols"]}
    assert "symbols block" in _make(no_key)
    broken = {**GOOD, "blocks": [*GOOD["blocks"], {"kind": "formula"}, {"kind": "wat"}]}
    out = _make(broken)
    assert out.startswith("Not created") and "block 6" in out and "block 7" in out


def test_coach_is_told_to_draw_boards():
    assert any(t["name"] == "make_board" for t in agent.tools())
    assert "make_board" in prompts.TEACH and "symbols block" in prompts.TEACH
    assert agent.TOOL_LABEL["make_board"] == "Drawing a board"
