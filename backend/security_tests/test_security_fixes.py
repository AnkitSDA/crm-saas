import os, sys, tempfile, uuid
from pathlib import Path

tmp = tempfile.mkdtemp()
os.environ.setdefault("DATABASE_URL", "sqlite:///" + tmp + "/t.db")
os.environ.setdefault("JWT_SECRET", "test-secret-" * 4)
os.environ["META_WORKER"] = "0"
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi.testclient import TestClient
import database, main
from models import User, Lead, LeadActivity
from routers.auth import pwd

http = TestClient(main.app)


def admin():
    email = f"{uuid.uuid4().hex}@x.com"
    with database.SessionLocal() as db:
        db.add(User(email=email, password_hash=pwd.hash("password1"), role="super_admin"))
        db.commit()
    token = http.post("/auth/login", json={"email": email.upper(), "password": "password1"}).json()["token"]
    return {"Authorization": "Bearer " + token}


def client(h):
    email = f"C{uuid.uuid4().hex}@X.com"
    r = http.post("/admin/clients", headers=h, json={
        "business_name": "Y", "email": email, "password": "secret12", "monthly_rate": 5000}).json()
    token = http.post("/auth/login", json={"email": email, "password": "secret12"}).json()["token"]
    return r["id"], {"Authorization": "Bearer " + token}


def test_signup_closed():
    assert http.post("/auth/register", json={}).status_code == 404


def test_rate_mode_and_token_revocation():
    h = admin()
    tid, ch = client(h)
    url = f"/admin/clients/{tid}"
    assert http.get(url, headers=h).json()["monthly_rate"] == 5000
    http.patch(url, headers=h, json={"enabled_sources": "website"})
    assert http.get(url, headers=h).json()["enabled_sources"] == "website"
    assert http.patch(url, headers=h, json={"access_mode": "junk"}).status_code == 422
    assert http.get("/auth/me", headers=ch).status_code == 200
    http.post(url + "/reset-password", headers=h, json={})
    assert http.get("/auth/me", headers=ch).status_code == 401


def test_rate_limit():
    body = {"email": "nobody@x.com", "password": "wrong"}
    codes = [http.post("/auth/login", json=body).status_code for _ in range(11)]
    assert codes[-1] == 429


def test_cleanup_keeps_worked_lead_and_long_values_survive():
    h = admin()
    tid, ch = client(h)
    first = http.post("/leads/", headers=ch, json={"phone": "9123456789", "name": "a" * 900}).json()
    assert len(first["name"]) == 255
    http.patch("/leads/" + first["id"], headers=ch, json={"status": "won"})
    second = http.post("/leads/", headers=ch, json={"phone": "+91 9123456789", "email": "a@b.com"}).json()
    http.post(f"/leads/{second['id']}/activities", headers=ch, json={"note": "called"})
    assert http.post("/leads/cleanup/duplicates", headers=ch).json()["deleted"] == 1
    with database.SessionLocal() as db:
        kept = db.query(Lead).filter_by(tenant_id=tid).one()
        assert (kept.id, kept.status, kept.email) == (first["id"], "won", "a@b.com")
        assert db.query(LeadActivity).filter_by(lead_id=kept.id).count() == 1


def test_unsubscribe():
    h = admin()
    tid, ch = client(h)
    ids = [http.post("/leads/", headers=ch, json={"email": e}).json()["id"] for e in ("z@b.com", "Z@b.com")]
    count = lambda: http.get(f"/admin/campaigns/recipients?tenant_id={tid}", headers=h).json()["count"]
    assert count() == 1
    http.get("/unsubscribe?l=" + ids[0])
    assert count() == 1
    http.post("/unsubscribe?l=" + ids[0])
    assert count() == 0