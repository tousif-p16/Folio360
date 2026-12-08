"""Audited operator CLI for controlled Tigris -> Backblaze B2 document recovery."""

import argparse
import sys
import uuid

from app.core.config import Settings, get_settings
from app.core.exceptions import AppException
from app.core.logging import setup_logging
from app.db.session import build_engine, build_sessionmaker
from app.services.storage_recovery_service import recover_document_from_tigris


def main(argv: list[str] | None = None, *, settings: Settings | None = None) -> int:
    """Restore a verified Tigris secondary replica back to primary B2 storage with audit logging."""
    parser = argparse.ArgumentParser(
        description=(
            "Controlled operator tool to restore a damaged or missing primary B2 document "
            "object from its verified Tigris secondary replica."
        )
    )
    parser.add_argument(
        "--document-id",
        required=True,
        help="UUID of the Document Vault record to recover.",
    )
    parser.add_argument(
        "--operator",
        required=True,
        help="Explicit operator identifier recorded in storage_recovery_events.",
    )
    parser.add_argument(
        "--allow-deleted",
        action="store_true",
        help="Authorize recovery of a document currently in pending_delete/deleted state.",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Force restore from verified Tigris replica even if the B2 primary object is healthy.",
    )
    args = parser.parse_args(argv)

    try:
        document_id = uuid.UUID(str(args.document_id).strip())
    except ValueError:
        print("Error: --document-id must be a valid UUID.", file=sys.stderr)
        return 2

    operator = str(args.operator).strip()
    if not operator:
        print("Error: --operator must be a non-empty identifier.", file=sys.stderr)
        return 2

    active_settings = settings or get_settings()
    setup_logging(active_settings.LOG_LEVEL)
    engine = build_engine(active_settings)
    session_factory = build_sessionmaker(engine)

    try:
        with session_factory() as db:
            event = recover_document_from_tigris(
                db,
                document_id=document_id,
                initiated_by=operator,
                settings=active_settings,
                allow_deleted=bool(args.allow_deleted),
                force=bool(args.force),
            )
            print(
                f"Recovery {event.recovery_status}: document_id={document_id} "
                f"source={event.source_provider} destination={event.destination_provider} "
                f"checksum_verified={event.restored_checksum == event.original_checksum} "
                f"event_id={event.id}"
            )
            return 0
    except AppException as exc:
        print(
            f"Recovery refused ({exc.error_code or exc.status_code}): {exc.public_message}",
            file=sys.stderr,
        )
        return 1
    except Exception as exc:
        print(f"Recovery failed: {type(exc).__name__}", file=sys.stderr)
        return 1
    finally:
        engine.dispose()


if __name__ == "__main__":
    raise SystemExit(main())
