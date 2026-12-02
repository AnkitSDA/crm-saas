from fastapi import Depends, HTTPException, Security
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from jose import jwt, JWTError
from sqlalchemy import inspect as sa_inspect
from sqlalchemy.orm import Session
from types import SimpleNamespace
from database import get_db
from models import User
import os, time

bearer = HTTPBearer()

# JWT_SECRET MUST be set in production. A hardcoded fallback is a security hole -
# anyone with the source can forge tokens. Better to crash on startup than ship insecure.
SECRET = os.getenv("JWT_SECRET")
if not SECRET:
    # Allow a dev fallback only in obvious dev mode
    if os.getenv("ENV", "production") == "development":
        SECRET = "dev-only-secret-do-not-use-in-prod"
    else:
        raise RuntimeError(
            "JWT_SECRET environment variable is required. "
            "Set it on Render dashboard or in your .env file."
        )

ALGO = "HS256"

# ---- User cache ----
# Pehle har request par user ko DB se laya jata tha (1 round trip ~100-200 ms).
# Ab user ka snapshot USER_CACHE_TTL seconds tak memory mein rehta hai.
# Trade-off: deactivate kiya hua user max TTL seconds tak chal sakta hai.
# USER_CACHE_TTL=0 karne par bilkul purana behaviour (har baar DB, ORM object).
_USER_TTL = int(os.getenv("USER_CACHE_TTL", "30"))
_USER_CACHE: dict = {}
_USER_COLS = [a.key for a in sa_inspect(User).mapper.column_attrs]


def _snapshot(u: User) -> SimpleNamespace:
    return SimpleNamespace(**{k: getattr(u, k) for k in _USER_COLS})


def invalidate_user_cache(user_id: str) -> None:
    # Role/password/is_active badalne wale endpoints ke baad ye call kar sakte ho
    _USER_CACHE.pop(str(user_id), None)


def get_current_user(
    creds: HTTPAuthorizationCredentials = Security(bearer),
    db:    Session                       = Depends(get_db)
) -> User:
    try:
        payload = jwt.decode(creds.credentials, SECRET, algorithms=[ALGO])
    except JWTError:
        raise HTTPException(status_code=401, detail="Invalid or expired token")

    uid = payload.get("sub")
    if not uid:
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    uid = str(uid)

    if _USER_TTL > 0:
        hit = _USER_CACHE.get(uid)
        if hit and hit[0] > time.monotonic():
            return hit[1]

    user = db.query(User).filter(User.id == uid).first()
    if not user or not user.is_active:
        raise HTTPException(status_code=401, detail="User not found")

    if _USER_TTL > 0:
        snap = _snapshot(user)
        _USER_CACHE[uid] = (time.monotonic() + _USER_TTL, snap)
        return snap
    return user

def get_current_tenant(user: User = Depends(get_current_user)) -> str:
    if not user.tenant_id:
        raise HTTPException(status_code=403, detail="No tenant associated")
    return str(user.tenant_id)

def require_admin(user: User = Depends(get_current_user)) -> User:
    if user.role not in ("tenant_admin", "super_admin"):
        raise HTTPException(status_code=403, detail="Admin access required")
    return user

def require_super_admin(user: User = Depends(get_current_user)) -> User:
    if user.role != "super_admin":
        raise HTTPException(status_code=403, detail="Super admin only")
    return user

# Client-side admin only (tenant_admin or super_admin). Blocks "member" (staff).
# Use this to guard delete / export / ROAS / team-management endpoints.
def require_tenant_admin(user: User = Depends(get_current_user)) -> User:
    if user.role not in ("tenant_admin", "super_admin"):
        raise HTTPException(status_code=403, detail="Only the account admin can do this")
    return user