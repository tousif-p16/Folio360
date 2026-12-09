"""Dedicated PostgreSQL-backed AI Sort worker (isolated from storage replication worker)."""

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
from app.services.ai_sort_service import (
    process_next_ai_sort_item,
    recover_abandoned_ai_sort_items,
)

logger = logging.getLogger("folio360.worker.ai_sort")

_HEARTBEAT_PATH = Path(
    os.environ.get(
        "AI_SORT_WORKER_HEARTBEAT_FILE",
        str(Path(tempfile.gettempdir()) / "folio360_ai_sort_worker_heartbeat"),
    )
)


def _touch_heartbeat(path: Path = _HEARTBEAT_PATH) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"{time.time():.3f}\n", encoding="utf-8")


def check_ai_sort_worker_health(*, max_age_seconds: float = 60.0, path: Path = _HEARTBEAT_PATH) -> bool:
    """Return True only when the AI Sort worker completed a cycle within max_age_seconds."""
    try:
        raw = path.read_text(encoding="utf-8").strip()
        ts = float(raw)
        return (time.time() - ts) <= max_age_seconds
    except Exception:
        return False


def run_ai_sort_worker_cycle(db: Session, *, settings: Settings) -> dict[str, int]:
    """Execute one bounded cycle of abandoned-item recovery and AI Sort processing."""
    abandoned = recover_abandoned_ai_sort_items(db)
    processed = 0
    while process_next_ai_sort_item(db, settings=settings):
        processed += 1
        if processed >= 10:
            break
    return {
        "abandoned_recovered": abandoned,
        "processed": processed,
    }


def main() -> None:
    """Run the dedicated AI Sort worker loop until terminated."""
    if "--healthcheck" in sys.argv[1:]:
        raise SystemExit(0 if check_ai_sort_worker_health() else 1)

    settings = get_settings()
    setup_logging(settings.LOG_LEVEL)
    engine = build_engine(settings)
    session_factory = build_sessionmaker(engine)

    stop_event = threading.Event()

    def _stop(_signum: int, _frame: object) -> None:
        stop_event.set()

    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGTERM, _stop)

    logger.info("AI Sort worker started")
    try:
        while not stop_event.is_set():
            cycle_ok = False
            with session_factory() as db:
                try:
                    stats = run_ai_sort_worker_cycle(db, settings=settings)
                    cycle_ok = True
                except Exception as exc:
                    db.rollback()
                    logger.error(
                        "AI Sort worker cycle error: exception=%s",
                        type(exc).__name__,
                    )
                    stats = {"abandoned_recovered": 0, "processed": 0}

            if cycle_ok:
                _touch_heartbeat()

            if stats["processed"] == 0:
                stop_event.wait(3.0)
    finally:
        engine.dispose()
        logger.info("AI Sort worker stopped")


if __name__ == "__main__":
    main()
