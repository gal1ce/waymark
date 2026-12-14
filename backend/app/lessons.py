"""A short lesson for a study task, so a student who is behind can start without leaving the app. It teaches the
unit's idea with an example that is NOT one of the task's own problems (rule 1: the coach never solves the user's
work), and points to the part of the task's source to read next."""
from __future__ import annotations

import re
import time
from typing import Callable

from . import bus, llm, profile

SYSTEM = """You are the user's study coach and you write a SHORT lesson (350–550 words) that starts a study session. Write in ENGLISH. Markdown with these headings, in this order:
## The idea
Two to four plain sentences: what this is and why it matters, before any symbols.
## Definitions
The precise statements the unit needs, each with one sentence saying what it means.
## Worked example
One fully worked example, step by step, each step with its reason. It must NOT be one of the problems the task asks the user to solve; pick a different, simpler one of the same kind.
## Common mistakes
Two or three, each with how to notice it.
## Read next
Which part of the task's sources to read (chapter or section by name). Use a link only if it is given below; never invent a URL.
## Check yourself
Two short questions the user answers alone (no answers here; the coach checks them).

Math in LaTeX between $...$ or $$...$$ (always with the backslash: \\varepsilon, \\delta, \\frac{a}{b}). No code that solves an exercise."""


class Live:
    """Narrates one lesson as it is written, on the app's stream (`lesson_progress`): the steps, the model in use,
    the section being written and the text so far, so the task shows the lesson arriving instead of a spinner."""

    def __init__(self, task_id: int):
        self.t0, self.last = time.monotonic(), 0.0
        self.d: dict = {"task_id": task_id, "phase": "preparing", "model": None, "text": "", "log": []}
        _LIVE[task_id] = self.d
        for old in sorted(_LIVE)[:-20]:
            _LIVE.pop(old, None)

    def elapsed(self) -> float:
        return round(time.monotonic() - self.t0, 1)

    def push(self, force: bool = False) -> None:
        n = time.monotonic()
        if force or n - self.last > 0.15:
            self.last = n
            self.d["elapsed"] = self.elapsed()
            bus.publish("lesson_progress", self.d)

    def log(self, text: str, kind: str = "step") -> None:
        self.d["log"].append({"t": self.elapsed(), "text": text, "kind": kind})
        self.push(force=True)

    def phase(self, p: str) -> None:
        self.d["phase"] = p
        self.push(force=True)

    def on(self, kind: str, val) -> None:
        if kind == "model":
            self.d["model"], self.d["phase"] = val, "writing"
            self.log(f"Asking {val} to write the lesson")
        elif kind == "switch":
            self.log(f"{val[0]} didn't answer, trying {val[1]}", "warn")
        elif kind == "restart":
            self.log(val, "warn")
            self.d["text"] = ""
        elif kind == "rewind":   # a draft of the same reply came first: its sections are written again
            self.d["log"] = [e for e in self.d["log"] if e["kind"] != "q"]
            self.d["text"] = ""
        elif kind == "text":
            before = self.d["text"]
            if not before:
                self.log("First words arrived, writing")
            self.d["text"] = before + val
            # each heading that is complete in the new text and wasn't in the old one: the section being written
            for h in re.findall(r"^##\s+(.+)\n", self.d["text"], re.M)[len(re.findall(r"^##\s+(.+)\n", before, re.M)):]:
                self.log(h.strip(), "q")
            self.push()


_LIVE: dict[int, dict] = {}   # task id → the lesson being written; a page opened mid-way picks it up


def live(task_id: int) -> dict | None:
    return _LIVE.get(task_id)


async def write(task: dict, tr: dict, on: Callable[[str, object], None] | None = None) -> str:
    units = tr.get("units") or []
    m = task.get("meta") or {}
    u = units[m["unit"]] if isinstance(m.get("unit"), int) and m["unit"] < len(units) else {}
    a = profile.active().get("answers") or {}
    src = "; ".join(r["label"] + (f" <{r['href']}>" if r.get("href") else "") for r in task.get("resources") or []) or "none given"
    prompt = (f"Course: {tr['label']}\nUnit: {u.get('title', task['title'])}\nObjective: {u.get('objective', '')}\n"
              f"Task: {task['title']}\n{task.get('detail', '')}\nIts problems (do NOT solve these): {u.get('practice', '')}\n"
              f"Sources: {src}\nThe student: {a.get('level') or 'not said'}; {a.get('background') or 'background not said'}")
    resp = None
    async for kind, val in llm.stream(system=SYSTEM, messages=[{"role": "user", "content": prompt}], effort="medium",
                                      max_tokens=4000):
        if kind == "final":
            resp = val
        elif on:
            on(kind, val)
    text = llm.text_of(resp).strip() if resp is not None else ""
    if not text:
        raise RuntimeError("The model returned no lesson.")
    return text[:12000]
