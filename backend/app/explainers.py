"""Step-by-step explanations the coach writes with its create_explainer tool, read one step at a time beside the
chat (frontend Explainer.tsx). Stored as {"steps": [{"heading", "text"}], "check"}; each text is Markdown."""
from __future__ import annotations

import json

from . import db

MAX_STEPS = 12


def clean(args: dict) -> tuple[str, dict] | str:
    """The title and body from the tool's input, or what is wrong with it."""
    title = " ".join(str(args.get("title") or "").split())[:120]
    steps = []
    for s in args.get("steps") or []:
        if not isinstance(s, dict):
            continue
        text = str(s.get("text") or "").strip()
        if text:
            steps.append({"heading": " ".join(str(s.get("heading") or "").split())[:120], "text": text[:12000]})
    if not title:
        return "Not created: give the explanation a title."
    if len(steps) < 2:
        return "Not created: an explanation needs at least 2 steps with text."
    return title, {"steps": steps[:MAX_STEPS], "check": str(args.get("check") or "").strip()[:2000]}


def create(title: str, body: dict, convo: int | None = None) -> int:
    return db.ex("INSERT INTO explainers (title, convo_id, body, created_at) VALUES (?,?,?,?)",
                 (title, convo, json.dumps(body, ensure_ascii=False), db.ts()))


def create_tool(args: dict, convo: int | None) -> str:
    got = clean(args)
    if isinstance(got, str):
        return got
    title, body = got
    eid = create(title, body, convo)
    cut = f" (only the first {MAX_STEPS} steps were kept)" if len(args.get("steps") or []) > MAX_STEPS else ""
    return (f"Created explanation #{eid} with {len(body['steps'])} steps{cut} (link #/explain/{eid}). It opens beside the chat. "
            "In your reply say in one or two sentences that it is ready, with its link; don't repeat its steps.")


def get(eid: int) -> dict | None:
    r = db.q1("SELECT id, title, convo_id, body, created_at FROM explainers WHERE id=?", (eid,))
    if not r:
        return None
    return {**{k: r[k] for k in ("id", "title", "convo_id", "created_at")}, **json.loads(r["body"])}
