"""A short lesson for a study task, so a student who is behind can start without leaving the app. It teaches the
unit's idea with an example that is NOT one of the task's own problems (rule 1: the coach never solves the user's
work), and points to the part of the task's source to read next."""
from __future__ import annotations

import re
import time
from typing import Callable

from . import bus, llm, profile, prompts, tikz

SYSTEM = """You are the user's study coach and you write a lesson (600–900 words) that starts a study session. Assume the student meets this idea for the first time: never skip a step or a word as obvious. Write in ENGLISH. Markdown with these headings, in this order:
## Why this exists
Two to four plain sentences: the problem this idea solves and how awkward things are without it (adding 2 + 2 + 2 + 2 + 2 one by one before multiplication says "five twos" at once). No symbols yet.
## Building blocks
Each earlier idea it rests on, in one plain sentence with a concrete number or object. Assume none of them is known.
## The idea
What it is, built from the blocks above, in plain words and with a picture (see below). The precise definition comes at the end of this section, each symbol tied to something in the picture or the numbers.
## Worked example
One fully worked example, step by step, each step with its reason ("…, because …"). It must NOT be one of the problems the task asks the user to solve; pick a different, simpler one of the same kind. The result comes at the end, as the conclusion of the steps.
## Common mistakes
Two or three, each with how to notice it.
## Read next
Which part of the task's sources to read (chapter or section by name). Use a link only if it is given below; never invent a URL.
## Check yourself
Two short questions the user answers alone (no answers here; the coach checks them).

Math in LaTeX between $...$ or $$...$$ (always with the backslash: \\varepsilon, \\delta, \\frac{a}{b}). No code that solves an exercise.

At least one picture, in The idea or the Worked example, when the topic has anything to see (a function, geometry, vectors, forces, a 3D shape, memory and pointers, a value changing step by step); a table where cases are compared. The text says what to look at in it.
""" + prompts.VISUALS.split("\n", 2)[2].split("\n\n## Files")[0]


def _system() -> str:
    """The lesson prompt; without LaTeX on this computer its figures are drawn with the app's own blocks."""
    return SYSTEM + ("" if tikz.available() else prompts.NO_LATEX)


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
    async for kind, val in llm.stream(system=_system(), messages=[{"role": "user", "content": prompt}], effort="medium",
                                      max_tokens=9000):
        if kind == "final":
            resp = val
        elif on:
            on(kind, val)
    text = llm.text_of(resp).strip() if resp is not None else ""
    if not text:
        raise RuntimeError("The model returned no lesson.")
    return text[:12000]
