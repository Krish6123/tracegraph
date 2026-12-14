import logging
import os

from fastapi import FastAPI
from app.api.router import router
from app.db.database import engine
from app.db.migrations import init_db

if not logging.getLogger().handlers:
    logging.basicConfig(
        level=os.getenv("TRACEGRAPH_LOG_LEVEL", "INFO").upper(),
        format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
    )

# Initialize database schema and run pending migrations
init_db(bind=engine)

app = FastAPI(
    title="Tracegraph API",
    description="API for Tracegraph's deterministic static-analysis engine.",
    version="4.0.0"
)

app.include_router(router)
