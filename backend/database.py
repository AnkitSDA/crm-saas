from sqlalchemy import create_engine
from sqlalchemy.ext.declarative import declarative_base
from sqlalchemy.orm import sessionmaker
from dotenv import load_dotenv
import os

load_dotenv()

DATABASE_URL = os.getenv("DATABASE_URL")

connect_args = {}
if DATABASE_URL and DATABASE_URL.startswith("postgresql"):
    from sqlalchemy.engine import make_url
    if make_url(DATABASE_URL).host not in ("localhost", "127.0.0.1", "::1"):
        connect_args = {"sslmode": "require"}

# Keep a few warm connections and refresh them before the pooler drops them
engine = create_engine(DATABASE_URL, connect_args=connect_args, pool_size=5, max_overflow=5, pool_recycle=1800)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()

def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()