"""Step-by-step explanation pages (create_explainer): what the coach may store and how the page reads it back."""
from __future__ import annotations

import asyncio

import pytest
from fastapi.testclient import TestClient

from app import agent, main, prompts

H = {"x-ctu": "1"}


@pytest.fixture
def client(seeded):
    return TestClient(main.app, base_url="http://127.0.0.1:8723")


def _make(args: dict) -> str:
    return asyncio.run(agent.run_tool("create_explainer", args))


def test_explainer_is_stored_and_served(client):
    out = _make({"title": "  Derivative  ", "check": "What is the slope of x² at 3?",
                 "steps": [{"heading": "Why", "text": "Speed at one moment."},
                           {"heading": "Secant", "text": "```graph\ny = x^2\n```"},
                           {"heading": "Empty", "text": "   "}]})
    assert "#/explain/" in out and "2 steps" in out
    eid = int(out.split("#/explain/")[1].split(")")[0])
    e = client.get(f"/api/explainers/{eid}", headers=H).json()
    assert e["title"] == "Derivative" and e["check"].startswith("What is")
    assert [s["heading"] for s in e["steps"]] == ["Why", "Secant"]   # the empty step is dropped
    assert client.get("/api/explainers/999", headers=H).status_code == 404


def test_explainer_needs_a_title_and_two_steps(seeded):
    assert _make({"title": "", "steps": [{"heading": "a", "text": "x"}, {"heading": "b", "text": "y"}], "check": ""}).startswith("Not created")
    assert _make({"title": "T", "steps": [{"heading": "a", "text": "x"}], "check": ""}).startswith("Not created")
    many = _make({"title": "T", "check": "", "steps": [{"heading": str(i), "text": "x"} for i in range(20)]})
    assert "12 steps" in many and "only the first 12" in many


def test_coach_is_told_when_to_use_it():
    assert any(t["name"] == "create_explainer" for t in agent.tools())
    assert "create_explainer" in prompts.TEACH
    assert agent.TOOL_LABEL["create_explainer"]
