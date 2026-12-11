"""PostgreSQL-backed background worker for Tigris replication and delayed document purge."""

import logging
import os
from pathlib import Path
import signal
import sys
import tempfile
import threading
import time

from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.core.logging import setup_logging
from app.db.session import build_engine, build_sessionmaker
from app.services.replication_service import (
    process_expired_document_purges,
    process_next_replication_job,
    process_next_storage_purge_job,
    recover_abandoned_replication_jobs,
    recover_abandoned_storage_purges,
)

logger = logging.getLogger("folio360.worker.storage")

_HEARTBEAT_PATH = Path(
    os.environ.get(
        "STORAGE_WORKER_HEARTBEAT_FILE",
        str(Path(tempfile.gettempdir()) / "folio360_storage_worker_heartbeat"),
    )
)


def _touch_heartbeat(path: Path = _HEARTBEAT_PATH) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"{time.time():.3f}\n", encoding="utf-8")


def check_storage_worker_health(*, max_age_seconds: float = 60.0, path: Path = _HEARTBEAT_PATH) -> bool:
    """Return True only when the worker completed a cycle within max_age_seconds."""
    try:
        raw = path.read_text(encoding="utf-8").strip()
        ts = float(raw)
        return (time.time() - ts) <= max_age_seconds
    except Exception:
        return False


def run_storage_worker_cycle(db: Session, *, settings: Settings) -> dict[str, int]:
    """Execute one bounded cycle of abandoned-job recovery, replication, and purges."""
    abandoned = recover_abandoned_replication_jobs(db)
    abandoned_purges = recover_abandoned_storage_purges(db)
    replicated = 0
    while process_next_replication_job(db, settings=settings):
        replicated += 1
        if replicated >= 20:
            break
    purged = process_expired_document_purges(db, settings=settings, limit=10)
    storage_purged = 0
    while process_next_storage_purge_job(db, settings=settings):
        storage_purged += 1
        if storage_purged >= 20:
            break
    return {
        "abandoned_recovered": abandoned + abandoned_purges,
        "replicated": replicated,
        "purged": purged,
        "storage_purged": storage_purged,
    }


def main() -> None:
    """Run the storage replication/purge worker loop until terminated."""
    if "--healthcheck" in sys.argv[1:]:
        raise SystemExit(0 if check_storage_worker_health() else 1)

    settings = get_settings()
    setup_logging(settings.LOG_LEVEL)
    engine = build_engine(settings)
    session_factory = build_sessionmaker(engine)

    stop_event = threading.Event()

    def _stop(_signum: int, _frame: object) -> None:
        stop_event.set()

    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGTERM, _stop)

    logger.info("Storage replication worker started")
    try:
        while not stop_event.is_set():
            cycle_ok = False
            with session_factory() as db:
                try:
                    stats = run_storage_worker_cycle(db, settings=settings)
                    cycle_ok = True
                except Exception as exc:
                    db.rollback()
                    logger.error(
                        "Storage worker cycle error: exception=%s",
                        type(exc).__name__,
                    )
                    stats = {"abandoned_recovered": 0, "replicated": 0, "purged": 0}

            if cycle_ok:
                _touch_heartbeat()

            if (
                stats["replicated"] == 0
                and stats["purged"] == 0
                and stats.get("storage_purged", 0) == 0
            ):
                stop_event.wait(5.0)
    finally:
        engine.dispose()
        logger.info("Storage replication worker stopped")


if __name__ == "__main__":
    main()
