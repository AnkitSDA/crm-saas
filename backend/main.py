from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from database import engine, Base
from routers import auth, leads, webhooks, tenant, admin, campaigns
import models
import os

Base.metadata.create_all(bind=engine)

app = FastAPI(title="CRM API", version="1.1.0")

# CORS - read from env. Set ALLOWED_ORIGINS on Render as a comma-separated list, e.g.:
#   ALLOWED_ORIGINS=https://app.yourcrm.com,https://crm-frontend.vercel.app,http://localhost:3000
# Never use "*" in production with credentials enabled - browsers will block it anyway.
_origins_env = os.getenv("ALLOWED_ORIGINS", "http://localhost:3000")
ALLOWED_ORIGINS = [o.strip() for o in _origins_env.split(",") if o.strip()]

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_methods=["*"],
    allow_headers=["*"],
    allow_credentials=True,
    max_age=7200,  # browser preflight (OPTIONS) ko 2 ghante yaad rakhe -> har call par extra 100-450 ms nahi lagega
)
# Compress JSON responses (lead lists are large); cuts transfer time a lot
app.add_middleware(GZipMiddleware, minimum_size=1024)

app.include_router(auth.router)
app.include_router(leads.router)
app.include_router(webhooks.router)
app.include_router(tenant.router)
app.include_router(admin.router)
app.include_router(campaigns.router)

@app.get("/")
def root():
    return {"status": "CRM backend is live", "version": "1.1.0"}

@app.get("/health")
def health():
    return {"healthy": True}