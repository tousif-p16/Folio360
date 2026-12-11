"""PostgreSQL-backed durable Tigris replication and delayed document purge service."""

from datetime import datetime, timedelta, timezone
import logging
import uuid

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.models.account import SecurityAuditEvent
from app.models.document import Document
from app.models.document_replica import DocumentReplica
from app.models.storage_purge import StoragePurgeJob
from app.models.user import User
from app.services.storage_service import (
    LocalFilesystemStorage,
    StorageBackend,
    build_b2_storage,
    build_storage_backend,
    build_tigris_storage,
    compute_object_sha256_and_size,
    is_tigris_configured,
    resolve_document_storage,
    validate_storage_key,
)

logger = logging.getLogger("folio360.storage.replication")

DEFAULT_REPLICATION_MAX_ATTEMPTS = 5
DEFAULT_REPLICATION_STALE_SECONDS = 300


def compute_backoff_seconds(
    attempt_count: int,
    *,
    base_seconds: int = 15,
    max_seconds: int = 900,
) -> int:
    """Compute bounded exponential backoff delay in seconds."""
    exponent = max(0, attempt_count - 1)
    return min(max_seconds, base_seconds * (2**exponent))


def enqueue_tigris_replica(
    db: Session,
    *,
    doc: Document,
    settings: Settings,
) -> DocumentReplica | None:
    """Idempotently create a pending Tigris replica record for an active ready document."""
    if (
        not is_tigris_configured(settings)
        or not settings.TIGRIS_BUCKET_NAME
        or doc.is_deleted
        or doc.processing_status != "ready"
        or doc.storage_state != "trusted"
    ):
        return None

    existing = db.execute(
        select(DocumentReplica).where(
            DocumentReplica.document_id == doc.id,
            DocumentReplica.provider == "tigris",
        )
    ).scalar_one_or_none()
    if existing is not None:
        return existing

    replica = DocumentReplica(
        document_id=doc.id,
        provider="tigris",
        bucket=settings.TIGRIS_BUCKET_NAME,
        storage_key=doc.storage_key,
        status="pending",
        sha256=doc.sha256,
        byte_length=doc.size_bytes,
    )
    db.add(replica)
    db.flush()
    return replica


def recover_abandoned_replication_jobs(
    db: Session,
    *,
    stale_seconds: int = DEFAULT_REPLICATION_STALE_SECONDS,
    max_attempts: int = DEFAULT_REPLICATION_MAX_ATTEMPTS,
) -> int:
    """Recover replication jobs stuck in processing past stale_seconds."""
    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(seconds=stale_seconds)
    stale_rows = list(
        db.execute(
            select(DocumentReplica)
            .where(
                DocumentReplica.status == "processing",
                DocumentReplica.locked_at.is_not(None),
                DocumentReplica.locked_at < cutoff,
            )
            .with_for_update(skip_locked=True)
        )
        .scalars()
        .all()
    )
    recovered = 0
    for replica in stale_rows:
        replica.locked_at = None
        if replica.attempt_count >= max_attempts:
            replica.status = "failed"
            replica.next_retry_at = None
            replica.last_error = "worker_abandoned_max_attempts"
        else:
            replica.status = "retrying"
            replica.next_retry_at = now + timedelta(
                seconds=compute_backoff_seconds(replica.attempt_count)
            )
            replica.last_error = "worker_abandoned_recovered"
        recovered += 1
    if recovered > 0:
        db.commit()
    return recovered


def process_next_replication_job(
    db: Session,
    *,
    settings: Settings,
    max_attempts: int = DEFAULT_REPLICATION_MAX_ATTEMPTS,
    base_backoff_seconds: int = 15,
    max_backoff_seconds: int = 900,
    primary_storage: StorageBackend | None = None,
    replica_storage: StorageBackend | None = None,
) -> bool:
    """Claim and execute one pending/retrying Tigris replication job safely."""
    now = datetime.now(timezone.utc)
    replica = db.execute(
        select(DocumentReplica)
        .where(
            DocumentReplica.provider == "tigris",
            DocumentReplica.status.in_(("pending", "retrying")),
            (DocumentReplica.next_retry_at.is_(None))
            | (DocumentReplica.next_retry_at <= now),
        )
        .order_by(DocumentReplica.updated_at.asc(), DocumentReplica.id.asc())
        .limit(1)
        .with_for_update(skip_locked=True)
    ).scalar_one_or_none()
    if replica is None:
        return False

    doc = db.execute(
        select(Document).where(Document.id == replica.document_id)
    ).scalar_one_or_none()
    if (
        doc is None
        or doc.is_deleted
        or doc.storage_state != "trusted"
        or doc.processing_status != "ready"
    ):
        replica.status = "retained" if replica.completed_at is not None else "deleted"
        replica.next_retry_at = None
        replica.locked_at = None
        replica.last_error = "document_ineligible_or_deleted"
        db.commit()
        return True

    replica.status = "processing"
    replica.attempt_count += 1
    replica.locked_at = now
    replica.last_error = None
    replica_id = replica.id
    doc_id = doc.id
    storage_key = doc.storage_key
    expected_sha256 = doc.sha256
    expected_size = doc.size_bytes
    expected_mime = doc.mime_type
    doc_primary_provider = doc.primary_provider
    doc_storage_backend = doc.storage_backend
    attempt_num = replica.attempt_count
    db.commit()

    try:
        src_backend = primary_storage or resolve_document_storage(
            primary_provider=doc_primary_provider,
            storage_backend=doc_storage_backend,
            settings=settings,
        )
        dst_backend = replica_storage or build_tigris_storage(settings)

        dst_backend.put_stream(
            storage_key=storage_key,
            chunks=src_backend.iter_chunks(storage_key=storage_key),
            content_type=expected_mime,
        )
        actual_sha256, actual_size = compute_object_sha256_and_size(
            dst_backend,
            storage_key=storage_key,
        )
        if actual_sha256 != expected_sha256 or actual_size != expected_size:
            try:
                dst_backend.delete_object(storage_key=storage_key)
            except Exception:
                pass
            raise ValueError(
                f"checksum_or_size_mismatch:expected_size={expected_size},actual_size={actual_size}"
            )
    except Exception as exc:
        logger.warning(
            "Tigris replication failed: replica_id=%s document_id=%s attempt=%s exception=%s",
            replica_id,
            doc_id,
            attempt_num,
            type(exc).__name__,
        )
        failed_row = db.execute(
            select(DocumentReplica)
            .where(DocumentReplica.id == replica_id)
            .with_for_update()
        ).scalar_one_or_none()
        if failed_row is not None:
            failed_row.locked_at = None
            failed_row.last_error = f"{type(exc).__name__}"[:500]
            if failed_row.attempt_count >= max_attempts:
                failed_row.status = "failed"
                failed_row.next_retry_at = None
            else:
                failed_row.status = "retrying"
                failed_row.next_retry_at = datetime.now(timezone.utc) + timedelta(
                    seconds=compute_backoff_seconds(
                        failed_row.attempt_count,
                        base_seconds=base_backoff_seconds,
                        max_seconds=max_backoff_seconds,
                    )
                )
            db.commit()
        return True

    completed_row = db.execute(
        select(DocumentReplica)
        .where(DocumentReplica.id == replica_id)
        .with_for_update()
    ).scalar_one_or_none()
    if completed_row is None:
        # Parent document/account was permanently deleted while upload was in flight;
        # remove the newly uploaded Tigris object immediately to prevent orphans.
        try:
            dst_backend.delete_object(storage_key=storage_key)
        except Exception:
            pass
        db.commit()
        return True
    if completed_row is not None:
        parent_doc = db.execute(
            select(Document).where(Document.id == doc_id)
        ).scalar_one_or_none()
        purge_pending = False
        if parent_doc is not None and completed_row.status != "deleted":
            purge_job_id = db.execute(
                select(StoragePurgeJob.id)
                .where(
                    StoragePurgeJob.provider == "tigris",
                    StoragePurgeJob.storage_key == storage_key,
                )
                .limit(1)
            ).scalar_one_or_none()
            purge_pending = isinstance(purge_job_id, uuid.UUID)
        if parent_doc is None or completed_row.status == "deleted" or purge_pending:
            try:
                dst_backend.delete_object(storage_key=storage_key)
            except Exception:
                pass
            completed_row.status = "deleted"
            completed_row.next_retry_at = None
            completed_row.locked_at = None
            completed_row.last_error = "document_deleted_during_replication"
            db.commit()
            return True
        if parent_doc.is_deleted:
            completed_row.status = "retained"
        else:
            completed_row.status = "completed"
        completed_row.sha256 = actual_sha256
        completed_row.byte_length = actual_size
        completed_row.completed_at = datetime.now(timezone.utc)
        completed_row.next_retry_at = None
        completed_row.locked_at = None
        completed_row.last_error = None
        db.commit()
    return True


def _cleanup_deleted_account_if_ready(db: Session, *, user_id: uuid.UUID) -> bool:
    """
    Finalize account deletion only for inactive users that explicitly requested deletion
    (recorded 'account_deletion_scheduled') once zero retained Document rows remain.
    Never touches temporarily deactivated accounts without an explicit deletion marker.
    """
    owner = db.execute(
        select(User)
        .where(User.id == user_id, User.is_active.is_(False))
        .with_for_update()
    ).scalar_one_or_none()
    if not isinstance(owner, User):
        return False

    has_deletion_marker = (
        db.execute(
            select(SecurityAuditEvent.id)
            .where(
                SecurityAuditEvent.user_id == user_id,
                SecurityAuditEvent.action == "account_deletion_scheduled",
            )
            .limit(1)
        ).scalar_one_or_none()
        is not None
    )
    if not has_deletion_marker:
        return False

    remaining_docs = int(
        db.execute(
            select(func.count(Document.id)).where(Document.user_id == user_id)
        ).scalar_one()
    )
    if remaining_docs > 0:
        return False

    db.delete(owner)
    return True


def process_expired_document_purges(
    db: Session,
    *,
    settings: Settings,
    limit: int = 10,
    primary_storage: StorageBackend | None = None,
    replica_storage: StorageBackend | None = None,
) -> int:
    """Permanently delete primary and Tigris objects after purge_after, then purge DB row."""
    now = datetime.now(timezone.utc)
    purged_count = 0

    for _ in range(limit):
        doc = db.execute(
            select(Document)
            .where(
                Document.is_deleted.is_(True),
                Document.storage_state == "pending_delete",
                Document.purge_after.is_not(None),
                Document.purge_after <= now,
            )
            .order_by(Document.purge_after.asc(), Document.id.asc())
            .limit(1)
            .with_for_update(skip_locked=True)
        ).scalar_one_or_none()
        if doc is None:
            break

        replica = db.execute(
            select(DocumentReplica)
            .where(
                DocumentReplica.document_id == doc.id,
                DocumentReplica.provider == "tigris",
            )
            .with_for_update()
        ).scalar_one_or_none()

        primary_ok = False
        replica_ok = replica is None or replica.status == "deleted"

        try:
            src_backend = primary_storage or resolve_document_storage(
                primary_provider=doc.primary_provider,
                storage_backend=doc.storage_backend,
                settings=settings,
            )
            src_backend.delete_object(storage_key=doc.storage_key)
            primary_ok = not src_backend.head_object(storage_key=doc.storage_key).exists
        except Exception as exc:
            logger.warning(
                "Primary object purge failed: document_id=%s exception=%s",
                doc.id,
                type(exc).__name__,
            )

        if replica is not None and replica.status != "deleted":
            replica.status = "deleting"
            try:
                dst_backend = replica_storage or build_tigris_storage(settings)
                dst_backend.delete_object(storage_key=replica.storage_key)
                if not dst_backend.head_object(storage_key=replica.storage_key).exists:
                    replica.status = "deleted"
                    replica.last_error = None
                    replica_ok = True
                else:
                    replica.status = "retrying"
                    replica.last_error = "replica_still_exists_after_delete"
            except Exception as exc:
                logger.warning(
                    "Tigris replica purge failed: document_id=%s exception=%s",
                    doc.id,
                    type(exc).__name__,
                )
                replica.status = "retrying"
                replica.last_error = f"purge_delete_failed:{type(exc).__name__}"[:500]

        if primary_ok and replica_ok:
            owner_id = doc.user_id
            doc.storage_state = "deleted"
            db.delete(doc)
            db.flush()
            _cleanup_deleted_account_if_ready(db, user_id=owner_id)
            db.commit()
            purged_count += 1
        else:
            db.commit()

    return purged_count


def enqueue_storage_purge_job(
    db: Session,
    *,
    provider: str,
    bucket: str | None,
    storage_key: str,
    owner_user_id: uuid.UUID,
    object_kind: str = "document",
    document_id: uuid.UUID | None = None,
) -> StoragePurgeJob:
    """Idempotently enqueue an independent external storage purge job."""
    validate_storage_key(storage_key)
    existing = db.execute(
        select(StoragePurgeJob).where(
            StoragePurgeJob.provider == provider,
            StoragePurgeJob.bucket == bucket,
            StoragePurgeJob.storage_key == storage_key,
        )
    ).scalar_one_or_none()
    if isinstance(existing, StoragePurgeJob):
        if existing.status == "completed":
            existing.status = "pending"
            existing.attempt_count = 0
            existing.next_retry_at = None
            existing.locked_at = None
            existing.last_error = None
            existing.completed_at = None
            existing.bucket = bucket
            existing.document_id = document_id
            existing.owner_user_id = owner_user_id
            existing.object_kind = object_kind
        return existing

    job = StoragePurgeJob(
        provider=provider,
        bucket=bucket,
        storage_key=storage_key,
        document_id=document_id,
        owner_user_id=owner_user_id,
        object_kind=object_kind,
        status="pending",
    )
    db.add(job)
    db.flush()
    return job


def _resolve_purge_backend(
    job: StoragePurgeJob,
    *,
    settings: Settings,
    primary_storage: StorageBackend | None = None,
    replica_storage: StorageBackend | None = None,
) -> StorageBackend:
    if job.provider == "tigris":
        return replica_storage or build_tigris_storage(settings)
    if job.provider == "b2":
        return primary_storage or build_b2_storage(settings)
    if job.provider == "s3":
        return primary_storage or build_storage_backend(settings)
    return primary_storage or LocalFilesystemStorage(
        root_dir=settings.DOCUMENT_LOCAL_STORAGE_DIR,
        settings=settings,
    )


def execute_storage_purge_job(
    job: StoragePurgeJob,
    *,
    settings: Settings,
    primary_storage: StorageBackend | None = None,
    replica_storage: StorageBackend | None = None,
    max_attempts: int = DEFAULT_REPLICATION_MAX_ATTEMPTS,
) -> bool:
    """Delete one external object for an independent StoragePurgeJob with verification."""
    now = datetime.now(timezone.utc)
    try:
        validate_storage_key(job.storage_key)
    except Exception:
        job.status = "failed"
        job.locked_at = None
        job.next_retry_at = None
        job.last_error = "invalid_storage_key"
        return False

    parts = job.storage_key.split("/")
    owner_segment = parts[1] if len(parts) == 3 else parts[0]
    if owner_segment != str(job.owner_user_id):
        job.status = "failed"
        job.locked_at = None
        job.next_retry_at = None
        job.last_error = "owner_scope_mismatch"
        return False

    try:
        backend = _resolve_purge_backend(
            job,
            settings=settings,
            primary_storage=primary_storage,
            replica_storage=replica_storage,
        )
        backend.delete_object(storage_key=job.storage_key)
        still_exists = backend.head_object(storage_key=job.storage_key).exists
        if not still_exists:
            job.status = "completed"
            job.completed_at = now
            job.locked_at = None
            job.next_retry_at = None
            job.last_error = None
            return True
        error_code = "object_still_exists_after_delete"
    except Exception as exc:
        logger.warning(
            "Storage purge failed: job_id=%s provider=%s exception=%s",
            job.id,
            job.provider,
            type(exc).__name__,
        )
        error_code = f"purge_delete_failed:{type(exc).__name__}"[:500]

    job.attempt_count += 1
    job.locked_at = None
    job.last_error = error_code
    if job.attempt_count >= max_attempts:
        job.status = "failed"
        job.next_retry_at = None
        logger.error(
            "Storage purge exhausted retries: job_id=%s provider=%s bucket=%s kind=%s attempts=%s error=%s",
            job.id,
            job.provider,
            job.bucket,
            job.object_kind,
            job.attempt_count,
            error_code,
        )
    else:
        job.status = "retrying"
        job.next_retry_at = now + timedelta(
            seconds=compute_backoff_seconds(job.attempt_count)
        )
    return False


def requeue_failed_storage_purge_jobs(
    db: Session,
    *,
    owner_user_id: uuid.UUID | None = None,
    limit: int = 100,
) -> int:
    """Requeue exhausted ('failed') storage purge jobs for another bounded retry cycle."""
    now = datetime.now(timezone.utc)
    stmt = (
        select(StoragePurgeJob)
        .where(StoragePurgeJob.status == "failed")
        .order_by(StoragePurgeJob.updated_at.asc())
        .limit(limit)
        .with_for_update(skip_locked=True)
    )
    if owner_user_id is not None:
        stmt = stmt.where(StoragePurgeJob.owner_user_id == owner_user_id)
    rows = list(db.execute(stmt).scalars().all())
    for job in rows:
        job.status = "retrying"
        job.attempt_count = 0
        job.next_retry_at = now
        job.locked_at = None
    if rows:
        db.commit()
    return len(rows)


def recover_abandoned_storage_purges(
    db: Session,
    *,
    stale_seconds: int = DEFAULT_REPLICATION_STALE_SECONDS,
    max_attempts: int = DEFAULT_REPLICATION_MAX_ATTEMPTS,
) -> int:
    """Recover storage purge jobs stuck in processing past stale_seconds."""
    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(seconds=stale_seconds)
    stale_rows = list(
        db.execute(
            select(StoragePurgeJob)
            .where(
                StoragePurgeJob.status == "processing",
                StoragePurgeJob.locked_at.is_not(None),
                StoragePurgeJob.locked_at < cutoff,
            )
            .with_for_update(skip_locked=True)
        )
        .scalars()
        .all()
    )
    recovered = 0
    for job in stale_rows:
        job.locked_at = None
        if job.attempt_count >= max_attempts:
            job.status = "failed"
            job.next_retry_at = None
            job.last_error = "worker_abandoned_max_attempts"
        else:
            job.status = "retrying"
            job.next_retry_at = now + timedelta(
                seconds=compute_backoff_seconds(job.attempt_count)
            )
            job.last_error = "worker_abandoned_recovered"
        recovered += 1
    if recovered > 0:
        db.commit()
    return recovered


def process_next_storage_purge_job(
    db: Session,
    *,
    settings: Settings,
    primary_storage: StorageBackend | None = None,
    replica_storage: StorageBackend | None = None,
    max_attempts: int = DEFAULT_REPLICATION_MAX_ATTEMPTS,
) -> bool:
    """Claim and process one pending/retrying StoragePurgeJob via SKIP LOCKED."""
    now = datetime.now(timezone.utc)
    job = db.execute(
        select(StoragePurgeJob)
        .where(
            StoragePurgeJob.status.in_(("pending", "retrying")),
            (StoragePurgeJob.next_retry_at.is_(None) | (StoragePurgeJob.next_retry_at <= now)),
        )
        .order_by(StoragePurgeJob.created_at.asc(), StoragePurgeJob.id.asc())
        .limit(1)
        .with_for_update(skip_locked=True)
    ).scalar_one_or_none()
    if job is None:
        return False

    job.status = "processing"
    job.locked_at = now
    db.commit()

    locked_job = db.execute(
        select(StoragePurgeJob)
        .where(StoragePurgeJob.id == job.id)
        .with_for_update()
    ).scalar_one_or_none()
    if locked_job is None:
        return True

    execute_storage_purge_job(
        locked_job,
        settings=settings,
        primary_storage=primary_storage,
        replica_storage=replica_storage,
        max_attempts=max_attempts,
    )
    db.commit()
    return True
