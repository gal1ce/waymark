"""Network access for a tablet (app/lan.py): nothing opens without pairing, and pairing is one-off."""
import asyncio

import pytest
from fastapi.testclient import TestClient

from app import lan, main


@pytest.fixture
def lan_client(monkeypatch):
    """Requests as if they came in on the network listener (port 8733) from a tablet at 192.168.1.20."""
    monkeypatch.setattr(lan, "port", lambda: 8733)
    # TestClient's scope["server"] comes from base_url
    return TestClient(main.app, base_url="http://192.168.1.10:8733", headers={"x-ctu": "1"})


def test_unpaired_device_gets_only_the_page(lan_client):
    assert lan_client.get("/api/meta").status_code == 401
    assert lan_client.get("/api/meta").json()["pair"] is True
    r = lan_client.get("/api/lan/pair")
    assert r.status_code == 200 and r.json() == {"lan": True, "paired": False, "name": None}


def test_pairing_with_the_code(lan_client):
    p = lan.new_code()
    assert lan_client.post("/api/lan/pair", json={"code": "000000" if p["code"] != "000000" else "111111"}).status_code == 403
    r = lan_client.post("/api/lan/pair", json={"code": p["code"]}, headers={"user-agent": "Mozilla/5.0 (Linux; Android 14; SM-X210) Chrome/131.0"})
    assert r.status_code == 200 and lan.COOKIE in r.cookies
    assert lan_client.get("/api/meta").status_code == 200
    assert lan_client.get("/api/lan/pair").json()["paired"] is True
    # the code is spent
    assert lan.pairing() is None
    # settings that stay on the computer
    assert lan_client.get("/api/lan").status_code == 403
    assert lan_client.post("/api/update/apply").status_code == 403
    assert [d["name"] for d in lan.devices()][-1] == "SM-X210 · Chrome"


def test_wrong_codes_spend_the_code(lan_client):
    p = lan.new_code()
    wrong = "000000" if p["code"] != "000000" else "111111"
    for _ in range(lan.MAX_TRIES):
        lan_client.post("/api/lan/pair", json={"code": wrong})
    assert lan.pairing() is None
    assert lan_client.post("/api/lan/pair", json={"code": p["code"]}).status_code == 403


def test_pairing_link_and_removal(lan_client):
    p = lan.new_code()
    r = lan_client.get(f"/pair?s={p['secret']}", follow_redirects=False)
    assert r.status_code == 303 and lan.COOKIE in r.cookies
    assert lan_client.get("/api/meta").status_code == 200
    did = lan.devices()[-1]["id"]
    lan.remove_device(did)
    assert lan_client.get("/api/meta").status_code == 401


def test_names_that_could_be_rebound_are_refused(lan_client):
    assert lan_client.get("/api/meta", headers={"host": "evil.example:8733"}).status_code == 421


def test_local_listener_unchanged():
    c = TestClient(main.app, base_url="http://127.0.0.1:8723")
    assert c.get("/api/lan/pair").json()["lan"] is False
    assert c.get("/api/lan").json()["on"] is False
    assert c.get("/api/meta", headers={"host": "192.168.1.10:8723"}).status_code == 421


def test_device_names():
    assert lan.device_name("Mozilla/5.0 (Linux; Android 13; K) AppleWebKit/537.36 Chrome/131.0 Safari/537.36") == "Android tablet · Chrome"
    assert lan.device_name("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) Safari/604.1") == "iPad · Safari"


def test_listener_starts_and_stops(monkeypatch):
    async def go():
        monkeypatch.setattr(lan, "DEFAULT_PORT", 18733)
        st = await lan.set_on(main.app, True)
        assert st["running"] and st["pairing"]
        st = await lan.set_on(main.app, False)
        assert not st["running"]
    asyncio.run(go())
