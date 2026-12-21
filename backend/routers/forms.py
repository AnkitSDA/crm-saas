from datetime import datetime, timezone
from typing import Literal
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from database import get_db
from deps import require_super_admin
from intake import ALIASES
from models import IntakeForm, MetaDelivery, Lead
from routing import lock_client
from meta_sync import token_for, subscribe, MetaError

router = APIRouter(prefix="/admin/clients/{tenant_id}/forms", tags=["forms"],
                   dependencies=[Depends(require_super_admin)])


class Settings(BaseModel):
    label: str = Field(min_length=1, max_length=120)
    field_map: dict[str, str] = Field(default_factory=dict)
    active: bool = True

    @field_validator("label")
    @classmethod
    def label_text(cls, value):
        if not value.strip():
            raise ValueError("Enter a form name")
        return value.strip()

    @field_validator("field_map")
    @classmethod
    def check_mapping(cls, value):
        if set(value) - set(ALIASES) or any(len(v) > 250 for v in value.values()):
            raise ValueError("Invalid field mapping")
        return {key: val.strip() for key, val in value.items() if val.strip()}


class NewForm(Settings):
    kind: Literal["website", "meta"]
    page_id: str | None = Field(default=None, pattern=r"^[0-9]{1,40}$")
    meta_form_id: str | None = Field(default=None, pattern=r"^[0-9]{1,40}$")


def find_form(db, tenant_id, form_id):
    form = db.query(IntakeForm).filter_by(tenant_id=tenant_id, id=form_id).first()
    if not form:
        raise HTTPException(404, "Form not found")
    return form


@router.get("")
def form_list(tenant_id: str, db: Session = Depends(get_db)):
    rows = db.query(IntakeForm).filter_by(tenant_id=tenant_id).order_by(IntakeForm.created_at).all()
    counts = dict(db.query(Lead.intake_id, func.count(Lead.id)).filter_by(tenant_id=tenant_id)
                  .group_by(Lead.intake_id).all())
    states = {}
    for key, state, count, error in db.query(MetaDelivery.form_id, MetaDelivery.state,
          func.count(MetaDelivery.id), func.max(MetaDelivery.error)).filter_by(tenant_id=tenant_id).filter(
          MetaDelivery.state != "done").group_by(MetaDelivery.form_id, MetaDelivery.state):
        info = states.setdefault(key, {"pending": 0, "failed": 0, "error": None})
        info["failed" if state == "failed" else "pending"] += count
        if error:
            info["error"] = error
    return [dict(id=f.id, label=f.label, kind=f.kind, page_id=f.page_id, meta_form_id=f.meta_form_id,
                 active=f.active, field_map=f.field_map, leads=counts.get(f.id, 0),
                 token_set=bool(f.page_id and token_for(f.page_id)), **states.get(f.id, {})) for f in rows]


@router.post("")
def create(tenant_id: str, data: NewForm, db: Session = Depends(get_db)):
    lock_client(db, tenant_id)
    if data.kind == "meta" and not (data.page_id and data.meta_form_id):
        raise HTTPException(422, "Enter both the Page ID and Instant Form ID")
    if data.kind == "website" and (data.page_id or data.meta_form_id):
        raise HTTPException(422, "Website forms do not use Meta IDs")
    form = IntakeForm(tenant_id=tenant_id, **data.model_dump())
    db.add(form)
    try:
        db.flush()
        key = form.id
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "This Meta Page and form pair is already linked")
    return {"id": key}


@router.put("/{form_id}")
def edit(tenant_id: str, form_id: str, data: Settings, db: Session = Depends(get_db)):
    lock_client(db, tenant_id)
    form = find_form(db, tenant_id, form_id)
    form.label, form.field_map, form.active = data.label, data.field_map, data.active
    db.commit()
    return {"ok": True}


@router.post("/{form_id}/subscribe")
def connect(tenant_id: str, form_id: str, db: Session = Depends(get_db)):
    form = find_form(db, tenant_id, form_id)
    if form.kind != "meta" or not form.active:
        raise HTTPException(409, "Enable a Meta form first")
    page = form.page_id
    db.rollback()
    try:
        subscribe(page)
    except MetaError as exc:
        raise HTTPException(502, str(exc))
    return {"ok": True}


@router.post("/{form_id}/retry")
def retry(tenant_id: str, form_id: str, db: Session = Depends(get_db)):
    form = find_form(db, tenant_id, form_id)
    if form.kind != "meta" or not form.active:
        raise HTTPException(409, "Enable a Meta form first")
    count = db.query(MetaDelivery).filter_by(tenant_id=tenant_id, form_id=form_id, state="failed").update(
        {"state": "queued", "attempts": 0, "error": None, "next_try": datetime.now(timezone.utc).replace(tzinfo=None)})
    db.commit()
    return {"queued": count}
