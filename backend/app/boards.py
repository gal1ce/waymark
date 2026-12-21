"""Teaching boards the coach draws with its make_board tool: a canvas page in the notes laid out as a teacher fills a
blackboard (frontend teach.ts): a title, then pictures (3D scenes, graphs, diagrams), formulas with each part named,
the key to every symbol, worked examples and the key idea, with arrows between them. The tool stores the plan; the
page lays it out the first time it is opened and from then on it is an ordinary board the user can change."""
from __future__ import annotations

import json
import re
import secrets

from . import db, tikz

PICTURES = ("tikz", "scene", "graph", "diagram")
KINDS = ("tikz", "scene", "graph", "diagram", "formula", "symbols", "note", "steps")
SIZES = ("small", "half", "wide", "full")
TONES = ("plain", "key", "warn", "example")
COLORS = ("blue", "red", "green", "orange", "purple", "amber")
MAX_BLOCKS = 16


def _s(v, n: int) -> str:
    return str(v or "").strip()[:n]


def _line(v, n: int) -> str:
    return " ".join(str(v or "").split())[:n]


def _block(b: dict) -> dict | str:
    kind = b.get("kind")
    if kind not in KINDS:
        return f"unknown block kind {kind!r}"
    out: dict = {"kind": kind}
    bid = _line(b.get("id"), 40)
    if bid:
        out["id"] = bid
    if b.get("size") in SIZES:
        out["size"] = b["size"]
    if kind in PICTURES:
        src = _s(b.get("src"), 40000)
        # a fenced block sent whole: its lines only
        src = re.sub(r"^```\w*\n|\n?```\s*$", "", src)
        if not src:
            return f"a {kind} block needs its src (the lines of a ```{kind} block, without the fence)"
        out["src"] = src
        if _line(b.get("caption"), 300):
            out["caption"] = _line(b.get("caption"), 300)
        h = b.get("height")
        if isinstance(h, (int, float)) and 160 <= h <= 900:
            out["height"] = int(h)
    elif kind == "formula":
        tex = _s(b.get("tex"), 2000).strip("$ \n")
        if not tex:
            return "a formula block needs its tex"
        out["tex"] = tex
        parts = []
        for p in b.get("parts") or []:
            if isinstance(p, dict) and _s(p.get("of"), 300) and _line(p.get("label"), 200):
                part = {"of": _s(p.get("of"), 300).strip("$"), "label": _line(p.get("label"), 200)}
                if p.get("side") in ("above", "below"):
                    part["side"] = p["side"]
                if p.get("color") in COLORS:
                    part["color"] = p["color"]
                parts.append(part)
        if parts:
            out["parts"] = parts[:7]
        for k, n in (("heading", 120), ("note", 600)):
            if _line(b.get(k), n):
                out[k] = _line(b.get(k), n)
    elif kind == "symbols":
        rows = [{"sym": _s(r.get("sym"), 80), "text": _line(r.get("text"), 300)} for r in b.get("rows") or []
                if isinstance(r, dict) and _s(r.get("sym"), 80) and _line(r.get("text"), 300)]
        if not rows:
            return "a symbols block needs rows of {sym, text}"
        out["rows"] = rows[:24]
        if _line(b.get("heading"), 120):
            out["heading"] = _line(b.get("heading"), 120)
    elif kind == "note":
        text = _s(b.get("text"), 4000)
        if not text:
            return "a note block needs its text"
        out["text"] = text
        out["tone"] = b.get("tone") if b.get("tone") in TONES else "plain"
        if _line(b.get("heading"), 120):
            out["heading"] = _line(b.get("heading"), 120)
    else:
        items = [_s(x, 600) for x in b.get("items") or [] if _s(x, 600)]
        if not items:
            return "a steps block needs its items"
        out["items"] = items[:12]
        if _line(b.get("heading"), 120):
            out["heading"] = _line(b.get("heading"), 120)
    return out


def clean(args: dict) -> dict | str:
    """The plan from the tool's input, or what is wrong with it."""
    title = _line(args.get("title"), 120)
    if not title:
        return "Not created: give the board a title."
    blocks, bad = [], []
    for i, b in enumerate(args.get("blocks") or []):
        got = _block(b) if isinstance(b, dict) else "not an object"
        if isinstance(got, str):
            bad.append(f"block {i + 1}: {got}")
        else:
            blocks.append(got)
    if bad:
        return "Not created: " + "; ".join(bad[:6]) + ". Fix these and call make_board again."
    if len(blocks) < 3:
        return "Not created: a board needs at least 3 blocks (a picture, the formula or rule, what its symbols mean, an example)."
    kinds = {b["kind"] for b in blocks}
    if not kinds & set(PICTURES):
        return "Not created: a board teaches with a picture; add at least one tikz, scene, graph or diagram block."
    if "formula" in kinds and "symbols" not in kinds:
        return ("Not created: the board has formulas but no symbols block. Add one that says what every letter and symbol in "
                "them means (with its unit where it has one), then call make_board again.")
    plan: dict = {"title": title, "blocks": blocks[:MAX_BLOCKS], "style": "chalk" if args.get("style") == "chalk" else "ink"}
    if _line(args.get("subtitle"), 240):
        plan["subtitle"] = _line(args.get("subtitle"), 240)
    ids = {b.get("id") for b in blocks if b.get("id")}
    links = []
    for l in args.get("links") or []:
        if isinstance(l, dict) and l.get("from") in ids and l.get("to") in ids and l.get("from") != l.get("to"):
            link = {"from": l["from"], "to": l["to"]}
            if _line(l.get("label"), 60):
                link["label"] = _line(l.get("label"), 60)
            links.append(link)
    if links:
        plan["links"] = links[:12]
    return plan


def create(plan: dict) -> int:
    t = db.ts()
    body = {"canvas": {"items": [], "arrows": [], "strokes": [], "plan": plan}}
    return db.ex("INSERT INTO notes_pages(title, kind, body, created_at, updated_at) VALUES(?,?,?,?,?)",
                 (plan["title"][:200], "canvas", json.dumps(body, ensure_ascii=False), t, t))


def _size(svg: str) -> tuple[float, float] | None:
    """A drawn figure's width and height in pt, from its SVG."""
    m = re.search(r'<svg[^>]*\bwidth="([\d.]+)(?:pt|px)?"[^>]*\bheight="([\d.]+)(?:pt|px)?"', svg)
    if not m or float(m.group(1)) <= 0:
        return None
    return float(m.group(1)), float(m.group(2))


async def _check_tikz(blocks: list[dict]) -> list[str]:
    """Draws every tikz block (so the board opens at once) and notes its proportions; what failed, by block."""
    bad = []
    for i, b in enumerate(blocks):
        if b.get("kind") == "tikz":
            if not tikz.available():
                bad.append(f"block {i + 1} (tikz): {tikz.MISSING}")
                continue
            svg, err = await tikz.render(b["src"])
            if err:
                bad.append(f"block {i + 1} (tikz): {err}")
            elif _size(svg):
                w, h = _size(svg)
                b["ratio"] = round(h / w, 4)
                b["natural"] = round(w * 96 / 72 * 1.6)      # its writing as large as the board's (board text is 20 px)
        for k in ("text",):
            if isinstance(b.get(k), str):
                bad += [f"block {i + 1}: {e}" for e in await tikz.check_text(b[k])]
    return bad


async def create_tool(args: dict) -> str:
    got = clean(args)
    if isinstance(got, str):
        return got
    bad = await _check_tikz(got["blocks"])
    if bad:
        return "Not created: " + "; ".join(bad[:4]) + ". Fix these figures and call make_board again."
    pid = create(got)
    cut = f" (only the first {MAX_BLOCKS} blocks were kept)" if len(args.get("blocks") or []) > MAX_BLOCKS else ""
    return (f"Created board #{pid} “{got['title']}” with {len(got['blocks'])} blocks{cut} (link #/notes/{pid}). It opens beside "
            "the chat, in the user's notes; they can select any part of it and ask you about it. In your reply say in one or two "
            "sentences what the board shows and where to look first, with its link; don't repeat the board.")


MAX_SECTIONS = 40


def page_clean(args: dict) -> dict | str:
    """A notes page (a document, top to bottom) from write_page's input, or what is wrong with it."""
    title = _line(args.get("title"), 120)
    if not title:
        return "Not written: give the page a title."
    blocks, row, prev = [], None, None
    for i, sec in enumerate(args.get("sections") or []):
        if not isinstance(sec, dict):
            continue
        text = _s(sec.get("text"), 40000)
        if not text:
            continue
        b: dict = {"id": f"s{i}{secrets_hex()}", "type": "text", "md": text}
        if sec.get("beside") and prev is not None:
            if row is None:
                row = f"r{i}{secrets_hex()}"
                prev["row"] = row
            b["row"] = row
        else:
            row = None
        if sec.get("tone") in ("muted", "accent"):
            b["tone"] = sec["tone"]
        if sec.get("align") in ("center", "right", "justify"):
            b["talign"] = sec["align"]
        blocks.append(b)
        prev = b
    if not blocks:
        return "Not written: a page needs at least one section with text."
    return {"title": title, "blocks": blocks[:MAX_SECTIONS]}


def secrets_hex() -> str:
    return secrets.token_hex(3)


async def write_page_tool(args: dict) -> str:
    got = page_clean(args)
    if isinstance(got, str):
        return got
    bad = []
    for i, b in enumerate(got["blocks"]):
        bad += [f"section {i + 1}: {e}" for e in await tikz.check_text(b["md"])]
    if bad:
        return "Not written: " + "; ".join(bad[:4]) + ". Fix these figures and call write_page again."
    t = db.ts()
    body = {"blocks": got["blocks"], "page": {"size": "A3"}}
    pid = db.ex("INSERT INTO notes_pages(title, kind, body, created_at, updated_at) VALUES(?,?,?,?,?)",
                (got["title"][:200], "doc", json.dumps(body, ensure_ascii=False), t, t))
    return (f"Wrote page #{pid} “{got['title']}” with {len(got['blocks'])} sections (link #/notes/{pid}). It opens beside the chat, "
            "in the user's notes. In your reply say in one or two sentences what is on it, with its link; don't repeat it.")
