"""Projects (app/projects.py): their documents, instructions and memory reach the coach only in their own chats."""
import pytest
from fastapi.testclient import TestClient

from app import agent, coach, main, projects


@pytest.fixture
def client(seeded):
    return TestClient(main.app, base_url="http://127.0.0.1:8723", headers={"x-ctu": "1"})


def _pdf(text: str) -> bytes:
    """A one-page PDF with `text` on it, built by hand (no PDF writer in the app)."""
    stream = f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode()
    objs = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
            b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream",
            b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    out, offs = b"%PDF-1.4\n", []
    for i, o in enumerate(objs, 1):
        offs.append(len(out))
        out += f"{i} 0 obj\n".encode() + o + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode() + b"".join(f"{o:010d} 00000 n \n".encode() for o in offs)
    out += f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF".encode()
    return out


def test_create_list_and_edit(client):
    p = client.post("/api/projects", json={"name": "  Linear algebra ", "description": "Pass the midterm"}).json()
    assert p["name"] == "Linear algebra" and p["files"] == [] and p["convos"] == []
    assert [x["name"] for x in client.get("/api/projects").json()["projects"]] == ["Linear algebra"]
    r = client.patch(f"/api/projects/{p['id']}", json={"instructions": "Always use 2x2 examples.", "pinned": True}).json()
    assert r["instructions"] == "Always use 2x2 examples." and r["pinned"] is True
    client.patch(f"/api/projects/{p['id']}", json={"archived": True})
    assert client.get("/api/projects").json()["projects"] == []
    assert len(client.get("/api/projects?archived=true").json()["projects"]) == 1
    assert client.post("/api/projects", json={"name": "   "}).status_code == 409


def test_documents_text_and_pdf(client):
    pid = client.post("/api/projects", json={"name": "C"}).json()["id"]
    r = client.post(f"/api/projects/{pid}/files", content="int main() { return 0; }\n".encode(),
                    headers={"x-name": "main.c", "content-type": "text/x-c"}).json()
    assert r["files"][0]["name"] == "main.c" and r["files"][0]["kind"] == "file"
    r = client.post(f"/api/projects/{pid}/files", content=_pdf("Eigenvalues are roots"),
                    headers={"x-name": "notes%20week%201.pdf", "content-type": "application/pdf"}).json()
    doc = r["files"][1]
    assert doc["name"] == "notes week 1.pdf" and doc["kind"] == "pdf"
    assert "Eigenvalues are roots" in client.get(f"/api/projects/{pid}/files/{doc['id']}").json()["text"]
    r = client.post(f"/api/projects/{pid}/texts", json={"name": "", "text": "Syllabus\nweek 1: vectors"}).json()
    assert r["files"][2]["name"] == "Syllabus"
    assert client.post(f"/api/projects/{pid}/files", content=b"\x00\x01\x02\xff" * 50,
                       headers={"x-name": "pic.bin"}).status_code == 409
    client.delete(f"/api/projects/{pid}/files/{doc['id']}")
    assert [f["name"] for f in client.get(f"/api/projects/{pid}").json()["files"]] == ["main.c", "Syllabus"]


def test_the_coach_sees_a_project_only_in_its_chats(client):
    pid = client.post("/api/projects", json={"name": "Physics", "description": "Mechanics exam"}).json()["id"]
    client.patch(f"/api/projects/{pid}", json={"instructions": "Answer with SI units."})
    client.post(f"/api/projects/{pid}/texts", json={"name": "Formula sheet", "text": "F = m a"})
    coach.add_memory("Prefers short answers.")
    client.post(f"/api/projects/{pid}/memory", json={"text": "Struggles with free-body diagrams."})
    inside = agent.prepare(None, True, project_id=pid)
    outside = agent.prepare(None, True)
    block = coach.style_block(inside)
    assert "Physics" in block and "Answer with SI units." in block and "F = m a" in block
    assert "Struggles with free-body diagrams." in block and "Prefers short answers." in block
    plain = coach.style_block(outside)
    assert "Physics" not in plain and "free-body" not in plain and "Prefers short answers." in plain
    # the project can leave the account's notes out
    client.patch(f"/api/projects/{pid}", json={"account_memory": False})
    assert "Prefers short answers." not in coach.style_block(inside)
    # account memory stays the account's: the project's note isn't in the coach settings' list
    assert [n["text"] for n in coach.memory()] == ["Prefers short answers."]


def test_remember_in_a_project_chat_goes_to_the_project(client):
    import asyncio
    pid = client.post("/api/projects", json={"name": "Chess"}).json()["id"]
    cid = agent.prepare(None, True, project_id=pid)
    token = agent._turn_tests.set({"router": False, "ids": {}, "convo": cid})
    try:
        asyncio.run(agent.run_tool("remember", {"text": "Plays the Sicilian."}))
    finally:
        agent._turn_tests.reset(token)
    assert [n["text"] for n in coach.memory(pid)] == ["Plays the Sicilian."]
    assert coach.memory() == []


def test_chats_pin_move_and_project_delete(client):
    pid = client.post("/api/projects", json={"name": "Thesis"}).json()["id"]
    cid = client.post("/api/convos", json={"title": "Outline", "project_id": pid}).json()["id"]
    loose = client.post("/api/convos", json={"title": "Loose"}).json()["id"]
    c = client.patch(f"/api/convos/{loose}", json={"pinned": True}).json()
    assert c["pinned"] is True and c["project_id"] is None
    c = client.patch(f"/api/convos/{loose}", json={"move": True, "project_id": pid}).json()
    assert c["project_id"] == pid and c["project"] == "Thesis"
    assert {x["id"] for x in client.get(f"/api/projects/{pid}").json()["convos"]} == {cid, loose}
    # a project's chat isn't picked as "today's conversation" for the side panel
    assert coach.default_convo() is None
    client.patch(f"/api/convos/{loose}", json={"move": True, "project_id": 0})
    assert coach.convo(loose)["project_id"] is None
    client.delete(f"/api/projects/{pid}")
    assert coach.convo(cid) is None and coach.convo(loose) is not None and projects.get(pid) is None
