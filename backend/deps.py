from fastapi import Depends, HTTPException, Security
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from jose import jwt, JWTError
from sqlalchemy.orm import Session
from database import get_db
from models import User
import os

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

# Reload permissions on every request, including across multiple workers.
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

    user = db.query(User).filter(User.id == uid).first()
    if not user or not user.is_active:
        raise HTTPException(status_code=401, detail="User not found")
    if payload.get("ver",0)!=(user.token_version or 0):
        raise HTTPException(status_code=401, detail="Session expired, login again")

    if user.role != "super_admin":
        from models import Tenant
        tenant = db.get(Tenant, user.tenant_id) if user.tenant_id else None
        if not tenant or tenant.access_mode in ("block_all", "block_login"):
            raise HTTPException(status_code=403, detail="Account unavailable")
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