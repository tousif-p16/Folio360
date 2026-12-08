"""Explicitly invoked, resumable, idempotent Local-to-Backblaze-B2 document migration utility."""

import argparse
from dataclasses import dataclass
import json
import logging

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.core.logging import setup_logging
from app.db.session import build_engine, build_sessionmaker
from app.models.document import Document
from app.services.replication_service import enqueue_tigris_replica
from app.services.storage_service import (
    LocalFilesystemStorage,
    StorageBackend,
    build_b2_storage,
    compute_object_sha256_and_size,
)

logger = logging.getLogger("folio360.migration.local_to_b2")


@dataclass
class MigrationReport:
    """Summary metrics for a Local-to-B2 migration run."""

    scanned: int = 0
    migrated: int = 0
    skipped: int = 0
    failed: int = 0
    dry_run: bool = False


def migrate_local_documents_to_b2(
    db: Session,
    *,
    settings: Settings,
    dry_run: bool = False,
    limit: int | None = None,
    local_storage: LocalFilesystemStorage | None = None,
    b2_storage: StorageBackend | None = None,
) -> MigrationReport:
    """
    Copy active local-storage documents to Backblaze B2, verify SHA-256 + byte length,
    and update primary-provider metadata without deleting local originals.
    """
    report = MigrationReport(dry_run=dry_run)
    src = local_storage or LocalFilesystemStorage(
        root_dir=settings.DOCUMENT_LOCAL_STORAGE_DIR,
        settings=settings,
    )
    dst = None if dry_run and b2_storage is None else (b2_storage or build_b2_storage(settings))
    target_bucket = settings.B2_BUCKET_NAME or getattr(dst, "_bucket", None)

    stmt = (
        select(Document)
        .where(
            Document.is_deleted.is_(False),
            Document.storage_state.in_(("trusted", "quarantine")),
            Document.storage_backend == "local",
        )
        .order_by(Document.created_at.asc(), Document.id.asc())
    )
    if limit is not None and limit > 0:
        stmt = stmt.limit(limit)

    docs = list(db.execute(stmt).scalars().all())
    for doc in docs:
        report.scanned += 1
        if doc.primary_provider == "b2":
            report.skipped += 1
            continue

        if not src.head_object(storage_key=doc.storage_key).exists:
            logger.warning("Local source object missing during migration: document_id=%s", doc.id)
            report.failed += 1
            continue

        if dry_run:
            report.migrated += 1
            continue

        assert dst is not None
        try:
            # Skip upload if already present in B2 with matching checksum & size (idempotent resume)
            existing_meta = dst.head_object(storage_key=doc.storage_key)
            already_verified = False
            if existing_meta.exists:
                b2_sha, b2_size = compute_object_sha256_and_size(dst, storage_key=doc.storage_key)
                already_verified = b2_sha == doc.sha256 and b2_size == doc.size_bytes

            if not already_verified:
                dst.put_stream(
                    storage_key=doc.storage_key,
                    chunks=src.iter_chunks(storage_key=doc.storage_key),
                    content_type=doc.mime_type,
                )
                b2_sha, b2_size = compute_object_sha256_and_size(dst, storage_key=doc.storage_key)
                if b2_sha != doc.sha256 or b2_size != doc.size_bytes:
                    raise ValueError("B2 checksum or byte length verification failed")

            locked_doc = db.execute(
                select(Document)
                .where(
                    Document.id == doc.id,
                    Document.is_deleted.is_(False),
                    Document.storage_backend == "local",
                )
                .with_for_update(skip_locked=True)
            ).scalar_one_or_none()
            if locked_doc is None:
                db.rollback()
                report.skipped += 1
                continue

            locked_doc.storage_backend = "s3"
            locked_doc.primary_provider = "b2"
            locked_doc.primary_bucket = target_bucket
            if locked_doc.processing_status == "ready" and locked_doc.storage_state == "trusted":
                enqueue_tigris_replica(db, doc=locked_doc, settings=settings)
            db.commit()
            report.migrated += 1
        except Exception as exc:
            db.rollback()
            logger.error(
                "Local-to-B2 migration failed: document_id=%s exception=%s",
                doc.id,
                type(exc).__name__,
            )
            report.failed += 1

    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="Migrate local Folio360 documents to Backblaze B2.")
    parser.add_argument("--dry-run", action="store_true", help="Inventory eligible documents without writing.")
    parser.add_argument("--limit", type=int, default=None, help="Maximum documents to process.")
    args = parser.parse_args()

    settings = get_settings()
    setup_logging(settings.LOG_LEVEL)
    engine = build_engine(settings)
    session_factory = build_sessionmaker(engine)
    try:
        with session_factory() as db:
            report = migrate_local_documents_to_b2(
                db,
                settings=settings,
                dry_run=args.dry_run,
                limit=args.limit,
            )
        print(json.dumps(report.__dict__, indent=2))
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
