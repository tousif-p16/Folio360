"""Controlled administrative Tigris -> Backblaze B2 document recovery service."""

import logging
import uuid

from fastapi import status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.exceptions import AppException, ResourceNotFoundError
from app.models.document import Document
from app.models.document_replica import DocumentReplica
from app.models.storage_recovery import StorageRecoveryEvent
from app.services.storage_service import (
    StorageBackend,
    build_tigris_storage,
    compute_object_sha256_and_size,
    resolve_document_storage,
)

logger = logging.getLogger("folio360.storage.recovery")


def recover_document_from_tigris(
    db: Session,
    *,
    document_id: uuid.UUID,
    initiated_by: str,
    settings: Settings,
    allow_deleted: bool = False,
    force: bool = False,
    primary_storage: StorageBackend | None = None,
    replica_storage: StorageBackend | None = None,
) -> StorageRecoveryEvent:
    """
    Verify primary B2 is missing/corrupted, verify Tigris replica integrity,
    restore to B2 under the expected stable key, verify restored B2 copy, and audit.
    """
    actor = initiated_by.strip()
    if not actor:
        raise AppException(
            message="Recovery requires an explicit initiating administrator identifier",
            status_code=status.HTTP_400_BAD_REQUEST,
            public_message="Administrator identifier is required for storage recovery.",
            error_code="ADMIN_REQUIRED",
        )

    doc = db.execute(
        select(Document).where(Document.id == document_id)
    ).scalar_one_or_none()
    if doc is None:
        raise ResourceNotFoundError(
            message="Document not found for recovery",
            public_message="Document not found.",
            error_code="DOCUMENT_NOT_FOUND",
        )

    if (doc.is_deleted or doc.storage_state in {"pending_delete", "deleted"}) and not allow_deleted:
        raise AppException(
            message="Cannot recover a deleted document without explicit approval",
            status_code=status.HTTP_409_CONFLICT,
            public_message="Document is deleted and cannot be restored without explicit recovery authorization.",
            error_code="DOCUMENT_DELETED",
        )

    if doc.processing_status != "ready":
        raise AppException(
            message="Cannot recover a document that never completed security scanning",
            status_code=status.HTTP_409_CONFLICT,
            public_message="Document is not in a trusted ready state.",
            error_code="DOCUMENT_NOT_READY",
        )

    replica = db.execute(
        select(DocumentReplica).where(
            DocumentReplica.document_id == doc.id,
            DocumentReplica.provider == "tigris",
        )
    ).scalar_one_or_none()
    if replica is None or replica.status not in {"completed", "retained"}:
        raise AppException(
            message="Verified Tigris replica is not available",
            status_code=status.HTTP_409_CONFLICT,
            public_message="No verified secondary replica is available for recovery.",
            error_code="REPLICA_UNAVAILABLE",
        )

    src_provider = "tigris"
    dst_provider = doc.primary_provider or "b2"
    primary_backend = primary_storage or resolve_document_storage(
        primary_provider=doc.primary_provider,
        storage_backend=doc.storage_backend,
        settings=settings,
    )
    tigris_backend = replica_storage or build_tigris_storage(settings)

    # Confirm primary object is actually missing or corrupted before restoring,
    # unless an operator explicitly authorizes force overwrite.
    if not force:
        primary_meta = primary_backend.head_object(storage_key=doc.storage_key)
        if primary_meta.exists:
            try:
                primary_sha, primary_size = compute_object_sha256_and_size(
                    primary_backend,
                    storage_key=doc.storage_key,
                )
                if primary_sha == doc.sha256 and primary_size == doc.size_bytes:
                    raise AppException(
                        message="Primary object already exists and matches expected checksum",
                        status_code=status.HTTP_409_CONFLICT,
                        public_message="Primary document object is already healthy.",
                        error_code="PRIMARY_OBJECT_HEALTHY",
                    )
            except AppException:
                raise
            except Exception:
                pass

    # Verify Tigris secondary copy before restoring.
    try:
        replica_sha, replica_size = compute_object_sha256_and_size(
            tigris_backend,
            storage_key=replica.storage_key,
        )
    except Exception as exc:
        event = StorageRecoveryEvent(
            document_id=doc.id,
            document_id_snapshot=doc.id,
            storage_key_snapshot=doc.storage_key,
            source_provider=src_provider,
            destination_provider=dst_provider,
            original_checksum=doc.sha256,
            restored_checksum=None,
            recovery_status="failed",
            initiated_by=actor[:128],
            error_message=f"replica_read_failed:{type(exc).__name__}"[:500],
        )
        db.add(event)
        db.commit()
        raise AppException(
            message="Failed to read Tigris replica during recovery",
            status_code=status.HTTP_502_BAD_GATEWAY,
            public_message="Secondary replica could not be read.",
            error_code="REPLICA_READ_FAILED",
        ) from None

    if replica_sha != doc.sha256 or replica_size != doc.size_bytes:
        event = StorageRecoveryEvent(
            document_id=doc.id,
            document_id_snapshot=doc.id,
            storage_key_snapshot=doc.storage_key,
            source_provider=src_provider,
            destination_provider=dst_provider,
            original_checksum=doc.sha256,
            restored_checksum=replica_sha,
            recovery_status="checksum_mismatch",
            initiated_by=actor[:128],
            error_message=f"replica_checksum_or_size_mismatch:size={replica_size}"[:500],
        )
        db.add(event)
        db.commit()
        raise AppException(
            message="Tigris replica failed checksum or size verification",
            status_code=status.HTTP_409_CONFLICT,
            public_message="Secondary replica failed integrity verification; recovery aborted.",
            error_code="REPLICA_CHECKSUM_MISMATCH",
        )

    try:
        primary_backend.put_stream(
            storage_key=doc.storage_key,
            chunks=tigris_backend.iter_chunks(storage_key=replica.storage_key),
            content_type=doc.mime_type,
        )
        restored_sha, restored_size = compute_object_sha256_and_size(
            primary_backend,
            storage_key=doc.storage_key,
        )
    except Exception as exc:
        event = StorageRecoveryEvent(
            document_id=doc.id,
            document_id_snapshot=doc.id,
            storage_key_snapshot=doc.storage_key,
            source_provider=src_provider,
            destination_provider=dst_provider,
            original_checksum=doc.sha256,
            restored_checksum=None,
            recovery_status="failed",
            initiated_by=actor[:128],
            error_message=f"primary_restore_failed:{type(exc).__name__}"[:500],
        )
        db.add(event)
        db.commit()
        raise AppException(
            message="Failed restoring document to primary storage",
            status_code=status.HTTP_502_BAD_GATEWAY,
            public_message="Primary storage restore failed.",
            error_code="RECOVERY_WRITE_FAILED",
        ) from None

    if restored_sha != doc.sha256 or restored_size != doc.size_bytes:
        event = StorageRecoveryEvent(
            document_id=doc.id,
            document_id_snapshot=doc.id,
            storage_key_snapshot=doc.storage_key,
            source_provider=src_provider,
            destination_provider=dst_provider,
            original_checksum=doc.sha256,
            restored_checksum=restored_sha,
            recovery_status="checksum_mismatch",
            initiated_by=actor[:128],
            error_message="restored_primary_checksum_mismatch",
        )
        db.add(event)
        db.commit()
        raise AppException(
            message="Restored primary object failed checksum verification",
            status_code=status.HTTP_502_BAD_GATEWAY,
            public_message="Restored object failed integrity verification.",
            error_code="RESTORED_CHECKSUM_MISMATCH",
        )

    event = StorageRecoveryEvent(
        document_id=doc.id,
        document_id_snapshot=doc.id,
        storage_key_snapshot=doc.storage_key,
        source_provider=src_provider,
        destination_provider=dst_provider,
        original_checksum=doc.sha256,
        restored_checksum=restored_sha,
        recovery_status="completed",
        initiated_by=actor[:128],
        error_message=None,
    )
    db.add(event)
    db.commit()
    db.refresh(event)
    logger.info(
        "Storage recovery completed: document_id=%s source=%s destination=%s",
        doc.id,
        src_provider,
        dst_provider,
    )
    return event
