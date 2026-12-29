"""A single tenant lock serializes intake, rotation and team changes."""
from fastapi import HTTPException
from sqlalchemy.orm import Session
from models import Tenant, User, Lead


def lock_client(db: Session, tenant_id: str) -> Tenant:
    row = (db.query(Tenant).filter_by(id=tenant_id).populate_existing()
           .with_for_update().first())
    if row is None:
        raise HTTPException(404, "Account not found")
    return row


def intake_allowed(client):
    mode = client.access_mode or ("active" if client.is_active else "block_all")
    if mode in ("block_all", "block_leads"):
        raise HTTPException(403, "Lead intake suspended")


def staff_ids(db, tenant_id):
    return [row[0] for row in db.query(User.id).filter_by(
        tenant_id=tenant_id, role="member", is_active=True
    ).order_by(User.created_at, User.id).all()]


def rotate(client, staff):
    if not staff:
        return None
    last = client.last_member_id
    pos = staff.index(last) + 1 if last in staff else 0
    client.last_member_id = staff[pos % len(staff)]
    return client.last_member_id


def visible_leads(db, user):
    if not user.tenant_id:
        raise HTTPException(403, "Select a client")
    q = db.query(Lead).filter(Lead.tenant_id == user.tenant_id)
    if user.role not in ("tenant_admin", "super_admin"):
        q = q.filter(Lead.assigned_to == user.id)
    return q


def own_lead(db, user, lead_id, writing=False):
    q = visible_leads(db, user).filter(Lead.id == lead_id)
    if writing:
        q = q.with_for_update()
    lead = q.first()
    if not lead:
        raise HTTPException(404, "Lead not found")
    return lead


def insert_locked(db, client, lead):
    """Caller holds lock_client until commit. Replays never advance the cursor."""
    intake_allowed(client)
    lead.tenant_id = client.id
    # Never lose a lead because a value is longer than its column
    for column in Lead.__table__.columns:
        size = getattr(column.type, "length", None)
        value = getattr(lead, column.key)
        if size and isinstance(value, str) and len(value) > size:
            setattr(lead, column.key, value[:size])
    if lead.event_key:
        previous = db.query(Lead).filter_by(
            tenant_id=client.id, event_key=lead.event_key
        ).first()
        if previous:
            return previous, False
    lead.assigned_to = rotate(client, staff_ids(db, client.id))
    db.add(lead)
    db.flush()
    return lead, True
