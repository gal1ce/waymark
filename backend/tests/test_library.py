"""The user's library: documents read once into text with a summary; the coach sees only the index and reads a
document when a question needs it; tests, the plan draft and the gap review get the text itself."""
from __future__ import annotations

import asyncio
import io
import json
import types

import pytest
from fastapi.testclient import TestClient

from app import agent, db, library, llm, main, onboarding, practice, reset, state, tests_eod

H = {"x-ctu": "1"}
PNG = b"\x89PNG\r\n\x1a\n" + b"\0" * 64


def _pdf(text: str, pages: int = 1) -> bytes:
    """A small PDF; with text = '' its pages hold no text layer (a scan, as far as the app can tell)."""
    from pypdf import PdfWriter
    from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject
    w = PdfWriter()
    for _ in range(pages):
        page = w.add_blank_page(width=300, height=300)
        if text:
            font = DictionaryObject({NameObject("/Type"): NameObject("/Font"), NameObject("/Subtype"): NameObject("/Type1"),
                                     NameObject("/BaseFont"): NameObject("/Helvetica")})
            page[NameObject("/Resources")] = DictionaryObject({NameObject("/Font"): DictionaryObject({NameObject("/F1"): w._add_object(font)})})
            s = DecodedStreamObject()
            s.set_data(f"BT /F1 9 Tf 10 280 Td ({text}) Tj ET".encode())
            page[NameObject("/Contents")] = w._add_object(s)
    out = io.BytesIO()
    w.write(out)
    return out.getvalue()


def _fake_summary(monkeypatch, seen: list | None = None):
    async def structured(system, prompt, schema, **kw):
        if seen is not None:
            seen.append({"system": system, "prompt": prompt, **kw})
        return {"summary": "Notes on derivatives: the chain rule and product rule.", "topics": ["chain rule", "product rule"]}
    monkeypatch.setattr(llm, "structured", structured)


def test_a_text_document_is_summarized_with_the_cheap_model(monkeypatch):
    seen = []
    _fake_summary(monkeypatch, seen)
    d = library.add_upload("calc.md", "# Derivatives\n\nThe chain rule: (f∘g)' = f'(g)·g'.".encode(), kind="notes")
    assert d["status"] == "reading" and d["source"] == "text" and d["chars"] > 10
    asyncio.run(library.process(d["id"]))
    d = library.view(d["id"])
    assert d["status"] == "ready" and d["topics"] == ["chain rule", "product rule"] and "derivatives" in d["summary"]
    assert seen[0]["role"] == "chat" and "chain rule" in seen[0]["prompt"]


def test_a_document_stays_usable_when_the_summary_fails(monkeypatch):
    async def down(*a, **kw):
        raise llm.Unavailable("No AI provider answered.")
    monkeypatch.setattr(llm, "structured", down)
    d = library.add_text("Week 1", "Vectors and matrices.", kind="notes")
    asyncio.run(library.process(d["id"]))
    d = library.view(d["id"])
    assert d["status"] == "ready" and d["error"].startswith("No summary yet") and d["text"] == "Vectors and matrices."
    assert "(not summarized yet)" in library.index_block()


def test_a_picture_and_a_scanned_pdf_are_read_by_the_model(monkeypatch):
    _fake_summary(monkeypatch)
    sent = []

    async def create(**kw):
        sent.append(kw["messages"][0]["content"][1])
        return types.SimpleNamespace(content=[types.SimpleNamespace(type="text", text="[page 1]\nHandwritten: d/dx sin x = cos x")])
    monkeypatch.setattr(llm, "create", create)
    pic = library.add_upload("board.png", PNG, kind="notes")
    scan = library.add_upload("scan.pdf", _pdf("", pages=2), kind="exam")
    text_pdf = library.add_upload("typed.pdf", _pdf("Limits and continuity " * 12), kind="notes")
    assert (pic["source"], scan["source"], text_pdf["source"]) == ("image", "scan", "pdf")
    for d in (pic, scan, text_pdf):
        asyncio.run(library.process(d["id"]))
    assert [b["type"] for b in sent] == ["image", "document"]   # the typed PDF was read without the model
    assert "cos x" in library.view(pic["id"])["text"] and library.view(scan["id"])["status"] == "ready"


def test_a_picture_the_model_cant_read_fails_and_can_be_retried(monkeypatch):
    async def down(**kw):
        raise llm.Unavailable("No AI provider answered.")
    monkeypatch.setattr(llm, "create", down)
    d = library.add_upload("board.png", PNG)
    asyncio.run(library.process(d["id"]))
    assert library.view(d["id"])["status"] == "failed"
    assert library.index_block() == ""   # nothing readable to list


def test_refuses_what_it_cant_read():
    with pytest.raises(state.Refused, match="Word file"):
        library.add_upload("cv.docx", b"PK\x03\x04\x00\x00binary")
    with pytest.raises(state.Refused, match="empty"):
        library.add_upload("x.txt", b"")


def test_the_coach_sees_the_index_and_reads_on_request(monkeypatch):
    _fake_summary(monkeypatch)
    text = "\n\n".join([f"Paragraph {i} about nothing much." for i in range(40)] + ["The chain rule says differentiate the outer function."])
    d = library.add_text("Calculus notes", text, kind="notes", note="from the autumn course")
    asyncio.run(library.process(d["id"]))
    system = " ".join(b["text"] for b in agent._system())
    assert "USER'S LIBRARY" in system and "Calculus notes" in system and "from the autumn course" in system
    assert "Paragraph 3 about" not in system                      # the text itself stays out of the prompt
    assert "USER'S LIBRARY" not in " ".join(b["text"] for b in agent._system(closed=True))   # not in a closed-book test
    found = library.read_tool(d["id"], "chain rule")
    assert "outer function" in found and "Paragraph 3 " not in found
    assert library.read_tool(d["id"], "", 0).startswith(f'<document id="{d["id"]}"')
    assert "Calculus notes" in library.read_tool(0)
    assert agent.tools()[[t["name"] for t in agent.tools()].index("read_document")]


def test_material_keeps_to_its_budget_and_names_what_didnt_fit():
    a = library.add_text("CV", "C" * 5000, kind="cv")
    b = library.add_text("Notes", "N" * 50_000, kind="notes")
    out = library.material(budget=8000, whole=("cv",))
    assert out.index('name="CV"') < out.index('name="Notes"')
    assert "C" * 5000 in out and "more characters not shown" in out and len(out) < 9000
    whole = library.material(ids=[b["id"]], budget=100_000)
    assert "N" * 50_000 in whole and "not shown" not in whole
    assert a["id"] != b["id"]


def test_a_practice_test_from_documents_reads_them(seeded, monkeypatch):
    d = library.add_text("Exam 2025", "Q1. Differentiate x^2 sin x.", kind="exam")
    spec = {**practice.resolve(practice.Intent(label="From Exam 2025", count=5), None), "documents": [d["id"]]}
    assert practice.key(spec) != practice.key({**spec, "documents": []})
    seen = []

    async def structured_live(system, prompt, schema, on, **kw):
        seen.append(prompt)
        return {"questions": []}
    monkeypatch.setattr(llm, "structured_live", structured_live)
    monkeypatch.setattr(tests_eod, "has_api_key", lambda: True)
    tid = tests_eod.create_practice(spec)
    asyncio.run(tests_eod.fill(tid))
    assert "Differentiate x^2 sin x" in seen[0] and "never copy its questions" in seen[0]


def test_the_plan_draft_reads_the_cv_whole_and_notes_by_summary(monkeypatch):
    _fake_summary(monkeypatch)
    library.add_text("CV", "Built a REST API in Go at Acme.", kind="cv")
    n = library.add_text("Notes", "Long notes " * 500, kind="notes")
    asyncio.run(library.process(n["id"]))
    block = library.draft_block()
    assert "REST API in Go" in block and "Long notes Long notes" not in block and "chain rule" in block
    a = onboarding.clean_answers({"field": "CS", "goal": "Backend job", "weekdays": [0, 1], "hours": 3,
                                  "start_date": "2026-11-23", "day_start": "09:00", "day_end": "17:00"})
    prompt = onboarding._prompt(a)
    assert "REST API in Go" in prompt and "Assume what fits" not in prompt


def test_the_gap_review_reads_the_library_against_the_goal(monkeypatch):
    library.add_text("CV", "Python scripts for a lab.", kind="cv")
    db.kv_set("plan", {"answers": {"field": "Software", "goal": "Junior backend developer"}, "tracks": [
        {"label": "Backend", "units": [{"title": "HTTP"}, {"title": "SQL"}]}]})
    seen = []

    async def structured(system, prompt, schema, **kw):
        seen.append(prompt)
        return {"summary": "s", "strengths": [], "missing_material": "", "gaps": [
            {"gap": "SQL", "why": "w", "from": "[1] CV", "next_step": "n", "priority": 2},
            {"gap": "HTTP", "why": "w", "from": "[1] CV", "next_step": "n", "priority": 1}]}
    monkeypatch.setattr(llm, "structured", structured)
    out = asyncio.run(library.review("tr"))
    assert [g["gap"] for g in out["gaps"]] == ["HTTP", "SQL"]
    assert "Junior backend developer" in seen[0] and "Python scripts" in seen[0] and "Turkish" in seen[0]
    assert library.review_state()["docs"]


def test_starting_over_keeps_the_library_and_deleting_the_account_removes_it():
    d = library.add_upload("board.png", PNG)
    reset.start_over()
    assert [x["name"] for x in library.all_docs()] == ["board.png"]
    assert any(library.folder().iterdir())
    reset.delete_account(keys=False)
    assert library.all_docs() == [] and not library.folder().exists()
    assert d


def test_the_library_goes_into_a_backup():
    from app import backup
    library.add_upload("board.png", PNG)
    assert "library" in backup._folders()
    stored = next(library.folder().iterdir()).name
    assert backup._folders()["library"][1].fullmatch(stored)


def test_the_library_api():
    c = TestClient(main.app, base_url="http://127.0.0.1:8723")
    r = c.post("/api/library/texts", json={"name": "Notes", "text": "Some notes.", "kind": "notes", "note": "week 1"}, headers=H)
    assert r.status_code == 200, r.text
    did = r.json()["added"]["id"]
    assert c.put(f"/api/library/{did}", json={"kind": "exam"}, headers=H).json()["docs"][0]["kind"] == "exam"
    assert c.get(f"/api/library/{did}").json()["text"] == "Some notes."
    up = c.post("/api/library/files", content=b"plain text file", headers=H | {"x-name": "a%20b.txt", "x-kind": "cv", "content-type": "text/plain"})
    assert up.status_code == 200 and up.json()["added"]["name"] == "a b.txt" and up.json()["added"]["kind"] == "cv"
    assert c.post("/api/library/test", json={"ids": [did]}, headers=H).status_code == 409   # no AI provider here
    assert c.delete(f"/api/library/{did}", headers=H).json()["docs"][0]["name"] == "a b.txt"
    assert json.loads(json.dumps(c.get("/api/library").json()))["kinds"][0] == "notes"


def test_a_missing_study_folder_is_not_created(fresh):
    """Closing a day writes PROGRESS.md into the study folder; when that folder isn't there, it isn't made."""
    import shutil
    from app import files
    from app.config import STUDY_REPO
    shutil.rmtree(STUDY_REPO)
    with pytest.raises(RuntimeError, match="doesn't exist"):
        files.rewrite(STUDY_REPO / "PROGRESS.md", lambda old: "x")
    assert not STUDY_REPO.exists()
    STUDY_REPO.mkdir()
    files.rewrite(STUDY_REPO / "math" / "log.md", lambda old: "x")   # inside an existing one: made as needed
    assert (STUDY_REPO / "math" / "log.md").read_text() == "x"


def test_the_study_files_default_to_the_data_folder():
    """With no CTU_STUDY_REPO, PROGRESS.md and math/log.md go in the app's data folder, not the home directory."""
    import importlib, os
    from app import config
    old = os.environ.pop("CTU_STUDY_REPO")
    try:
        importlib.reload(config)
        assert config.STUDY_REPO == config.DATA_DIR / "study"
    finally:
        os.environ["CTU_STUDY_REPO"] = old
        importlib.reload(config)


def test_the_section_sign_is_shown_as_words():
    from app.state import plain_sections
    assert plain_sections("Sets · study §1.1–1.4 (1/4)") == "Sets · study sections 1.1–1.4 (1/4)"
    assert plain_sections("Read §2.3 first") == "Read section 2.3 first"
    assert plain_sections("nothing here") == "nothing here"


def test_a_day_being_planned_says_so(seeded):
    import asyncio
    from app import main, planner

    async def go():
        async with planner._lock:
            return main._day_view("2030-01-07")
    assert asyncio.run(go())["planning"] is True
    assert main._day_view("2030-01-07")["planning"] is False
