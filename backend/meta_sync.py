"""Fetch signed Meta notifications from a durable PostgreSQL queue."""
import hashlib
import hmac
import logging
import os
import re
from datetime import datetime, timezone, timedelta
import httpx
from fastapi import HTTPException
from database import SessionLocal
from models import IntakeForm, MetaDelivery
from routing import insert_locked, lock_client
from intake import mapped_lead

log = logging.getLogger(__name__)


class MetaError(Exception):
    """Safe to show in the agency panel. Never include the token or raw response."""


def token_for(page):
    return os.environ.get(f"META_PAGE_TOKEN_{page}", "").strip()


def valid_signature(body, header):
    secret = os.getenv("META_APP_SECRET", "")
    if not secret or not re.fullmatch(r"sha256=[0-9a-f]{64}", header):
        return False
    digest = hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    return hmac.compare_digest("sha256=" + digest, header)


def graph(page, path, *, params=None, post=None):
    version = os.getenv("META_GRAPH_VERSION", "v27.0")
    token = token_for(page)
    if not re.fullmatch(r"v[0-9]+\.[0-9]+", version) or not token:
        raise MetaError("Check the Graph version and Page token on the server")
    headers = {"Authorization": "Bearer " + token}
    try:
        result = httpx.request("POST" if post is not None else "GET",
            f"https://graph.facebook.com/{version}/{path}", headers=headers, params=params,
            data=post, timeout=12, follow_redirects=False)
        data = result.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise MetaError("Could not reach Meta or read its response") from exc
    if not isinstance(data, dict) or not result.is_success or data.get("error"):
        error = data.get("error") if isinstance(data, dict) else {}
        code = error.get("code") if isinstance(error, dict) else None
        raise MetaError(f"Meta HTTP {result.status_code}, code {code if isinstance(code, int) else 'unknown'}. Check Page access and permissions")
    return data


def subscribe(page):
    info = graph(page, "me", params={"fields": "id"})
    if str(info.get("id")) != page:
        raise MetaError("The configured Page token belongs to a different Page")
    result = graph(page, page + "/subscribed_apps", post={"subscribed_fields": "leadgen"})
    if str(result.get("success")).lower() != "true":
        raise MetaError("Page subscription was not confirmed")


def fetch_answers(page, form_id, lead_id):
    raw = graph(page, lead_id, params={"fields": "id,form_id,field_data"})
    if str(raw.get("id")) != lead_id or str(raw.get("form_id")) != form_id:
        raise MetaError("Meta returned a different lead or form")
    if not isinstance(raw.get("field_data"), list):
        raise MetaError("Lead data unavailable. Check leads access")
    return {item["name"]: item.get("values") for item in raw["field_data"]
            if isinstance(item, dict) and isinstance(item.get("name"), str)}


def process_one():
    # Lease the job, then release the database connection before network I/O.
    with SessionLocal() as db:
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        job = (db.query(MetaDelivery).filter(MetaDelivery.state.in_(["queued", "working"]),
               MetaDelivery.next_try <= now).order_by(MetaDelivery.next_try, MetaDelivery.id)
               .with_for_update(skip_locked=True).first())
        if not job:
            return False
        form = db.get(IntakeForm, job.form_id)
        if not form or form.tenant_id != job.tenant_id or not form.active:
            job.state, job.error = "failed", "Mapping unavailable or paused"
            db.commit()
            return True
        lead_id, tenant_id, page, form_key = job.id, job.tenant_id, form.page_id, form.meta_form_id
        job.state, job.next_try = "working", now + timedelta(minutes=2)
        job.attempts += 1
        attempt = job.attempts
        db.commit()
    try:
        answers = fetch_answers(page, form_key, lead_id)
        with SessionLocal() as db:
            client = lock_client(db, tenant_id)
            job = db.query(MetaDelivery).filter_by(id=lead_id).with_for_update().first()
            if not job or job.state != "working" or job.attempts != attempt or job.tenant_id != client.id:
                return True
            form = db.get(IntakeForm, job.form_id)
            if not form or not form.active or form.tenant_id != client.id or (
                    form.page_id, form.meta_form_id) != (page, form_key):
                raise MetaError("Mapping unavailable or paused")
            lead = mapped_lead(form, answers, "meta:" + lead_id, job.ad_id)
            existing, created = insert_locked(db, client, lead)
            # A matching Apps Script delivery might have arrived first.
            if not created and existing.intake_id is None:
                existing.intake_id, existing.form_label, existing.answers = form.id, form.label, lead.answers
            job.state, job.error = "done", None
            db.commit()
    except Exception as exc:
        error = "Import failed. Check server configuration"
        if isinstance(exc, MetaError):
            error = str(exc)
        elif isinstance(exc, HTTPException):
            error = str(exc.detail)
        else:
            log.warning("Meta import failure (%s)", type(exc).__name__)
        with SessionLocal() as db:
            job = db.query(MetaDelivery).filter_by(id=lead_id).with_for_update().first()
            if job and job.state == "working" and job.attempts == attempt:
                job.state = "failed" if attempt >= 7 else "queued"
                job.error = error[:160]
                job.next_try = datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(seconds=min(900, 10 * 2**(attempt-1)))
                db.commit()
    return True


def worker(stop):
    while not stop.is_set():
        try:
            if process_one():
                continue
        except Exception as exc:
            log.error("Meta queue unavailable (%s)", type(exc).__name__)
        stop.wait(3)
