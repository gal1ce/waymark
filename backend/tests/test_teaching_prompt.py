"""How the coach teaches a new idea (prompts.TEACH): in every plan's chat, above a short Length setting, and in lessons."""
from __future__ import annotations

from app import agent, coach, lessons, prompts


def _chat_system() -> str:
    return "\n".join(b["text"] for b in agent._system(None))


def test_every_chat_gets_the_teaching_order():
    s = _chat_system()
    assert "## Teaching a new idea" in s
    for step in ("Why it exists", "The building blocks", "small concrete case", "comes last"):
        assert step in prompts.TEACH
    assert s.index("## Teaching a new idea") < s.index("USER-CONFIGURED STYLE")   # rules before the user's style


def test_short_length_never_shortens_a_new_idea():
    s = coach.style_block()
    assert "Teaching a new idea in full, whatever this setting" in s
    assert "never shortens the explanation of a new idea" in prompts.TEACH


def test_pictures_must_teach_something():
    assert "never for decoration" in prompts.VISUALS
    assert "Label what matters" in prompts.VISUALS


def test_lessons_start_with_why_and_can_draw():
    assert lessons.SYSTEM.index("## Why this exists") < lessons.SYSTEM.index("## The idea")
    assert "```graph" in lessons.SYSTEM and "```diagram" in lessons.SYSTEM
    assert "## Files the user sends" not in lessons.SYSTEM


def test_closed_book_has_no_teaching_section():
    assert "## Teaching a new idea" not in "\n".join(b["text"] for b in agent._system(None, closed=True))
