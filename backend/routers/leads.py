import json
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy.orm import Session
from sqlalchemy import func, or_, case, inspect as sa_inspect
from passlib.context import CryptContext
from pydantic import BaseModel
from typing import Optional
from datetime import datetime, timedelta
from database import get_db
from models import Lead, LeadActivity, AdSpend, User, normalize_phone
from deps import get_current_tenant, get_current_user, require_tenant_admin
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


def _parse_dt(s: str) -> datetime:
    # Frontend ab UTC ISO bhejta hai ("2026-11-30T18:30:00.000Z"). Python 3.10 tak fromisoformat 'Z' nahi samajhta,
    # isliye Z ko +00:00 banate hain. Bina Z wali naive ISO bhi chalti hai.
    return datetime.fromisoformat(s.strip().replace("Z", "+00:00"))


def _apply_range(q, start: Optional[str], end: Optional[str]):
    # Pehle galat date chupchap ignore ho jati thi (aur poori leads aa jati thi). Ab 400 milega.
    if start:
        try:
            q = q.filter(Lead.created_at >= _parse_dt(start))
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid 'start' date")
    if end:
        try:
            q = q.filter(Lead.created_at < _parse_dt(end))
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid 'end' date")
    return q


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


@router.get("/")
def get_leads(
    tenant_id: str               = Depends(get_current_tenant),
    db:        Session           = Depends(get_db),
    status:    Optional[str]     = Query(None),
    source:    Optional[str]     = Query(None),
    search:    Optional[str]     = Query(None),
    campaign:  Optional[str]     = Query(None),
    days:      Optional[int]     = Query(None, ge=1, le=365),
    start:     Optional[str]     = Query(None),   # naive local ISO, e.g. 2026-06-01T00:00:00
    end:       Optional[str]     = Query(None),   # exclusive upper bound
    limit:     int               = Query(100, ge=1, le=5000),
    offset:    int               = Query(0,  ge=0),
):
    q = db.query(Lead).filter(Lead.tenant_id == tenant_id)
    if status:   q = q.filter(Lead.status == status)
    if source:   q = q.filter(Lead.source == source)
    if campaign: q = q.filter(Lead.utm_campaign == campaign)
    if days:     q = q.filter(Lead.created_at >= datetime.utcnow() - timedelta(days=days))
    # Date range filter runs in SQL so older months work no matter how many leads exist
    q = _apply_range(q, start, end)
    if search:
        like = f"%{search}%"
        q = q.filter(or_(Lead.name.ilike(like), Lead.phone.ilike(like), Lead.email.ilike(like)))
    total = q.count()
    leads = q.order_by(Lead.created_at.desc()).offset(offset).limit(limit).all()
    items = [{k: getattr(l, k) for k in _LEAD_ATTRS} for l in leads]
    return Response(content=json.dumps({"total": total, "items": items}, default=_json_default),
                    media_type="application/json")


@router.post("/")
def create_lead(data: LeadCreate, tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db)):
    lead = Lead(id=str(uuid.uuid4()), tenant_id=tenant_id, name=data.name, phone=data.phone,
                email=data.email, source=data.source or "manual", notes=data.notes, status="new")
    db.add(lead); db.commit(); db.refresh(lead)
    return lead


@router.get("/stats/sources")
def source_breakdown(
    tenant_id: str           = Depends(get_current_tenant),
    db:        Session       = Depends(get_db),
    days:      Optional[int] = Query(None, ge=1, le=3650),
    start:     Optional[str] = Query(None),   # naive local ISO
    end:       Optional[str] = Query(None),   # exclusive upper bound
):
    q = db.query(Lead.source, func.count(Lead.id)).filter(Lead.tenant_id == tenant_id)
    if days:
        q = q.filter(Lead.created_at >= datetime.utcnow() - timedelta(days=days))
    q = _apply_range(q, start, end)
    rows = q.group_by(Lead.source).order_by(func.count(Lead.id).desc()).all()
    return [{"source": s or "unknown", "count": c} for s, c in rows]


# Leads page ke status cards ke liye: saare status counts ek hi query mein (/leads/ jaisi hi filtering)
@router.get("/stats/status")
def status_breakdown(
    tenant_id: str           = Depends(get_current_tenant),
    db:        Session       = Depends(get_db),
    source:    Optional[str] = Query(None),
    search:    Optional[str] = Query(None),
    start:     Optional[str] = Query(None),
    end:       Optional[str] = Query(None),   # exclusive upper bound
):
    q = db.query(Lead.status, func.count(Lead.id)).filter(Lead.tenant_id == tenant_id)
    if source:
        q = q.filter(Lead.source == source)
    if search:
        like = f"%{search}%"
        q = q.filter(or_(Lead.name.ilike(like), Lead.phone.ilike(like), Lead.email.ilike(like)))
    q = _apply_range(q, start, end)
    counts = {"new": 0, "contacted": 0, "qualified": 0, "won": 0, "lost": 0}
    for st, c in q.group_by(Lead.status).all():
        counts[st or "new"] = counts.get(st or "new", 0) + int(c)
    return counts


@router.get("/stats/campaigns")
def campaign_breakdown(tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db), days: int = Query(30, ge=1, le=365)):
    cutoff = datetime.utcnow() - timedelta(days=days)
    rows = (db.query(Lead.utm_campaign, func.count(Lead.id).label("total"),
                     func.sum(case((Lead.status == "won", 1), else_=0)).label("won"))
            .filter(Lead.tenant_id == tenant_id, Lead.created_at >= cutoff, Lead.utm_campaign.isnot(None))
            .group_by(Lead.utm_campaign).order_by(func.count(Lead.id).desc()).all())
    return [{"campaign": c, "total": int(t or 0), "won": int(w or 0)} for c, t, w in rows]


@router.get("/stats/daily")
def daily_counts(tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db), days: int = Query(14, ge=1, le=90)):
    cutoff = datetime.utcnow() - timedelta(days=days)
    rows = (db.query(func.date(Lead.created_at).label("d"), func.count(Lead.id))
            .filter(Lead.tenant_id == tenant_id, Lead.created_at >= cutoff).group_by("d").order_by("d").all())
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
    leads = (db.query(Lead).filter(Lead.tenant_id == tenant_id, Lead.phone.isnot(None)).order_by(Lead.created_at.desc()).all())
    seen: set[str] = set(); deleted = 0
    for lead in leads:
        n = normalize_phone(lead.phone)
        if not n: continue
        if n in seen: db.delete(lead); deleted += 1
        else: seen.add(n)
    if deleted: db.commit()
    return {"deleted": deleted, "kept": len(seen)}


# ---- Team management (tenant_admin only) ----
@router.get("/team")
def list_team(admin: User = Depends(require_tenant_admin), tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db)):
    rows = (db.query(User).filter(User.tenant_id == tenant_id).order_by(User.created_at.asc()).all())
    return [{
        "id": u.id, "full_name": u.full_name, "email": u.email,
        "role": u.role, "is_active": u.is_active,
        "created_at": u.created_at.isoformat() if u.created_at else None,
    } for u in rows]


@router.post("/team")
def add_team_member(data: TeamMemberCreate, admin: User = Depends(require_tenant_admin), tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db)):
    email = (data.email or "").strip().lower()
    if not email or not data.full_name.strip():
        raise HTTPException(status_code=400, detail="Name aur email dono zaroori hain")
    if len(data.password) < 6:
        raise HTTPException(status_code=400, detail="Password kam se kam 6 characters ka ho")
    if db.query(User).filter(User.email == email).first():
        raise HTTPException(status_code=400, detail="Yeh email pehle se registered hai")
    u = User(id=str(uuid.uuid4()), tenant_id=tenant_id, email=email,
             password_hash=pwd.hash(data.password), full_name=data.full_name.strip(),
             role="member", is_active=True)
    db.add(u); db.commit(); db.refresh(u)
    return {"id": u.id, "full_name": u.full_name, "email": u.email, "role": u.role}


@router.delete("/team/{user_id}")
def remove_team_member(user_id: str, admin: User = Depends(require_tenant_admin), tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db)):
    u = db.query(User).filter(User.id == user_id, User.tenant_id == tenant_id).first()
    if not u:
        raise HTTPException(status_code=404, detail="Team member not found")
    if u.role in ("tenant_admin", "super_admin"):
        raise HTTPException(status_code=400, detail="Admin ko remove nahi kar sakte")
    if u.id == admin.id:
        raise HTTPException(status_code=400, detail="Khud ko remove nahi kar sakte")
    db.delete(u); db.commit()
    return {"ok": True}


# ---- Reminders ----
@router.get("/reminders/list")
def reminders_list(tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db)):
    rows = (db.query(Lead).filter(Lead.tenant_id == tenant_id, Lead.follow_up_at.isnot(None),
            Lead.status.notin_(["won", "lost"])).order_by(Lead.follow_up_at.asc()).limit(200).all())
    now = datetime.utcnow()
    return {"items": [{"id": l.id, "name": l.name, "phone": l.phone,
            "follow_up_at": l.follow_up_at.isoformat() if l.follow_up_at else None,
            "status": l.status, "overdue": bool(l.follow_up_at and l.follow_up_at < now)} for l in rows],
            "count": len(rows)}


# ---- Ad Spend (ROAS) ---- (admin only for writes)
@router.get("/spends")
def list_spends(tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db)):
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
def get_activities(lead_id: str, tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db)):
    rows = (db.query(LeadActivity).filter(LeadActivity.lead_id == lead_id, LeadActivity.tenant_id == tenant_id)
            .order_by(LeadActivity.created_at.desc()).all())
    return [{"id": a.id, "note": a.note, "activity_type": a.activity_type, "created_by": a.created_by,
             "created_at": a.created_at.isoformat() if a.created_at else None} for a in rows]


@router.post("/{lead_id}/activities")
def add_activity(lead_id: str, data: ActivityCreate, user: User = Depends(get_current_user), tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db)):
    lead = db.query(Lead).filter(Lead.id == lead_id, Lead.tenant_id == tenant_id).first()
    if not lead: raise HTTPException(status_code=404, detail="Lead not found")
    # created_by is set from the logged-in user, not the client — so we know who did what
    author = (user.full_name or user.email or "Unknown")
    a = LeadActivity(id=str(uuid.uuid4()), lead_id=lead_id, tenant_id=tenant_id, note=data.note,
                     activity_type=data.activity_type or "note", created_by=author)
    db.add(a); db.commit(); db.refresh(a)
    return {"id": a.id, "note": a.note, "activity_type": a.activity_type, "created_by": a.created_by,
            "created_at": a.created_at.isoformat() if a.created_at else None}


@router.get("/{lead_id}")
def get_lead(lead_id: str, tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db)):
    lead = db.query(Lead).filter(Lead.id == lead_id, Lead.tenant_id == tenant_id).first()
    if not lead: raise HTTPException(status_code=404, detail="Lead not found")
    return lead


@router.patch("/{lead_id}")
def update_lead(lead_id: str, data: LeadUpdate, tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db)):
    lead = db.query(Lead).filter(Lead.id == lead_id, Lead.tenant_id == tenant_id).first()
    if not lead: raise HTTPException(status_code=404, detail="Lead not found")
    for field, value in data.model_dump(exclude_unset=True).items():
        setattr(lead, field, value)
    db.commit(); db.refresh(lead)
    return lead


@router.delete("/{lead_id}")
def delete_lead(lead_id: str, admin: User = Depends(require_tenant_admin), tenant_id: str = Depends(get_current_tenant), db: Session = Depends(get_db)):
    lead = db.query(Lead).filter(Lead.id == lead_id, Lead.tenant_id == tenant_id).first()
    if not lead: raise HTTPException(status_code=404, detail="Lead not found")
    db.query(LeadActivity).filter(LeadActivity.lead_id == lead_id, LeadActivity.tenant_id == tenant_id).delete()
    db.delete(lead); db.commit()
    return {"message": "Lead deleted"}