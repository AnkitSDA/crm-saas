import hmac
import json
import logging
import os
import re
from datetime import datetime, timezone, timedelta
from fastapi import APIRouter, Request, Depends, HTTPException, Header
from fastapi.responses import PlainTextResponse
from fastapi.concurrency import run_in_threadpool
from sqlalchemy.orm import Session
from sqlalchemy.exc import IntegrityError
from pydantic import BaseModel, Field
from database import get_db, SessionLocal
from models import Lead, Tenant, IntakeForm, MetaDelivery, normalize_phone
from intake import source_for, mapped_lead, ATTRIBUTION
from routing import lock_client, insert_locked, intake_allowed
from meta_sync import valid_signature

router = APIRouter(prefix="/webhooks", tags=["webhooks"])
log = logging.getLogger(__name__)


def client_for(db, key):
    tenant_id = db.query(Tenant.id).filter_by(api_key=key).scalar() if key else None
    if not tenant_id:
        raise HTTPException(401, "Valid client key required")
    tenant = lock_client(db, tenant_id)
    if tenant.api_key != key:
        raise HTTPException(401, "Client key changed")
    intake_allowed(tenant)
    return tenant


def save(db, client, lead):
    row, created = insert_locked(db, client, lead)
    result = {"status": "received" if created else "duplicate", "lead_id": row.id, "merged_duplicates": 0}
    db.commit()
    return result


class Submission(BaseModel):
    fields: dict
    submission_id: str | None = Field(default=None, max_length=140)


@router.post("/forms/{form_id}")
def receive_dynamic(form_id: str, data: Submission, x_crm_key: str = Header(default=""),
                    db: Session = Depends(get_db)):
    client = client_for(db, x_crm_key)
    form = db.query(IntakeForm).filter_by(id=form_id, tenant_id=client.id, active=True, kind="website").first()
    if not form:
        raise HTTPException(404, "Form unavailable for this client")
    key = f"web:{form.id}:{data.submission_id}" if data.submission_id else None
    return save(db, client, mapped_lead(form, data.fields, key))


class FormLeadIn(BaseModel):
    api_key: str
    name: str | None = None
    phone: str | None = None
    email: str | None = None
    message: str | None = None
    notes: str | None = None
    utm_source: str | None = None
    utm_medium: str | None = None
    utm_campaign: str | None = None
    utm_term: str | None = None
    utm_content: str | None = None
    gclid: str | None = None
    fbclid: str | None = None
    landing_page: str | None = None
    referrer: str | None = None
    meta_lead_id: str | None = Field(default=None, pattern=r"^[0-9]{1,40}$")


@router.post("/form")
def receive_form(payload: FormLeadIn, db: Session = Depends(get_db)):
    # Backward-compatible flat payload for Apps Script and existing sites.
    client = client_for(db, payload.api_key)
    fields = payload.model_dump()
    key = "meta:" + payload.meta_lead_id if payload.meta_lead_id else None
    source = "meta_ads" if key else source_for(fields)
    phone = normalize_phone(payload.phone)
    # Keep the original status, owner and notes on legacy form retries.
    if phone and not key:
        recent = db.query(Lead).filter(Lead.tenant_id == client.id, Lead.intake_id.is_(None),
            Lead.source == source, Lead.created_at >= datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(hours=1))
        for old in recent:
            if normalize_phone(old.phone) == phone:
                return {"status": "duplicate", "lead_id": old.id, "merged_duplicates": 0}
    attr = {k: fields[k][:(500 if k in ("landing_page", "referrer") else 255)]
            for k in ATTRIBUTION if fields.get(k)}
    return save(db, client, Lead(name=payload.name, phone=payload.phone, email=payload.email,
            notes=payload.notes or payload.message, source=source, event_key=key, **attr))


@router.post("/google")
def receive_google_lead(data: dict, db: Session = Depends(get_db)):
    tenant = client_for(db, data.get("google_key"))
    if data.get("is_test"):
        return {"status": "ok", "test": True}
    fields = {c.get("column_id"): (c.get("string_value") or "").strip()
              for c in (data.get("user_column_data") or [])}
    external = str(data.get("lead_id") or "")
    if len(external) > 210:
        raise HTTPException(422, "Invalid Google lead ID")
    tag = f"google_lead_id: {external}"
    if external:
        old = db.query(Lead).filter(Lead.tenant_id == tenant.id, Lead.event_key.is_(None),
                Lead.source == "google_ads", Lead.notes.endswith(tag, autoescape=True)).first()
        if old:
            return {"status": "duplicate", "lead_id": old.id}
    name = fields.get("FULL_NAME") or " ".join(
        x for x in (fields.get("FIRST_NAME"), fields.get("LAST_NAME")) if x) or None
    known = {"FULL_NAME", "FIRST_NAME", "LAST_NAME", "EMAIL", "PHONE_NUMBER"}
    extra = [f"{k}: {v}" for k, v in fields.items() if k not in known and v]
    if external:
        extra.append(tag)
    return save(db, tenant, Lead(name=name, phone=fields.get("PHONE_NUMBER"),
        email=fields.get("EMAIL"), source="google_ads", notes="\n".join(extra) or None,
        utm_source="google", utm_medium="lead_form",
        utm_campaign=str(data.get("campaign_id") or "")[:255] or None,
        gclid=str(data.get("gcl_id") or "")[:255] or None,
        event_key="google:" + external if external else None))


@router.get("/meta")
def verify_meta_webhook(request: Request):
    query = request.query_params
    token = os.environ.get("META_VERIFY_TOKEN", "")
    if token and query.get("hub.mode") == "subscribe" and "hub.challenge" in query and hmac.compare_digest(
            query.get("hub.verify_token", "").encode(), token.encode()):
        return PlainTextResponse(query["hub.challenge"])
    raise HTTPException(403, "Verification failed")


def enqueue(data):
    accepted = ignored = 0
    with SessionLocal() as db:
        for entry in data.get("entry", []):
            for change in entry.get("changes", []):
                if change.get("field") != "leadgen":
                    continue
                value = change.get("value") or {}
                page = str(value.get("page_id") or entry.get("id") or "")
                form_key = str(value.get("form_id") or "")
                lead_id = str(value.get("leadgen_id") or "")
                if not all(re.fullmatch("[0-9]{1,40}", x) for x in (page, form_key, lead_id)):
                    ignored += 1
                    continue
                form = db.query(IntakeForm).filter_by(page_id=page, meta_form_id=form_key,
                                                     kind="meta", active=True).first()
                if not form:
                    log.warning("Unmapped or paused Meta form on Page %s, form %s", page, form_key)
                    ignored += 1
                    continue
                client = lock_client(db, form.tenant_id)
                try:
                    intake_allowed(client)
                except HTTPException:
                    ignored += 1
                    db.rollback()
                    continue
                if db.get(MetaDelivery, lead_id):
                    db.rollback()
                    continue
                db.add(MetaDelivery(id=lead_id, form_id=form.id, tenant_id=client.id,
                    ad_id=str(value.get("ad_id") or "")[:40] or None, next_try=datetime.now(timezone.utc).replace(tzinfo=None)))
                try:
                    db.commit()
                    accepted += 1
                except IntegrityError:
                    db.rollback()
                    if not db.get(MetaDelivery, lead_id):
                        raise
    return {"queued": accepted, "ignored": ignored}


@router.post("/meta")
async def receive_meta_lead(request: Request):
    body = await request.body()
    if not valid_signature(body, request.headers.get("x-hub-signature-256", "")):
        raise HTTPException(403, "Invalid Meta signature")
    try:
        data = json.loads(body)
        if not isinstance(data, dict) or data.get("object") != "page":
            raise ValueError
    except (ValueError, UnicodeError):
        raise HTTPException(400, "Invalid Page notification")
    return await run_in_threadpool(enqueue, data)
