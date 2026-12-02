from sqlalchemy import create_engine
from sqlalchemy.ext.declarative import declarative_base
from sqlalchemy.orm import sessionmaker
from dotenv import load_dotenv
import os

load_dotenv()

DATABASE_URL = os.getenv("DATABASE_URL")

engine_kwargs = {}
if DATABASE_URL and DATABASE_URL.startswith("postgresql"):
    engine_kwargs = {
        "connect_args": {
            "sslmode": "require",
            "connect_timeout": 10,
            # TCP keepalive: idle connection ko pooler/NAT band na kare,
            # taaki pehli request par naya (slow) connection na kholna pade
            "keepalives": 1,
            "keepalives_idle": 30,
            "keepalives_interval": 10,
            "keepalives_count": 5,
        },
        "pool_size": 5,
        "max_overflow": 5,
        "pool_recycle": 300,      # 5 min purane connection ko refresh karo (Supabase pooler idle ko band kar deta hai)
        "pool_use_lifo": True,    # sabse recent (warm) connection pehle use ho
        # pre_ping har request par 1 extra DB round trip lagata hai. Region fix hone ke baad hi on karo (DB_PRE_PING=true).
        "pool_pre_ping": os.getenv("DB_PRE_PING", "false").lower() == "true",
    }

engine = create_engine(DATABASE_URL, **engine_kwargs)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()

def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()