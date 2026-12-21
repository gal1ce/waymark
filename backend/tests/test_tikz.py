"""TikZ figures (app/tikz.py): what a figure may contain, how LaTeX's errors come back to the coach, and the tools that
check figures before anything is saved (write_page, make_board, test questions with a figure)."""
from __future__ import annotations

import asyncio
import json

import pytest

from app import agent, boards, db, prompts, tests_eod, tikz

LATEX = pytest.mark.skipif(not tikz.available(), reason="pdflatex / pdftocairo not installed")
BELL = r"""\begin{tikzpicture}
\begin{axis}[axis lines=middle, width=8cm, height=4cm, ticks=none, domain=-3:3, samples=40]
\addplot[thick, fill=red!15] {exp(-x^2)} \closedcycle;
\end{axis}
\end{tikzpicture}"""


@pytest.mark.parametrize("src", [
    r"\input{/etc/passwd}",
    r"\draw (0,0) -- (1,1); \immediate\write18{rm -rf /}",
    r"\catcode`\^=7",
    r"\openin5=/etc/hostname",
    r"\csname input\endcsname{x}",
    r"\addplot table {data.csv};",
    r"\addplot gnuplot {x^2};",
    r"\includegraphics{photo.png}",
    r"\pdfprimitive\input",
    r"^^5cinput{x}",
])
def test_figures_cannot_reach_files_or_programs(src):
    got = tikz.document(src)
    assert isinstance(got, str) and "can't be used" in got


def test_packages_are_the_loaded_ones_only():
    ok = tikz.document("\\usepackage{pgfplots}\n\\draw (0,0) circle (1);")
    assert isinstance(ok, tuple)
    assert "\\usepackage{pgfplots}\n\\draw" not in ok[0]          # the line is taken out: pgfplots is already loaded
    bad = tikz.document("\\usepackage{shellesc}\n\\draw (0,0) circle (1);")
    assert isinstance(bad, str) and "shellesc" in bad


def test_bare_drawing_commands_are_wrapped_and_lines_still_count_from_the_source():
    doc, pre = tikz.document("\\draw (0,0) -- (1,1);")
    lines = doc.split("\n")
    assert lines[pre - 1] == "\\begin{tikzpicture}" and lines[pre] == "\\draw (0,0) -- (1,1);"
    doc2, pre2 = tikz.document(BELL)
    assert doc2.split("\n")[pre2] == "\\begin{tikzpicture}"          # already a tikzpicture: not wrapped twice


def test_empty_and_huge_figures_are_refused():
    assert tikz.document("   ") == "The figure is empty."
    assert "too long" in tikz.document("x" * (tikz.MAX_SRC + 1))


@LATEX
def test_a_figure_is_drawn_as_svg_and_cached(fresh):
    svg, err = tikz.render_sync(BELL)
    assert err is None and svg.lstrip().startswith("<?xml") and "<svg" in svg
    assert (tikz.cache_dir() / f"{tikz.key(BELL)}.svg").exists()
    assert tikz.render_sync(BELL) == (svg, None)


@LATEX
def test_latex_errors_come_back_short_with_the_source_line(fresh):
    _, err = tikz.render_sync("\\begin{tikzpicture}\n\\draw (0,0) -- (1,1) \\nonsense;\n\\end{tikzpicture}")
    assert err == "line 2: unknown command \\nonsense"
    _, err = tikz.render_sync("\\draw (0,0) -- (1,1)")
    assert err and err.startswith("line ") and "semicolon" in err


@LATEX
def test_write_page_refuses_a_broken_figure_and_saves_none(fresh):
    before = db.q1("SELECT COUNT(*) n FROM notes_pages")["n"]
    out = asyncio.run(agent.run_tool("write_page", {"title": "Bell", "sections": [
        {"text": "Why it matters."}, {"text": "```tikz\n\\draw (0,0) -- (1,1) \\nonsense;\n```"}]}))
    assert out.startswith("Not written: section 2: tikz figure 1: line 1: unknown command \\nonsense")
    assert db.q1("SELECT COUNT(*) n FROM notes_pages")["n"] == before


@LATEX
def test_write_page_writes_an_a3_page_with_columns(fresh):
    out = asyncio.run(agent.run_tool("write_page", {"title": "Gaussian integral", "sections": [
        {"text": "Why it matters."},
        {"text": "```tikz\n" + BELL + "\n```"},
        {"text": "The polar slice.", "beside": True},
        {"text": "$$\\boxed{I = \\sqrt\\pi}$$", "align": "center"},
    ]}))
    assert out.startswith("Wrote page #")
    row = db.q1("SELECT * FROM notes_pages ORDER BY id DESC LIMIT 1")
    body = json.loads(row["body"])
    assert row["kind"] == "doc" and body["page"] == {"size": "A3"}
    b = body["blocks"]
    assert b[1]["row"] == b[2]["row"] and "row" not in b[0] and "row" not in b[3]
    assert b[3]["talign"] == "center"


def test_page_sections_beside_each_other_share_one_row():
    got = boards.page_clean({"title": "T", "sections": [
        {"text": "a"}, {"text": "b", "beside": True}, {"text": "c", "beside": True}, {"text": "d"}, {"text": "e", "beside": True}]})
    rows = [b.get("row") for b in got["blocks"]]
    assert rows[0] == rows[1] == rows[2] and rows[0]
    assert rows[3] == rows[4] and rows[3] != rows[0]
    assert boards.page_clean({"title": "", "sections": [{"text": "a"}]}).startswith("Not written")
    assert boards.page_clean({"title": "T", "sections": [{"text": "  "}]}).startswith("Not written")


@LATEX
def test_a_board_figure_knows_its_size(fresh):
    out = asyncio.run(agent.run_tool("make_board", {"title": "Bell", "blocks": [
        {"kind": "tikz", "src": BELL}, {"kind": "formula", "tex": "I = \\sqrt\\pi"},
        {"kind": "symbols", "rows": [{"sym": "I", "text": "the area"}]}]}))
    assert out.startswith("Created board #")
    plan = json.loads(db.q1("SELECT body FROM notes_pages ORDER BY id DESC LIMIT 1")["body"])["canvas"]["plan"]
    fig = plan["blocks"][0]
    assert 0.2 < fig["ratio"] < 1 and fig["natural"] > 200


@LATEX
def test_a_test_question_with_a_broken_figure_is_dropped_and_asked_again(fresh):
    class Live:
        def __init__(self): self.lines = []
        def log(self, msg, kind=""): self.lines.append(msg)
    good = {"id": "q1", "type": "short", "prompt": "What is the area?", "answer": "1", "figure": BELL}
    bad = {"id": "q2", "type": "short", "prompt": "Read the slope.", "answer": "2", "figure": "\\draw (0,0) -- (1,1) \\oops;"}
    none = {"id": "q3", "type": "short", "prompt": "2 + 2?", "answer": "4", "figure": ""}
    dropped: list = []
    kept = asyncio.run(tests_eod._check_figures([good, bad, none], Live(), dropped))
    assert [q["id"] for q in kept] == ["q1", "q3"]
    assert "figure" not in kept[1]                                    # an empty picture isn't stored
    assert dropped[0][0]["id"] == "q2" and "\\oops" in dropped[0][1]


def test_a_question_with_a_figure_is_not_taken_for_one_that_hides_its_object():
    q = {"prompt": "What is the slope of the graph at the marked point?", "math": "", "code": ""}
    assert tests_eod._maybe_incomplete(q)
    assert not tests_eod._maybe_incomplete({**q, "figure": BELL})


def test_the_coach_is_told_where_an_answer_goes_and_how_to_draw():
    text = prompts.TEACH + prompts.VISUALS
    for must in ("In the chat, with no page or board", "create_explainer", "write_page", "make_board",
                 "Make at most one of these per request", "How you talk", "Level:", "the sentence just before it",
                 "never on top of a line", "draw the real thing"):
        assert must in text, must
    tools = {t["name"]: t for t in agent.TOOLS}
    assert "write_page" in tools and "tikz" in tools["make_board"]["input_schema"]["properties"]["blocks"]["items"]["properties"]["kind"]["enum"]


def test_without_latex_the_coach_draws_with_the_apps_own_figures(fresh, monkeypatch):
    """The packaged program brings no LaTeX: the coach is told so, and a tikz figure it writes anyway is refused with
    the way out (a graph, diagram or scene) instead of a page or board that shows only an error box."""
    from app import lessons
    monkeypatch.setattr(tikz, "available", lambda: False)
    assert any("No LaTeX on this computer" in p["text"] for p in agent._system())
    assert "No LaTeX on this computer" in lessons._system()
    out = asyncio.run(agent.run_tool("write_page", {"title": "Bell", "sections": [{"text": "Text\n\n```tikz\n" + BELL + "\n```"}]}))
    assert out.startswith("Not written") and "graph, diagram or scene" in out
    out = asyncio.run(agent.run_tool("make_board", {"title": "Bell", "blocks": [
        {"kind": "tikz", "src": BELL}, {"kind": "formula", "tex": "I = \\sqrt\\pi"},
        {"kind": "symbols", "rows": [{"sym": "I", "text": "the area"}]}]}))
    assert "graph, diagram or scene" in out and not out.startswith("Created")
    monkeypatch.setattr(tikz, "available", lambda: True)
    assert not any("No LaTeX on this computer" in p["text"] for p in agent._system())
