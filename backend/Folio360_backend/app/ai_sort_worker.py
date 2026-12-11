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
from app.services.quick_sort_classifier import (
    LocalClassifierUnavailableError,
    get_local_quick_sort_classifier,
)

logger = logging.getLogger("folio360.worker.ai_sort")

_HEARTBEAT_PATH = Path(
    os.environ.get(
        "AI_SORT_WORKER_HEARTBEAT_FILE",
        str(Path(tempfile.gettempdir()) / "folio360_ai_sort_worker_heartbeat"),
    )
)
_IDLE_WAIT_SECONDS = 0.4
_WORKER_CONCURRENCY = 3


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
    if getattr(settings, "AI_SORT_LOCAL_ML_ENABLED", True):
        try:
            get_local_quick_sort_classifier(settings)
        except LocalClassifierUnavailableError as exc:
            logger.warning(
                "Local Quick Sort classifier unavailable at worker startup: %s",
                exc,
            )
    engine = build_engine(settings)
    session_factory = build_sessionmaker(engine)

    stop_event = threading.Event()

    def _stop(_signum: int, _frame: object) -> None:
        stop_event.set()

    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGTERM, _stop)

    def _worker_loop(worker_idx: int) -> None:
        while not stop_event.is_set():
            cycle_ok = False
            processed = 0
            with session_factory() as db:
                try:
                    if worker_idx == 0:
                        stats = run_ai_sort_worker_cycle(db, settings=settings)
                        processed = stats["processed"]
                    else:
                        while not stop_event.is_set() and process_next_ai_sort_item(db, settings=settings):
                            processed += 1
                            if processed >= 10:
                                break
                    cycle_ok = True
                except Exception as exc:
                    db.rollback()
                    logger.error(
                        "AI Sort worker cycle error (worker=%d): exception=%s",
                        worker_idx,
                        type(exc).__name__,
                    )

            if cycle_ok and worker_idx == 0:
                _touch_heartbeat()

            if processed == 0:
                stop_event.wait(_IDLE_WAIT_SECONDS)

    logger.info("AI Sort worker started (concurrency=%d, poll=%.2fs)", _WORKER_CONCURRENCY, _IDLE_WAIT_SECONDS)
    threads = [
        threading.Thread(
            target=_worker_loop,
            args=(idx,),
            name=f"ai-sort-worker-{idx}",
            daemon=True,
        )
        for idx in range(1, _WORKER_CONCURRENCY)
    ]
    try:
        for t in threads:
            t.start()
        _worker_loop(0)
    finally:
        stop_event.set()
        for t in threads:
            t.join(timeout=5.0)
        engine.dispose()
        logger.info("AI Sort worker stopped")


if __name__ == "__main__":
    main()
