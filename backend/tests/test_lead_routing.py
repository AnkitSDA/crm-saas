"""Run from backend with python -m unittest discover -s tests -v.
Uses a temporary SQLite file or an explicitly supplied disposable local PostgreSQL DB.
No calls to Meta, production or any other external service.
"""
import os
import tempfile
import unittest
import warnings
import hmac
import hashlib
import json
import uuid
from pathlib import Path
from unittest.mock import patch
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlparse

tmp = tempfile.TemporaryDirectory()
pg = os.getenv("CRM_TEST_POSTGRES")
if pg:
    parsed = urlparse(pg)
    if parsed.hostname not in ("127.0.0.1", "localhost") or parsed.path != "/crm_routing_test" or parsed.query:
        raise RuntimeError("Only an empty local crm_routing_test database may be used")
os.environ.update(DATABASE_URL=pg or "sqlite:///" + tmp.name + "/crm.db",
                  JWT_SECRET=uuid.uuid4().hex, META_APP_SECRET="test-signing-secret",
                  META_VERIFY_TOKEN="test-verification", META_PAGE_TOKEN_100="test-page-token",
                  META_WORKER="0", TENANT_DOMAINS="", AGENCY_HOSTS="")
from database import SessionLocal, engine
from sqlalchemy import inspect, text
if inspect(engine).get_table_names():
    raise RuntimeError("Create an empty test database")
if pg:
    # Minimal existing CRM schema, then the additive migration twice.
    with engine.begin() as c:
        c.exec_driver_sql("""
        CREATE TABLE tenants(id varchar(36) primary key, name varchar(255), slug varchar(100),
          api_key varchar(80) unique, plan varchar(50), is_active boolean, created_at timestamp default now());
        CREATE TABLE leads(id varchar(36) primary key, tenant_id varchar(36), name varchar(255),
          phone varchar(50), email varchar(255), source varchar(100), status varchar(50), notes text,
          follow_up_at timestamp, deal_value float, utm_source varchar(255), utm_medium varchar(255),
          utm_campaign varchar(255), utm_term varchar(255), utm_content varchar(255), gclid varchar(255),
          fbclid varchar(255), landing_page varchar(500), referrer varchar(500),
          created_at timestamp default now(), updated_at timestamp default now());
        INSERT INTO tenants(id, name, is_active) VALUES ('legacy','Example',false);
        INSERT INTO leads(id, tenant_id, name) VALUES ('old','legacy','Keep me');
        """)
    sql = (Path(__file__).resolve().parents[2] / "migrations" / "004_intake_routing.sql").read_text()
    for _ in range(2):
        with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as c:
            c.exec_driver_sql(sql)
    with engine.connect() as c:
        assert c.scalar(text("SELECT name FROM leads WHERE id='old'")) == "Keep me"
        assert c.scalar(text("SELECT access_mode FROM tenants WHERE id='legacy'")) == "block_all"
from main import app
if pg:
    raw = engine.raw_connection()
    raw.driver_connection.autocommit = True
    raw.cursor().execute((Path(__file__).resolve().parents[2] / "migrations" / "005_security_fixes.sql").read_text(encoding="utf-8"))
    raw.driver_connection.autocommit = False
    raw.close()
from fastapi.testclient import TestClient
from routers.auth import make_token
from models import User, Tenant, Lead, MetaDelivery
from meta_sync import process_one

warnings.filterwarnings("ignore", category=DeprecationWarning)
http = TestClient(app)

# unittest runs these in reverse order so Windows can delete crm.db safely.
unittest.addModuleCleanup(tmp.cleanup)
unittest.addModuleCleanup(engine.dispose)
unittest.addModuleCleanup(http.close)


def auth(u):
    return {"Authorization": "Bearer " + make_token(u)}


def new_client(count=2):
    with SessionLocal() as db:
        t = Tenant(name="Sample", slug=str(uuid.uuid4()))
        db.add(t)
        db.flush()
        people = []
        for n in range(count + 1):
            u = User(tenant_id=t.id, email=str(uuid.uuid4()) + "@example.org", full_name="Example " + str(n),
                     role="tenant_admin" if n == 0 else "member", password_hash="test-only")
            db.add(u)
            db.flush()
            people.append((u.id, auth(u)))
        result = t.id, t.api_key, people
        db.commit()
        return result


def agency():
    with SessionLocal() as db:
        u = User(role="super_admin", email=str(uuid.uuid4()) + "@example.org", password_hash="test-only")
        db.add(u)
        db.flush()
        h = auth(u)
        db.commit()
        return h


def send_event(values, signed=True):
    data = {"object": "page", "entry": [{"id": "100", "changes": [
        {"field": "leadgen", "value": dict(page_id="100", form_id=form, leadgen_id=lead)}
        for form, lead in values]}]}
    raw = json.dumps(data).encode()
    sig = hmac.new(b"test-signing-secret", raw, hashlib.sha256).hexdigest()
    return http.post("/webhooks/meta", content=raw, headers={"X-Hub-Signature-256": "sha256=" + sig if signed else "invalid"})


class CRM(unittest.TestCase):
    def setUp(self):
        self.t, self.key, self.people = new_client()
        self.admin, self.a, self.b = [row[1] for row in self.people]
        self.super = agency()
        self.forms = f"/admin/clients/{self.t}/forms"

    def add_form(self, **values):
        r = http.post(self.forms, headers=self.super, json=values)
        self.assertEqual(r.status_code, 200, r.text)
        return r.json()["id"]

    def submit(self, form, i, key=None):
        return http.post(f"/webhooks/forms/{form}", headers={"X-CRM-Key": key or self.key},
                         json={"submission_id": str(i), "fields": {"buyer": "Lead " + str(i),
                               "contact-code": str(9000000000 + i), "Product": ["Steel", "Iron"],
                               "utm_campaign": "Test", "location": "Delhi"}})

    def test_30_leads_rotation_and_private_views(self):
        form = self.add_form(kind="website", label="RFQ", field_map={"name": "buyer", "phone": "contact-code"})
        if pg:
            with ThreadPoolExecutor(max_workers=10) as pool:
                results = list(pool.map(lambda n: self.submit(form, n), range(30)))
        else:
            results = [self.submit(form, i) for i in range(30)]
        self.assertTrue(all(r.status_code == 200 for r in results))
        self.assertEqual(self.submit(form, 0).json()["status"], "duplicate")
        a,b,both = [http.get("/leads/", headers=h).json() for h in (self.a, self.b, self.admin)]
        self.assertEqual([x["total"] for x in (a,b,both)], [15,15,30])
        self.assertFalse({x["id"] for x in a["items"]} & {x["id"] for x in b["items"]})
        self.assertEqual(a["items"][0]["answers"]["Product"], "Steel, Iron")
        for h in (self.a, self.b):
            self.assertEqual(http.get("/leads/stats/status", headers=h).json()["new"], 15)
            self.assertEqual(sum(x["count"] for x in http.get("/leads/stats/daily", headers=h).json()), 15)
            self.assertEqual(http.get("/leads/stats/campaigns", headers=h).json()[0]["total"], 15)
            self.assertEqual(http.get("/leads/stats/sources", headers=h).json()[0]["count"], 15)
            self.assertEqual(http.get("/leads/team", headers=h).status_code, 403)
            self.assertEqual(http.get("/leads/spends", headers=h).status_code, 403)
        victim = "/leads/" + b["items"][0]["id"]
        self.assertEqual(http.post(victim + "/activities", headers=self.b, json={"note": "private"}).status_code, 200)
        self.assertEqual(http.patch(victim, headers=self.b, json={"follow_up_at": "2027-01-01T12:00:00"}).status_code, 200)
        self.assertEqual(http.get("/leads/reminders/list", headers=self.a).json()["count"], 0)
        self.assertEqual(http.get("/leads/reminders/list", headers=self.b).json()["count"], 1)
        for method,path,body in [("GET",victim,None),("GET",victim+"/activities",None),
                                  ("PATCH",victim,{"notes":"change"}),("POST",victim+"/activities",{"note":"other"})]:
            self.assertEqual(http.request(method,path,headers=self.a,json=body).status_code,404)
        self.assertEqual(http.patch(victim, headers=self.b, json={"assigned_to":None}).status_code,403)
        self.assertEqual(http.patch(victim, headers=self.b, json={"deal_value":100}).status_code,403)
        self.assertEqual(http.get("/leads/",headers=self.a,params={"owner":self.people[2][0]}).json()["total"],0)
        self.assertEqual(http.patch(victim,headers=self.admin,json={"assigned_to":self.people[1][0]}).status_code,200)
        self.assertEqual(http.get(victim,headers=self.b).status_code,404)
        self.assertEqual(http.get(victim,headers=self.a).status_code,200)
        self.assertEqual(http.get("/leads/team", headers=self.admin).status_code,200)

    def test_two_forms_and_other_client(self):
        f = self.add_form(kind="website", label="A", field_map={"phone": "contact-code"})
        g = self.add_form(kind="website", label="B", field_map={"name": "buyer"})
        _, key, people = new_client()
        self.assertEqual(self.submit(f, 4, key).status_code,404)
        self.assertEqual(http.get(self.forms,headers=self.admin).status_code,403)
        self.assertEqual(http.get(self.forms,headers=self.a).status_code,403)
        for route in (f,g):
            self.assertEqual(self.submit(route,4).json()["status"],"received")
        self.assertEqual(http.get("/leads/",headers=self.admin,params={"intake_id":g}).json()["total"],1)
        self.assertEqual(len(http.get("/leads/forms",headers=self.a).json()),1)
        self.assertEqual(len(http.get("/leads/forms",headers=self.admin).json()),2)
        own = http.get("/leads/",headers=self.admin).json()["items"][0]["id"]
        self.assertEqual(http.patch("/leads/"+own,headers=self.admin,json={"assigned_to":people[1][0]}).status_code,422)
        self.assertEqual(http.get("/leads/"+own,headers=people[0][1]).status_code,404)
        self.assertEqual(http.put(self.forms+"/"+f,headers=self.super,json={"active":False,"label":"A"}).status_code,200)
        self.assertEqual(self.submit(f,5).status_code,404)

    def test_manual_google_apps_script_and_removal(self):
        payload={"google_key": self.key,"lead_id":"123","user_column_data":[{"column_id":"FULL_NAME","string_value":"G"}]}
        self.assertEqual(http.post("/webhooks/google",json=payload).json()["status"],"received")
        self.assertEqual(http.post("/webhooks/google",json=payload).json()["status"],"duplicate")
        self.assertEqual(http.post("/webhooks/form",json={"name":"Legacy","api_key":self.key,"utm_source":"facebook"}).status_code,200)
        self.assertEqual(http.post("/leads/",headers=self.admin,json={"name":"Manual"}).status_code,200)
        self.assertEqual(http.post("/leads/",headers=self.b,json={"name":"Manual 2"}).status_code,200)
        self.assertEqual([http.get("/leads/",headers=h).json()["total"] for h in (self.a,self.b)],[2,2])
        self.assertEqual(http.delete("/leads/team/"+self.people[1][0],headers=self.admin).status_code,200)
        self.assertEqual(http.get("/leads/",headers=self.a).status_code,401)
        self.assertEqual(http.post("/leads/distribute",headers=self.admin).json()["assigned"],2)
        self.assertEqual(http.get("/leads/",headers=self.b).json()["total"],4)

    def test_no_staff_legacy_open_only(self):
        _,_,people = new_client(0)
        h = people[0][1]
        lead = http.post("/leads/",headers=h,json={"name":"Unassigned"}).json()
        self.assertIsNone(lead["assigned_to"])
        self.assertEqual(http.post("/leads/distribute",headers=h).status_code,409)
        http.patch("/leads/"+lead["id"],headers=h,json={"status":"won"})
        http.post("/leads/",headers=h,json={"name":"Open"})
        self.assertEqual(http.post("/leads/team",headers=h,json={"full_name":"Staff","password":"fake-pass-55","email":"test@example.org"}).status_code,200)
        self.assertEqual(http.post("/leads/distribute",headers=h).json()["assigned"],1)
        self.assertEqual(http.post("/leads/distribute",headers=h).json()["assigned"],0)

    def test_mixed_sources_and_replays(self):
        web=self.add_form(kind="website",label="Contact",field_map={"name":"buyer"})
        self.add_form(kind="meta",label="Facebook",page_id="100",meta_form_id="211")
        for i in range(6):
            self.assertEqual(self.submit(web,i).status_code,200)
            self.assertEqual(http.post("/webhooks/google",json={"google_key":self.key,"lead_id":str(i)}).status_code,200)
            self.assertEqual(http.post("/webhooks/form",json={"api_key":self.key,"name":f"Sheet {i}",
                "meta_lead_id":str(4000+i)}).status_code,200)
            self.assertEqual(http.post("/leads/",headers=self.admin,json={"name":f"Manual {i}"}).status_code,200)
            self.assertEqual(send_event([("211",str(3000+i))]).json()["queued"],1)
            with patch("meta_sync.graph",return_value={"id":str(3000+i),"form_id":"211",
                    "field_data":[{"name":"full_name","values":["Sample"]}]}):
                self.assertTrue(process_one())
        self.assertEqual([http.get("/leads/",headers=h).json()["total"] for h in (self.a,self.b,self.admin)],[15,15,30])
        if pg:
            with ThreadPoolExecutor(max_workers=8) as pool:
                result=list(pool.map(lambda n: self.submit(web,90).json()["status"], range(8)))
            self.assertEqual(result.count("received"),1)
            self.assertEqual(result.count("duplicate"),7)
            self.assertEqual(self.submit(web,91).status_code,200)
            self.assertEqual([http.get("/leads/",headers=h).json()["total"] for h in (self.a,self.b)],[16,16])

    def test_meta_signed_batch_retries_and_cutover(self):
        mapping=dict(kind="meta",label="Instant",page_id="100",meta_form_id="200",field_map={"phone":"contact_number"})
        form=self.add_form(**mapping)
        self.assertEqual(http.post(self.forms,headers=self.super,json=mapping).status_code,409)
        challenge=http.get("/webhooks/meta",params={"hub.mode":"subscribe","hub.verify_token":"test-verification","hub.challenge":"00123"})
        self.assertEqual(challenge.text,"00123")
        self.assertEqual(send_event([("200","1000")],False).status_code,403)
        self.assertEqual(send_event([("200","1000"),("200","1001"),("201","1002")]).json(),{"queued":2,"ignored":1})
        self.assertEqual(send_event([("200","1000")]).json()["queued"],0)
        http.post("/webhooks/form",json={"api_key":self.key,"name":"Earlier", "meta_lead_id":"1001"})
        def fake(page,path,**kw):
            if path == "me":
                return {"id":page}
            if path.endswith("/subscribed_apps"):
                self.assertEqual(kw["post"],{"subscribed_fields":"leadgen"})
                return {"success":True}
            return {"id":path, "form_id":"200", "field_data":[{"name":"contact_number","values":["99999"]},
                {"name":"full_name","values":["Test"]},{"name":"budget","values":["5 lakh"]}]}
        with patch("meta_sync.graph",side_effect=fake):
            self.assertEqual(http.post(self.forms+"/"+form+"/subscribe",headers=self.super).status_code,200)
            self.assertTrue(process_one())
            self.assertTrue(process_one())
            self.assertFalse(process_one())
        saved=http.get("/leads/",headers=self.admin).json()
        self.assertEqual(saved["total"],2)
        self.assertEqual(len({l["assigned_to"] for l in saved["items"]}),2)
        self.assertTrue(all(l["answers"]["budget"]=="5 lakh" and l["form_label"]=="Instant" for l in saved["items"]))
        self.assertEqual(http.post("/webhooks/form",json={"api_key":self.key,"name":"Later","meta_lead_id":"1000"}).json()["status"], "duplicate")
        send_event([("200","1010")])
        with patch("meta_sync.graph",return_value={"id":"1010","form_id":"999"}):
            self.assertTrue(process_one())
        with SessionLocal() as db:
            job=db.get(MetaDelivery,"1010")
            self.assertEqual(job.state,"queued")
            self.assertEqual(job.attempts,1)
            job.state="failed"
            db.commit()
        self.assertEqual(http.post(self.forms+"/"+form+"/retry", headers=self.super).json()["queued"],1)
        with patch("meta_sync.graph",side_effect=fake):
            self.assertTrue(process_one())
        self.assertEqual(http.get("/leads/",headers=self.admin).json()["total"],3)


if __name__ == "__main__":
    unittest.main()
