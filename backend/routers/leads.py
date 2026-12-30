import json
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy.orm import Session
from sqlalchemy import func, or_, case, inspect as sa_inspect
from passlib.context import CryptContext
from pydantic import BaseModel
from typing import Optional
from datetime import datetime, timedelta, timezone
from database import get_db
from models import Tenant, Lead, LeadActivity, AdSpend, User, normalize_phone
from deps import get_current_tenant, get_current_user, require_tenant_admin
from routing import (lock_client, route_owner, staff_ids, visible_leads,
                     own_lead, insert_locked, SOURCE_POOLS)
import uuid

router = APIRouter(prefix="/leads", tags=["leads"])

# Column names of Lead, read once. Used to build lead lists as plain dicts,
# which is much faster than FastAPI's generic ORM-object encoder.
_LEAD_ATTRS = [a.key for a in sa_inspect(Lead).mapper.column_attrs]


def _json_default(o):
    if hasattr(o, "isoformat"):
        return o.isoformat()
    return str(o)
pwd = CryptContext(schemes=["bcrypt"])


class LeadCreate(BaseModel):
    name:   Optional[str] = None
    phone:  Optional[str] = None
    email:  Optional[str] = None
    source: Optional[str] = "manual"
    notes:  Optional[str] = None


class LeadUpdate(BaseModel):
    status:       Optional[str] = None
    notes:        Optional[str] = None
    assigned_to:  Optional[str] = None
    follow_up_at: Optional[datetime] = None
    deal_value:   Optional[float] = None


class ActivityCreate(BaseModel):
    note:          str
    activity_type: Optional[str] = "note"
    created_by:    Optional[str] = None   # ignored — server sets it from the logged-in user


class SpendIn(BaseModel):
    month:  str
    source: str
    amount: float


class TeamMemberCreate(BaseModel):
    full_name: str
    email:     str
    password:  str


class Filters:
    def __init__(self, source: str | None = None, search: str | None = None,
                 campaign: str | None = None, days: int | None = Query(None, ge=1, le=3650),
                 start: datetime | None = None, end: datetime | None = None,
                 intake_id: str | None = None, owner: str | None = None):
        self.source, self.search, self.campaign = source, search, campaign
        def utc(dt):
            return dt.astimezone(timezone.utc).replace(tzinfo=None) if dt and dt.tzinfo else dt
        self.days, self.start, self.end = days, utc(start), utc(end)
        self.intake_id, self.owner = intake_id, owner

    def apply(self, db, user):
        q = visible_leads(db, user)
        if self.source:
            q = q.filter(Lead.source == self.source)
        if self.campaign:
            q = q.filter(Lead.utm_campaign == self.campaign)
        if self.intake_id:
            q = q.filter(Lead.intake_id == self.intake_id)
        if self.owner:
            q = q.filter(Lead.assigned_to.is_(None) if self.owner == "none" else Lead.assigned_to == self.owner)
        if self.days:
            q = q.filter(Lead.created_at >= datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=self.days))
        if self.start:
            q = q.filter(Lead.created_at >= self.start)
        if self.end:
            q = q.filter(Lead.created_at < self.end)
        if self.search:
            like = f"%{self.search}%"
            q = q.filter(or_(Lead.name.ilike(like), Lead.phone.ilike(like), Lead.email.ilike(like)))
        return q


@router.get("/")
def get_leads(user: User = Depends(get_current_user), db: Session = Depends(get_db),
              filters: Filters = Depends(), status: str | None = None,
              limit: int = Query(100, ge=1, le=5000), offset: int = Query(0, ge=0)):
    q = filters.apply(db, user)
    if status:
        q = q.filter(Lead.status == status)
    total = q.count()
    rows = q.order_by(Lead.created_at.desc(), Lead.id).offset(offset).limit(limit).all()
    items = [{k: getattr(l, k) for k in _LEAD_ATTRS} for l in rows]
    for item in items:
        for field in ("created_at", "updated_at"):
            stamp = item.get(field)
            if stamp and stamp.tzinfo is None:
                item[field] = stamp.replace(tzinfo=timezone.utc)
    return Response(content=json.dumps({"total": total, "items": items}, default=_json_default),
                    media_type="application/json", headers={"Cache-Control": "no-store"})


@router.get("/forms")
def form_options(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    forms = (visible_leads(db, user).filter(Lead.intake_id.isnot(None))
             .with_entities(Lead.intake_id, func.max(Lead.form_label)).group_by(Lead.intake_id).all())
    return [{"id": k, "label": v} for k, v in forms]


@router.post("/")
def create_lead(data: LeadCreate, user: User = Depends(get_current_user),
                tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db)):
    client = lock_client(db, tenant_id)
    lead, _ = insert_locked(db, client, Lead(name=data.name, phone=data.phone, email=data.email,
                                            source="manual", notes=data.notes, status="new"), actor=user)
    if user.role == "member" and lead.assigned_to != user.id:
        result = {"routed": True}
    else:
        result = {k: getattr(lead, k) for k in _LEAD_ATTRS}
    db.commit()
    return result


@router.get("/stats/sources")
def source_breakdown(user: User = Depends(get_current_user), db: Session = Depends(get_db),
                     filters: Filters = Depends()):
    rows = (filters.apply(db, user).with_entities(Lead.source, func.count(Lead.id))
            .group_by(Lead.source).order_by(func.count(Lead.id).desc()).all())
    return [{"source": s or "unknown", "count": c} for s, c in rows]


@router.get("/stats/status")
def status_breakdown(user: User = Depends(get_current_user), db: Session = Depends(get_db),
                     filters: Filters = Depends()):
    rows = (filters.apply(db, user).with_entities(Lead.status, func.count(Lead.id))
            .group_by(Lead.status).all())
    return {s or "unknown": n for s, n in rows}


@router.get("/stats/campaigns")
def campaign_breakdown(user: User = Depends(get_current_user), db: Session = Depends(get_db),
                       days: int = Query(30, ge=1, le=365)):
    rows = (visible_leads(db, user).with_entities(Lead.utm_campaign, func.count(Lead.id),
                     func.sum(case((Lead.status == "won", 1), else_=0)))
            .filter(Lead.created_at >= datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=days), Lead.utm_campaign.isnot(None))
            .group_by(Lead.utm_campaign).order_by(func.count(Lead.id).desc()).all())
    return [{"campaign": c, "total": int(t or 0), "won": int(w or 0)} for c, t, w in rows]


@router.get("/stats/daily")
def daily_counts(user: User = Depends(get_current_user), db: Session = Depends(get_db),
                 days: int = Query(14, ge=1, le=90)):
    rows = (visible_leads(db, user).with_entities(func.date(Lead.created_at).label("d"), func.count(Lead.id))
            .filter(Lead.created_at >= datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=days))
            .group_by("d").order_by("d").all())
    return [{"date": str(d), "count": c} for d, c in rows]


class DeleteAllRequest(BaseModel):
    confirm: str
    include_spends: bool = False


@router.post("/delete-all")
def delete_all_leads(data: DeleteAllRequest, admin: User = Depends(require_tenant_admin), tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db)):
    """Permanently delete every lead (and its notes) of the logged-in client.
    Admin only, scoped to the caller's own tenant, and requires the word DELETE as confirmation."""
    if data.confirm != "DELETE":
        raise HTTPException(status_code=400, detail="Type DELETE to confirm")
    activities = db.query(LeadActivity).filter(LeadActivity.tenant_id == tenant_id).delete(synchronize_session=False)
    leads = db.query(Lead).filter(Lead.tenant_id == tenant_id).delete(synchronize_session=False)
    spends = 0
    if data.include_spends:
        spends = db.query(AdSpend).filter(AdSpend.tenant_id == tenant_id).delete(synchronize_session=False)
    db.commit()
    return {"deleted_leads": leads, "deleted_activities": activities, "deleted_spends": spends}

@router.post("/cleanup/duplicates")
def cleanup_duplicates(admin: User = Depends(require_tenant_admin), tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db)):
    lock_client(db, tenant_id)
    leads = (db.query(Lead).filter(Lead.tenant_id == tenant_id, Lead.phone.isnot(None))
             .order_by(Lead.created_at, Lead.id).all())
    groups: dict[str, list] = {}
    for lead in leads:
        raw = lead.phone.strip()
        # Keep the country code of non-Indian numbers, so they are not merged by their last 10 digits
        if raw.startswith("+") and not raw.startswith("+91"):
            n = "+" + "".join(c for c in raw if c.isdigit())
        else:
            n = normalize_phone(raw)
        if n:
            groups.setdefault(n, []).append(lead)

    def worked(l):
        return (l.status == "won", l.deal_value is not None, l.status not in (None, "new"), l.follow_up_at is not None)

    deleted = 0
    for rows in groups.values():
        keep = max(rows, key=worked)  # ties: the oldest
        for other in rows:
            if other is keep:
                continue
            for field in _LEAD_ATTRS:
                if field not in ("id", "tenant_id", "created_at", "updated_at", "event_key", "unsubscribed", "notes"):
                    if getattr(keep, field) in (None, "") and getattr(other, field) not in (None, ""):
                        setattr(keep, field, getattr(other, field))
            if other.notes and other.notes not in (keep.notes or ""):
                keep.notes = "\n".join(x for x in (keep.notes, other.notes) if x)
            keep.unsubscribed = bool(keep.unsubscribed or other.unsubscribed)
            db.query(LeadActivity).filter_by(tenant_id=tenant_id, lead_id=other.id).update(
                {LeadActivity.lead_id: keep.id}, synchronize_session=False)
            db.delete(other)
            deleted += 1
    db.commit()
    return {"deleted": deleted, "kept": len(groups)}


# ---- Team management (tenant_admin only) ----
class RoutingSettings(BaseModel):
    enabled: bool
    version: int
    web: list[str]
    meta: list[str]


def _public_rules(client, staff):
    rules = client.lead_routing or {}
    return {
        "enabled": bool(rules.get("enabled")),
        "version": rules.get("version", 0),
        "web": [uid for uid in staff if uid in rules.get("web", [])],
        "meta": [uid for uid in staff if uid in rules.get("meta", [])],
    }


@router.get("/team/routing")
def get_routing(response: Response, admin: User = Depends(require_tenant_admin),
                tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    client = db.get(Tenant, tenant_id)
    if client is None:
        raise HTTPException(404, "Account not found")
    return _public_rules(client, staff_ids(db, tenant_id))


@router.put("/team/routing")
def set_routing(data: RoutingSettings, admin: User = Depends(require_tenant_admin),
                tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db)):
    client = lock_client(db, tenant_id)
    staff = staff_ids(db, tenant_id)
    rules = client.lead_routing or {}
    if data.version != rules.get("version", 0):
        raise HTTPException(409, "Settings changed. Refresh the Team page.")
    for group in (data.web, data.meta):
        if len(set(group)) != len(group) or not set(group).issubset(staff):
            raise HTTPException(422, "Choose active staff from this account only.")
    client.lead_routing = {
        "enabled": data.enabled, "version": data.version + 1,
        "web": data.web, "meta": data.meta, "last": rules.get("last", {}),
    }
    result = _public_rules(client, staff)
    db.commit()
    return result


@router.get("/team")
def list_team(admin: User = Depends(require_tenant_admin), tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db)):
    counts = dict(db.query(Lead.assigned_to, func.count(Lead.id)).filter_by(tenant_id=tenant_id)
                  .group_by(Lead.assigned_to).all())
    rows = (db.query(User).filter(User.tenant_id == tenant_id).order_by(User.created_at.asc()).all())
    return [{
        "id": u.id, "full_name": u.full_name, "email": u.email,
        "role": u.role, "is_active": u.is_active, "owned": counts.get(u.id, 0),
        "created_at": u.created_at.isoformat() if u.created_at else None,
    } for u in rows]


@router.post("/team")
def add_team_member(data: TeamMemberCreate, admin: User = Depends(require_tenant_admin), tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db)):
    lock_client(db, tenant_id)
    email = (data.email or "").strip().lower()
    if not email or not data.full_name.strip():
        raise HTTPException(status_code=400, detail="Name and email both requires")
    if len(data.password) < 6:
        raise HTTPException(status_code=400, detail="Password should minimum 6 charcaters")
    if db.query(User).filter(func.lower(User.email) == email).first():
        raise HTTPException(status_code=400, detail="This email is alreasdy registered")
    u = User(id=str(uuid.uuid4()), tenant_id=tenant_id, email=email,
             password_hash=pwd.hash(data.password), full_name=data.full_name.strip(),
             role="member", is_active=True)
    db.add(u); db.commit(); db.refresh(u)
    return {"id": u.id, "full_name": u.full_name, "email": u.email, "role": u.role}


@router.delete("/team/{user_id}")
def remove_team_member(user_id: str, admin: User = Depends(require_tenant_admin), tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db)):
    lock_client(db, tenant_id)
    u = db.query(User).filter(User.id == user_id, User.tenant_id == tenant_id).first()
    if not u:
        raise HTTPException(status_code=404, detail="Team member not found")
    if u.role in ("tenant_admin", "super_admin"):
        raise HTTPException(status_code=400, detail="Admin ko remove nahi kar sakte")
    if u.id == admin.id:
        raise HTTPException(status_code=400, detail="Khud ko remove nahi kar sakte")
    db.query(Lead).filter_by(tenant_id=tenant_id, assigned_to=user_id).update(
        {Lead.assigned_to: None}, synchronize_session=False)
    db.delete(u); db.commit()
    return {"ok": True}


@router.post("/distribute")
def distribute(admin: User = Depends(require_tenant_admin), tenant_id: str = Depends(get_current_tenant),
               db: Session = Depends(get_db)):
    client = lock_client(db, tenant_id)
    staff = staff_ids(db, tenant_id)
    if not staff:
        raise HTTPException(409, "Add at least one active employee first")
    q = (db.query(Lead).filter_by(tenant_id=tenant_id, assigned_to=None)
         .filter(Lead.status.notin_(["won", "lost"])))
    rules = client.lead_routing or {}
    if rules.get("enabled"):
        sources = [src for src, pool in SOURCE_POOLS.items()
                   if set(staff).intersection(rules.get(pool, []))]
        if not sources:
            raise HTTPException(409, "Choose staff for at least one source first.")
        q = q.filter(Lead.source.in_(sources))
    batch = q.order_by(Lead.created_at, Lead.id).limit(1000).with_for_update().all()
    assigned = 0
    for lead in batch:
        lead.assigned_to = route_owner(client, staff, lead.source)
        assigned += int(lead.assigned_to is not None)
    db.commit()
    return {"assigned": assigned}


# ---- Reminders ----
@router.get("/reminders/list")
def reminders_list(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    rows = (visible_leads(db, user).filter(Lead.follow_up_at.isnot(None),
            Lead.status.notin_(["won", "lost"])).order_by(Lead.follow_up_at.asc()).limit(200).all())
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    return {"items": [{"id": l.id, "name": l.name, "phone": l.phone,
            "follow_up_at": l.follow_up_at.isoformat() if l.follow_up_at else None,
            "status": l.status, "overdue": bool(l.follow_up_at and l.follow_up_at < now)} for l in rows],
            "count": len(rows)}


# ---- Ad Spend (ROAS) ---- (admin only for writes)
@router.get("/spends")
def list_spends(admin: User = Depends(require_tenant_admin), tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db)):
    rows = (db.query(AdSpend).filter(AdSpend.tenant_id == tenant_id).order_by(AdSpend.month.desc()).all())
    return [{"id": s.id, "month": s.month, "source": s.source, "amount": s.amount} for s in rows]


@router.post("/spends")
def upsert_spend(data: SpendIn, admin: User = Depends(require_tenant_admin), tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db)):
    existing = (db.query(AdSpend).filter(AdSpend.tenant_id == tenant_id, AdSpend.month == data.month,
                AdSpend.source == data.source).first())
    if existing:
        existing.amount = data.amount
        db.commit(); db.refresh(existing)
        return {"id": existing.id, "month": existing.month, "source": existing.source, "amount": existing.amount}
    s = AdSpend(id=str(uuid.uuid4()), tenant_id=tenant_id, month=data.month, source=data.source, amount=data.amount)
    db.add(s); db.commit(); db.refresh(s)
    return {"id": s.id, "month": s.month, "source": s.source, "amount": s.amount}


@router.delete("/spends/{spend_id}")
def delete_spend(spend_id: str, admin: User = Depends(require_tenant_admin), tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db)):
    s = db.query(AdSpend).filter(AdSpend.id == spend_id, AdSpend.tenant_id == tenant_id).first()
    if not s: raise HTTPException(status_code=404, detail="Not found")
    db.delete(s); db.commit()
    return {"deleted": True}


# ---- Activities ----
@router.get("/{lead_id}/activities")
def get_activities(lead_id: str, user: User = Depends(get_current_user), tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db)):
    own_lead(db, user, lead_id)
    rows = (db.query(LeadActivity).filter(LeadActivity.lead_id == lead_id, LeadActivity.tenant_id == tenant_id)
            .order_by(LeadActivity.created_at.desc()).all())
    return [{"id": a.id, "note": a.note, "activity_type": a.activity_type, "created_by": a.created_by,
             "created_at": a.created_at.isoformat() if a.created_at else None} for a in rows]


@router.post("/{lead_id}/activities")
def add_activity(lead_id: str, data: ActivityCreate, user: User = Depends(get_current_user), tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db)):
    own_lead(db, user, lead_id, writing=True)
    # created_by is set from the logged-in user, not the client — so we know who did what
    author = (user.full_name or user.email or "Unknown")
    a = LeadActivity(id=str(uuid.uuid4()), lead_id=lead_id, tenant_id=tenant_id, note=data.note,
                     activity_type=data.activity_type or "note", created_by=author)
    db.add(a); db.commit(); db.refresh(a)
    return {"id": a.id, "note": a.note, "activity_type": a.activity_type, "created_by": a.created_by,
            "created_at": a.created_at.isoformat() if a.created_at else None}


@router.get("/{lead_id}")
def get_lead(lead_id: str, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return own_lead(db, user, lead_id)


@router.patch("/{lead_id}")
def update_lead(lead_id: str, data: LeadUpdate, user: User = Depends(get_current_user),
                tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db)):
    fields = data.model_dump(exclude_unset=True)
    if {"assigned_to", "deal_value"} & fields.keys():
        require_tenant_admin(user)
    if "assigned_to" in fields:
        lock_client(db, tenant_id)
        if data.assigned_to is not None and data.assigned_to not in staff_ids(db, tenant_id):
            raise HTTPException(422, "Choose an active employee of this client")
    lead = own_lead(db, user, lead_id, writing=True)
    for field, value in fields.items():
        setattr(lead, field, value)
    db.flush()
    result = {k: getattr(lead, k) for k in _LEAD_ATTRS}
    db.commit()
    return result


@router.delete("/{lead_id}")
def delete_lead(lead_id: str, admin: User = Depends(require_tenant_admin), tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db)):
    lead = db.query(Lead).filter(Lead.id == lead_id, Lead.tenant_id == tenant_id).first()
    if not lead: raise HTTPException(status_code=404, detail="Lead not found")
    db.query(LeadActivity).filter(LeadActivity.lead_id == lead_id, LeadActivity.tenant_id == tenant_id).delete()
    db.delete(lead); db.commit()
    return {"message": "Lead deleted"}